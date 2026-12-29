/**
 * Contract A — durable refund intent, leased + fenced dispatch protocol.
 *
 * Guarantees are deliberately split (INV-A11a/b):
 *  - Database ownership: only the current committed dispatchEpoch (with a valid
 *    lease) may mutate intent/capacity state; fenced workers record append-only
 *    RefundDispatchObservation rows instead of writing state.
 *  - External-effect safety: identical idempotency key on every replay of the
 *    same logical refund; evidence-resolution before replay; replay forbidden
 *    beyond replayWindowExpiresAt; ambiguous outcomes keep capacity reduced.
 * The protocol never claims physical exclusion of overlapping HTTP requests.
 */

import { acquirePaymentIntentProvenanceLock } from './provenance-lock'
import { finError } from './errors'
import { insertHoldExposure } from './exposures'

/**
 * Dedicated post-replay-window evidence transition (Requirement 5).
 *
 * Unlike recordDispatchOutcome, which fences on dispatchState === 'IN_FLIGHT',
 * this function transitions an intent that is already RETURNED /
 * UNKNOWN_OUTCOME after the replay window has expired. The evidence has
 * already been resolved and persisted by resolveAndPersistEvidence; this
 * function applies the terminal outcome against the ORIGINAL Stripe refund
 * object (not a synthetic reconstruction) or marks ABANDONED for the
 * complete-pagination-no-match case.
 */
export async function applyEvidenceTransition(db: any, input: {
  intentKey: string
  workerId: string
  epoch: number
  originalRefundObject?: any
  noMatchingRefund?: boolean
  reason?: string
  paymentIntentId?: string
  expectedAmountMinorUnits?: bigint
  expectedCurrency?: string
}): Promise<{ status: 'RECORDED' | 'REJECTED_DEFINITIVE' | 'ABANDONED' | 'DISPATCHED' | 'EVIDENCE_TRANSITION_REJECTED' }> {
  return db.$transaction(async (tx: any) => {
    const intent = await lockIntentRow(tx, input.intentKey)
    const leaseValid =
      intent.claimedByWorkerId === input.workerId &&
      new Date(intent.claimedUntil ?? 0).getTime() >= Date.now()
    const fenced =
      Number(intent.dispatchEpoch ?? 0) !== input.epoch || !leaseValid
    const dispatchStateEligible =
      intent.dispatchState === 'RETURNED' || intent.dispatchState === 'UNKNOWN_OUTCOME'
    if (fenced || !dispatchStateEligible) {
      return { status: 'EVIDENCE_TRANSITION_REJECTED' as const }
    }
    if (['RECORDED', 'REJECTED_DEFINITIVE', 'ABANDONED'].includes(intent.intentStatus)) {
      return { status: 'EVIDENCE_TRANSITION_REJECTED' as const }
    }
    if (input.noMatchingRefund) {
      // F6: merge outcome into the already-persisted resolver attestation.
      const existingEvidence: any = intent.failureEvidence ?? {}
      await tx.refundIntent.update({
        where: { intentKey: input.intentKey },
        data: {
          intentStatus: 'ABANDONED',
          dispatchState: 'RETURNED',
          resolvedAt: new Date(),
          failureClass: 'POST_WINDOW_NO_MATCHING_REFUND',
          failureEvidence: {
            ...existingEvidence,
            transitionResult: { outcome: 'ABANDONED', reason: input.reason ?? 'no_matching_refund_post_window' },
          },
        },
      })
      await releaseLegacyCapacity(tx, input.intentKey, 'POST_WINDOW_NO_MATCHING_REFUND')
      return { status: 'ABANDONED' as const }
    }
    const refund = input.originalRefundObject
    if (!refund || typeof refund.id !== 'string' || typeof refund.status !== 'string') {
      return { status: 'EVIDENCE_TRANSITION_REJECTED' as const }
    }
    const refundPiId = typeof refund.payment_intent === 'string'
      ? refund.payment_intent
      : (refund.payment_intent?.id ?? null)
    const intentAmount = BigInt(intent.amountMinorUnits)
    const intentCurrencyUpper = String(intent.currency).toUpperCase()
    const refundAmountOk = typeof refund.amount === 'number' && BigInt(refund.amount) === intentAmount
    const refundCurrencyOk = typeof refund.currency === 'string' && refund.currency.toUpperCase() === intentCurrencyUpper
    const refundPiOk = refundPiId !== null && refundPiId === intent.paymentIntentId
    // F5: accept either metadata.intentKey match OR storedStripeRefundId match
    // (the resolver already verified one of these two paths during correlation).
    const refundKeyOk = refund.metadata?.intentKey === input.intentKey
    const refundIdOk = typeof refund.id === 'string' && refund.id === intent.stripeRefundId
    if (!refundAmountOk || !refundCurrencyOk || !refundPiOk || (!refundKeyOk && !refundIdOk)) {
      // F6: merge mismatch detail into the already-persisted evidence record
      // rather than replacing it.  The full resolver attestation must survive.
      const existingEvidence: any = intent.failureEvidence ?? {}
      await tx.refundIntent.update({
        where: { intentKey: input.intentKey },
        data: {
          intentStatus: 'UNKNOWN_OUTCOME',
          dispatchState: 'RETURNED',
          failureClass: 'STRIPE_REFUND_IDENTITY_MISMATCH',
          failureEvidence: {
            ...existingEvidence,
            transitionResult: {
              outcome: 'IDENTITY_MISMATCH',
              expected: {
                paymentIntentId: intent.paymentIntentId,
                amountMinorUnits: String(intent.amountMinorUnits),
                currency: intent.currency,
                intentKey: input.intentKey,
              },
              observed: {
                id: refund.id,
                status: refund.status,
                amount: refund.amount,
                currency: refund.currency,
                paymentIntentId: refundPiId,
                metadata: refund.metadata ?? null,
              },
            },
          },
        },
      })
      return { status: 'EVIDENCE_TRANSITION_REJECTED' as const }
    }
    if (refund.status === 'succeeded') {
      // F6: merge transition outcome into the already-persisted resolver attestation.
      const existingEvidence: any = intent.failureEvidence ?? {}
      await tx.refundIntent.update({
        where: { intentKey: input.intentKey },
        data: {
          intentStatus: 'RECORDED',
          dispatchState: 'RETURNED',
          stripeRefundId: refund.id,
          resolvedAt: new Date(),
          failureEvidence: {
            ...existingEvidence,
            transitionResult: { outcome: 'RECORDED', refundId: refund.id, status: refund.status, source: 'post_window_evidence_resolution' },
          },
        },
      })
      await tx.$queryRawUnsafe(
        `UPDATE "AnchorUnresolvedExposure"
         SET "investigationState" = 'RESOLVED', "disposition" = 'RECORDED_PENDING_ADOPTION'
         WHERE "observedEvidenceReference" = $1 AND "capacityState" = 'ACTIVE'`,
        `intent:${input.intentKey}`,
      )
      return { status: 'RECORDED' as const }
    }
    if (refund.status === 'failed' || refund.status === 'canceled') {
      const existingEvidence: any = intent.failureEvidence ?? {}
      await tx.refundIntent.update({
        where: { intentKey: input.intentKey },
        data: {
          intentStatus: 'REJECTED_DEFINITIVE',
          dispatchState: 'RETURNED',
          stripeRefundId: refund.id,
          resolvedAt: new Date(),
          failureClass: `stripe_refund_${refund.status}`,
          failureEvidence: {
            ...existingEvidence,
            transitionResult: { outcome: 'REJECTED_DEFINITIVE', refundId: refund.id, status: refund.status, source: 'post_window_evidence_resolution' },
          },
        },
      })
      await releaseLegacyCapacity(tx, input.intentKey, `stripe_refund_${refund.status}`)
      return { status: 'REJECTED_DEFINITIVE' as const }
    }
    const existingEvidence: any = intent.failureEvidence ?? {}
    await tx.refundIntent.update({
      where: { intentKey: input.intentKey },
      data: {
        intentStatus: 'DISPATCHED',
        dispatchState: 'RETURNED',
        stripeRefundId: refund.id,
        failureEvidence: {
          ...existingEvidence,
          transitionResult: { outcome: 'DISPATCHED', refundId: refund.id, status: refund.status, source: 'post_window_evidence_resolution' },
        },
      },
    })
    return { status: 'DISPATCHED' as const }
  })
}

export const INTENT_LEASE_MS = 90_000
export const INTENT_REPLAY_WINDOW_MS = 23 * 60 * 60 * 1000
export const INTENT_REQUEST_TIMEOUT_MS = 30_000
export const INTENT_HEARTBEAT_MS = INTENT_LEASE_MS / 3

/** Intent statuses that constitute admission-visible refund evidence. */
export const INTENT_EVIDENCE_STATUSES = ['RESERVED', 'DISPATCHED', 'UNKNOWN_OUTCOME', 'RECORDED'] as const

export type IntentStatus =
  | 'RESERVED' | 'DISPATCHED' | 'RECORDED'
  | 'REJECTED_DEFINITIVE' | 'UNKNOWN_OUTCOME' | 'ABANDONED'
export type CapacityOwner =
  | 'LEGACY_EXPOSURE' | 'CORE_RESERVATION' | 'CONFIRMED_ALLOCATION' | 'RELEASED'
export type DispatchState = 'IDLE' | 'IN_FLIGHT' | 'RETURNED' | 'RECONCILING'

export type RefundIntentRow = {
  id: string
  intentKey: string
  activeIdempotencyKey?: string | null
  paymentIntentId: string
  bookingId?: string | null
  originalTransactionId?: string | null
  issuerKind: string
  amountMinorUnits: bigint | string
  currency: string
  intentStatus: IntentStatus
  capacityOwner: CapacityOwner
  coreOperationId?: string | null
  stripeRefundId?: string | null
  dispatchState: DispatchState
  dispatchEpoch: number
  dispatchAttempts: number
  firstDispatchedAt?: Date | string | null
  replayWindowExpiresAt?: Date | string | null
  claimedByWorkerId?: string | null
  claimedUntil?: Date | string | null
  failureClass?: string | null
  failureEvidence?: unknown
}

export function currentDispatchKey(intent: {
  activeIdempotencyKey?: string | null
  intentKey: string
}): string {
  return intent.activeIdempotencyKey ?? intent.intentKey
}

function newWorkerId(): string {
  return `ri-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

async function lockIntentRow(tx: any, intentKey: string): Promise<any> {
  await acquirePaymentIntentProvenanceLock(
    tx,
    (await tx.refundIntent.findUnique({ where: { intentKey } }))?.paymentIntentId ?? intentKey,
  )
  const rows: any[] = await tx.$queryRawUnsafe(
    `SELECT * FROM "RefundIntent" WHERE "intentKey" = $1 FOR UPDATE`,
    intentKey,
  )
  if (!rows?.[0]) {
    const byKey = await tx.refundIntent.findUnique({ where: { intentKey } })
    if (!byKey) throw finError('FIN_INTENT_NOT_FOUND', `refund intent ${intentKey} not found`, 404)
    return byKey
  }
  return rows[0]
}

/** Append one ownership-ledger event; sequence and owner transition are checked under the intent row lock. */
export async function appendOwnershipEvent(tx: any, input: {
  intentKey: string
  previousOwner: CapacityOwner | null
  newOwner: CapacityOwner
  capacityArtifactId?: string | null
  operationId?: string | null
  transitionReason: string
  dispatchEpoch: number
}): Promise<void> {
  const intent = await lockIntentRow(tx, input.intentKey)
  const latest = await tx.refundCapacityOwnershipEvent.findFirst({
    where: { intentKey: input.intentKey },
    orderBy: { sequence: 'desc' },
  })
  const seqRows: any[] = await tx.$queryRawUnsafe(
    `SELECT COALESCE(MAX("sequence"),0)+1 AS n FROM "RefundCapacityOwnershipEvent" WHERE "intentKey" = $1`,
    input.intentKey,
  )
  const sequence = Number(seqRows?.[0]?.n ?? 1)
  const artifactBearing = ['LEGACY_EXPOSURE', 'CORE_RESERVATION', 'CONFIRMED_ALLOCATION'].includes(input.newOwner)

  if (!latest) {
    if (
      sequence !== 1 ||
      input.previousOwner !== null ||
      input.transitionReason !== 'PHASE1_CREATE' ||
      intent.capacityOwner !== input.newOwner
    ) {
      throw finError('FIN_OWNERSHIP_CHAIN_INVALID', 'initial ownership event does not match the intent owner', 409)
    }
  } else if (
    input.previousOwner === null ||
    input.transitionReason === 'PHASE1_CREATE' ||
    input.previousOwner !== latest.newOwner ||
    intent.capacityOwner !== input.previousOwner ||
    sequence !== Number(latest.sequence) + 1
  ) {
    throw finError('FIN_OWNERSHIP_CHAIN_INVALID', 'ownership transition breaks the append-only owner chain', 409)
  }

  // A no-anchor initial refund is represented by the intent row itself.
  const noAnchorInitialIntent =
    !latest && intent.failureClass === 'NO_ANCHOR_EVIDENCE_ONLY' && input.newOwner === 'LEGACY_EXPOSURE'
  if (artifactBearing && !input.capacityArtifactId && !noAnchorInitialIntent) {
    throw finError('FIN_OWNERSHIP_ARTIFACT_MISSING', 'artifact-bearing ownership transition has no capacity artifact', 409)
  }
  if (input.newOwner === 'CORE_RESERVATION' && !input.operationId && !noAnchorInitialIntent) {
    throw finError('FIN_OWNERSHIP_OPERATION_MISSING', 'core reservation ownership requires its operation id', 409)
  }

  await tx.refundCapacityOwnershipEvent.create({
    data: {
      intentKey: input.intentKey,
      sequence,
      previousOwner: input.previousOwner,
      newOwner: input.newOwner,
      capacityArtifactId: input.capacityArtifactId ?? null,
      operationId: input.operationId ?? null,
      transitionReason: input.transitionReason,
      dispatchEpoch: input.dispatchEpoch,
    },
  })
  if (intent.capacityOwner !== input.newOwner) {
    await tx.refundIntent.update({
      where: { intentKey: input.intentKey },
      data: { capacityOwner: input.newOwner },
    })
  }
}

/** Resolve the anchor id for a PI under the stripe processor scope, if admitted. */
export async function findAnchorIdByPaymentIntent(db: any, paymentIntentId: string): Promise<string | null> {
  const rows: any[] = await db.$queryRawUnsafe(
    `SELECT fa."id" FROM "FinancialAnchor" fa
     WHERE fa."paymentReferenceType" = 'payment_intent' AND fa."paymentReferenceId" = $1
     LIMIT 1`,
    paymentIntentId,
  )
  return rows?.[0]?.id ?? null
}

/**
 * Phase 1 — create or claim the durable refund intent, ensure its capacity
 * representation, and append the PHASE1_CREATE ownership event (previousOwner
 * NULL is legal only for this reason).
 */
export async function createOrClaimLegacyRefundIntent(db: any, spec: {
  intentKey: string
  paymentIntentId: string
  amountMinorUnits: bigint
  currency: string
  issuerKind: string
  bookingId?: string | null
  originalTransactionId?: string | null
  ensureExposure: (tx: any, intentKey: string) => Promise<{ exposureId: string | null }>
}): Promise<{ intentKey: string; workerId: string; status: 'created' | 'replayed' | 'core_routed' }> {
  const workerId = newWorkerId()
  return db.$transaction(async (tx: any) => {
    await acquirePaymentIntentProvenanceLock(tx, spec.paymentIntentId)
    const existing = await tx.refundIntent.findUnique({ where: { intentKey: spec.intentKey } })
    if (existing) {
      const identityMatches =
        existing.paymentIntentId === spec.paymentIntentId &&
        BigInt(existing.amountMinorUnits) === spec.amountMinorUnits &&
        existing.currency === spec.currency &&
        existing.issuerKind === spec.issuerKind
      if (!identityMatches) {
        throw finError('FIN_INTENT_IDENTITY_CONFLICT', 'intentKey reused with divergent refund identity', 409)
      }
      if (existing.capacityOwner === 'CORE_RESERVATION' || existing.capacityOwner === 'CONFIRMED_ALLOCATION') {
        return { intentKey: spec.intentKey, workerId, status: 'core_routed' as const }
      }
      if (
        existing.capacityOwner === 'RELEASED' ||
        ['RECORDED', 'REJECTED_DEFINITIVE', 'ABANDONED'].includes(existing.intentStatus)
      ) {
        throw finError(
          'FIN_INTENT_CAPACITY_RELEASED',
          'terminal or released refund intent cannot be dispatched again; reconciliation or a new admitted intent is required',
          409,
        )
      }
      const leaseValid =
        existing.claimedByWorkerId === workerId ||
        !existing.claimedByWorkerId ||
        new Date(existing.claimedUntil ?? 0).getTime() < Date.now()
      if (!leaseValid) throw finError('FIN_INTENT_CLAIM_LOST', 'intent lease held by another worker', 409)
      await tx.refundIntent.update({
        where: { intentKey: spec.intentKey },
        data: { claimedByWorkerId: workerId, claimedUntil: new Date(Date.now() + INTENT_LEASE_MS) },
      })
      return { intentKey: spec.intentKey, workerId, status: 'replayed' as const }
    }
    const anchorId = await findAnchorIdByPaymentIntent(tx, spec.paymentIntentId)
    const created = await tx.refundIntent.create({
      data: {
        intentKey: spec.intentKey,
        paymentIntentId: spec.paymentIntentId,
        bookingId: spec.bookingId ?? null,
        originalTransactionId: spec.originalTransactionId ?? null,
        issuerKind: spec.issuerKind,
        amountMinorUnits: spec.amountMinorUnits,
        currency: spec.currency,
        intentStatus: 'RESERVED',
        capacityOwner: 'LEGACY_EXPOSURE',
        dispatchState: 'IDLE',
        dispatchEpoch: 0,
        dispatchAttempts: 0,
        claimedByWorkerId: workerId,
        claimedUntil: new Date(Date.now() + INTENT_LEASE_MS),
        failureClass: anchorId ? null : 'NO_ANCHOR_EVIDENCE_ONLY',
      },
    })
    const artifact = await spec.ensureExposure(tx, spec.intentKey)
    await appendOwnershipEvent(tx, {
      intentKey: spec.intentKey,
      previousOwner: null,
      newOwner: 'LEGACY_EXPOSURE',
      capacityArtifactId: artifact.exposureId,
      transitionReason: 'PHASE1_CREATE',
      dispatchEpoch: 0,
    })
    void created
    return { intentKey: spec.intentKey, workerId, status: 'created' as const }
  })
}

/**
 * tx-1.5 — durable dispatch-attempt marker. Lease must be valid; epoch is
 * incremented here so any later reclaim fences this worker's state writes.
 * The marker is committed BEFORE the Stripe request leaves the process.
 */
export async function markDispatchAttempt(db: any, input: {
  intentKey: string
  workerId: string
  idempotencyKeyOverride?: string
  operationAttemptId?: string
}): Promise<{ epoch: number; idempotencyKey: string }> {
  return db.$transaction(async (tx: any) => {
    const intent = await lockIntentRow(tx, input.intentKey)
    const now = Date.now()
    let dispatchLeaseUntil = new Date(now + INTENT_LEASE_MS)

    if (intent.capacityOwner === 'CORE_RESERVATION') {
      if (!input.operationAttemptId || !intent.coreOperationId) {
        throw finError('FIN_DISPATCH_LEASE_LOST', 'core intent dispatch requires its owning operation attempt', 409)
      }
      const attemptRows: any[] = await tx.$queryRawUnsafe(
        `SELECT "claimedUntil" FROM "OperationAttempt"
         WHERE "id" = $1 AND "operationId" = $2
           AND "claimedByWorkerId" = $3 AND "attemptStatus" = 'DISPATCHING'
           AND "claimedUntil" >= now()
         FOR UPDATE`,
        input.operationAttemptId,
        intent.coreOperationId,
        input.workerId,
      )
      if (!attemptRows?.[0]) {
        throw finError('FIN_DISPATCH_LEASE_LOST', 'core OperationAttempt lease is absent, expired or owned by another worker', 409)
      }
      dispatchLeaseUntil = new Date(attemptRows[0].claimedUntil)
      intent.claimedByWorkerId = input.workerId
      intent.claimedUntil = dispatchLeaseUntil
    } else if (intent.capacityOwner === 'LEGACY_EXPOSURE') {
      const leaseValid =
        intent.claimedByWorkerId === input.workerId &&
        new Date(intent.claimedUntil ?? 0).getTime() >= now
      if (!leaseValid) {
        throw finError('FIN_DISPATCH_LEASE_LOST', `dispatch lease lost for worker ${input.workerId}`, 409)
      }
    } else {
      throw finError('FIN_INTENT_CAPACITY_NOT_OWNED', 'dispatch requires an active legacy exposure or core reservation', 409)
    }

    // The owner discriminator is not enough: prove the backing capacity artifact.
    if (intent.capacityOwner === 'LEGACY_EXPOSURE') {
      const anchorRows: any[] = await tx.$queryRawUnsafe(
        `SELECT "id" FROM "FinancialAnchor"
         WHERE "paymentReferenceType" = 'payment_intent' AND "paymentReferenceId" = $1
         LIMIT 1`,
        intent.paymentIntentId,
      )
      if (!anchorRows?.[0]) {
        if (intent.failureClass !== 'NO_ANCHOR_EVIDENCE_ONLY') {
          throw finError('FIN_INTENT_CAPACITY_NOT_OWNED', 'legacy dispatch has neither an anchor nor a recorded no-anchor exception', 409)
        }
      } else {
        const exposureRows: any[] = await tx.$queryRawUnsafe(
          `SELECT "id","amountMinorUnits","currency","sourceKind"
           FROM "AnchorUnresolvedExposure"
           WHERE "anchorId" = $1 AND "observedEvidenceReference" = $2
             AND "capacityState" = 'ACTIVE'
           FOR UPDATE`,
          anchorRows[0].id,
          `intent:${input.intentKey}`,
        )
        const exposure = exposureRows?.[0]
        if (
          !exposure ||
          BigInt(exposure.amountMinorUnits) !== BigInt(intent.amountMinorUnits) ||
          String(exposure.currency).toUpperCase() !== String(intent.currency).toUpperCase() ||
          (exposure.sourceKind ?? null) !== (intent.issuerKind ?? null)
        ) {
          throw finError('FIN_INTENT_CAPACITY_NOT_OWNED', 'legacy dispatch lacks its exact active exposure artifact', 409)
        }
      }
    } else {
      const reservationRows: any[] = await tx.$queryRawUnsafe(
        `SELECT "id","amountMinorUnits","currency"
         FROM "PaymentRefundReservation"
         WHERE "operationId" = $1 AND "reservationStatus" = 'ACTIVE'
         FOR UPDATE`,
        intent.coreOperationId,
      )
      const reservationTotal = (reservationRows ?? []).reduce(
        (sum: bigint, row: any) => sum + BigInt(row.amountMinorUnits),
        0n,
      )
      const reservationsMatch =
        reservationRows.length > 0 &&
        reservationTotal === BigInt(intent.amountMinorUnits) &&
        reservationRows.every((row: any) => String(row.currency).toUpperCase() === String(intent.currency).toUpperCase())
      if (!reservationsMatch) {
        throw finError('FIN_INTENT_CAPACITY_NOT_OWNED', 'core intent lacks the exact active reservation total', 409)
      }
    }

    if (['RECORDED', 'REJECTED_DEFINITIVE', 'ABANDONED'].includes(intent.intentStatus)) {
      throw finError('FIN_INTENT_TERMINAL', 'terminal refund intent cannot be dispatched again', 409)
    }

    const firstDispatchedAt = intent.firstDispatchedAt
      ? new Date(intent.firstDispatchedAt)
      : new Date(now)
    const replayWindowExpiresAt = intent.replayWindowExpiresAt
      ? new Date(intent.replayWindowExpiresAt)
      : new Date(firstDispatchedAt.getTime() + INTENT_REPLAY_WINDOW_MS)
    if (
      (intent.firstDispatchedAt && !intent.replayWindowExpiresAt) ||
      (!intent.firstDispatchedAt && intent.replayWindowExpiresAt) ||
      replayWindowExpiresAt.getTime() <= now
    ) {
      throw finError(
        'FIN_STALE_RECONCILE_REQUIRED',
        'Stripe idempotency replay window has expired or its durable marker is inconsistent; reconcile before any further dispatch',
        409,
      )
    }

    const key = input.idempotencyKeyOverride ?? currentDispatchKey(intent)
    const firstCoreAttempt =
      intent.capacityOwner === 'CORE_RESERVATION' &&
      Number(intent.dispatchAttempts ?? 0) === 0 &&
      !intent.firstDispatchedAt &&
      intent.dispatchState === 'IDLE'
    if (intent.activeIdempotencyKey && key !== intent.activeIdempotencyKey && !firstCoreAttempt) {
      throw finError('FIN_IDEMPOTENCY_KEY_IMMUTABLE', 'a refund intent cannot change its Stripe idempotency key after the first dispatch marker', 409)
    }

    const epoch = Number(intent.dispatchEpoch ?? 0) + 1
    await tx.refundIntent.update({
      where: { intentKey: input.intentKey },
      data: {
        claimedByWorkerId: input.workerId,
        dispatchEpoch: epoch,
        dispatchAttempts: Number(intent.dispatchAttempts ?? 0) + 1,
        firstDispatchedAt,
        replayWindowExpiresAt,
        dispatchState: 'IN_FLIGHT',
        claimedUntil: dispatchLeaseUntil,
        activeIdempotencyKey: key,
      },
    })
    return { epoch, idempotencyKey: key }
  })
}

/** Dispatch parameters carry the normative intent metadata and bounded execution settings. */
export function dispatchStripeRefund(
  stripe: any,
  params: {
    paymentIntentId: string
    amountMinorUnits?: bigint
    idempotencyKey: string
    intentKey: string
    issuerKind: string
    metadata?: Record<string, unknown>
    reason?: string
  },
): Promise<any> {
  return stripe.refunds.create(
    {
      payment_intent: params.paymentIntentId,
      ...(params.amountMinorUnits != null ? { amount: Number(params.amountMinorUnits) } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
      metadata: { ...(params.metadata ?? {}), intentKey: params.intentKey, issuerKind: params.issuerKind },
    },
    { idempotencyKey: params.idempotencyKey, timeout: INTENT_REQUEST_TIMEOUT_MS, maxNetworkRetries: 0 },
  )
}

/** Evidence-based dispatch-outcome classification (§A.4.1/A.4.2, INV-A10'). */
export type DispatchClassification =
  | { kind: 'refund_object'; refund: any }
  | { kind: 'pre_send'; evidence: Record<string, unknown> }
  | { kind: 'ambiguous'; evidence: Record<string, unknown> }

export function classifyDispatchOutcome(outcome: { refund?: any; error?: any; transportObservable?: boolean }): DispatchClassification {
  if (outcome.refund) return { kind: 'refund_object', refund: outcome.refund }
  const err = outcome.error
  const evidence: Record<string, unknown> = {
    errorName: String(err?.name ?? err?.constructor?.name ?? 'unknown'),
    message: String(err?.message ?? err ?? 'unknown'),
    hasStatusCode: err?.statusCode != null,
    hasRawResponse: err?.raw != null,
    causeCode: err?.cause?.code ?? null,
    transportObservable: outcome.transportObservable === true,
  }
  const preSendCodes = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']
  const preSend =
    outcome.transportObservable === true &&
    err?.statusCode == null &&
    err?.raw == null &&
    preSendCodes.includes(String(err?.cause?.code ?? ''))
  if (preSend) return { kind: 'pre_send', evidence }
  return { kind: 'ambiguous', evidence }
}

/**
 * Phase 3 — record the dispatch outcome under epoch fencing. A fenced-out
 * worker commits exactly one append-only observation and writes no state.
 */
export async function recordDispatchOutcome(db: any, input: {
  intentKey: string
  workerId: string
  epoch: number
  classification: DispatchClassification
  evidenceWriter?: (tx: any, ctx: { refund?: any }) => Promise<void>
}): Promise<{ status: 'RECORDED' | 'DISPATCHED' | 'REJECTED_DEFINITIVE' | 'ABANDONED' | 'UNKNOWN_OUTCOME' | 'FENCED_OUT' }> {
  return db.$transaction(async (tx: any) => {
    const intent = await lockIntentRow(tx, input.intentKey)
    const leaseValid =
      intent.claimedByWorkerId === input.workerId &&
      new Date(intent.claimedUntil ?? 0).getTime() >= Date.now()
    const fenced =
      Number(intent.dispatchEpoch ?? 0) !== input.epoch ||
      !leaseValid ||
      intent.dispatchState !== 'IN_FLIGHT'
    if (fenced) {
      const refund = input.classification.kind === 'refund_object' ? input.classification.refund : undefined
      try {
        await tx.refundDispatchObservation.create({
          data: {
            intentKey: input.intentKey,
            epoch: input.epoch,
            stripeRefundId: refund?.id ?? null,
            refundStatus: refund?.status ?? null,
            amountMinorUnits: refund?.amount != null ? BigInt(refund.amount) : null,
            currency: refund?.currency ?? null,
            rawSummary: {
              kind: input.classification.kind,
              evidence: input.classification.kind === 'refund_object'
                ? {
                    id: refund?.id,
                    status: refund?.status,
                    amount: refund?.amount,
                    currency: refund?.currency,
                    paymentIntentId: typeof refund?.payment_intent === 'string'
                      ? refund.payment_intent
                      : refund?.payment_intent?.id ?? null,
                    metadata: refund?.metadata ?? null,
                  }
                : input.classification.evidence,
            },
          },
        })
      } catch (err: any) {
        if (err?.code !== 'P2002' && err?.code !== '23505') throw err
      }
      return { status: 'FENCED_OUT' as const }
    }

    if (input.classification.kind === 'refund_object') {
      const refund = input.classification.refund
      const evidence = {
        id: refund?.id ?? null,
        status: refund?.status ?? null,
        amount: refund?.amount ?? null,
        currency: refund?.currency ?? null,
        paymentIntentId: typeof refund?.payment_intent === 'string'
          ? refund.payment_intent
          : refund?.payment_intent?.id ?? null,
        metadata: refund?.metadata ?? null,
      }
      const observedAmount = refund?.amount == null ? null : BigInt(refund.amount)
      const observedCurrency = String(refund?.currency ?? '').toUpperCase()
      const identityMatches =
        typeof refund?.id === 'string' &&
        evidence.paymentIntentId === intent.paymentIntentId &&
        observedAmount === BigInt(intent.amountMinorUnits) &&
        observedCurrency === String(intent.currency).toUpperCase() &&
        refund?.metadata?.intentKey === intent.intentKey &&
        refund?.metadata?.issuerKind === intent.issuerKind

      if (!identityMatches) {
        await tx.refundIntent.update({
          where: { intentKey: input.intentKey },
          data: {
            intentStatus: 'UNKNOWN_OUTCOME',
            dispatchState: 'RETURNED',
            failureClass: 'STRIPE_REFUND_IDENTITY_MISMATCH',
            failureEvidence: {
              expected: {
                paymentIntentId: intent.paymentIntentId,
                amountMinorUnits: String(intent.amountMinorUnits),
                currency: intent.currency,
                intentKey: intent.intentKey,
                issuerKind: intent.issuerKind,
              },
              observed: evidence,
            },
          },
        })
        const anchorRows: any[] = await tx.$queryRawUnsafe(
          `SELECT "id","capturedMinorUnits","currency"
           FROM "FinancialAnchor"
           WHERE "paymentReferenceType" = 'payment_intent' AND "paymentReferenceId" = $1
           LIMIT 1`,
          intent.paymentIntentId,
        )
        if (anchorRows?.[0]) {
          const captured = BigInt(anchorRows[0].capturedMinorUnits)
          if (captured > 0n) {
            await insertHoldExposure(tx, {
              anchorId: anchorRows[0].id,
              holdReference: `hold:refund-intent-identity-mismatch:${input.intentKey}`,
              amountMinorUnits: captured,
              currency: anchorRows[0].currency ?? intent.currency,
              reason: 'STRIPE_REFUND_IDENTITY_MISMATCH',
            })
          }
        }
        return { status: 'UNKNOWN_OUTCOME' as const }
      }

      if (refund.status === 'succeeded') {
        await tx.refundIntent.update({
          where: { intentKey: input.intentKey },
          data: {
            intentStatus: 'RECORDED',
            dispatchState: 'RETURNED',
            stripeRefundId: refund.id,
            resolvedAt: new Date(),
            failureEvidence: evidence,
          },
        })
        await tx.$queryRawUnsafe(
          `UPDATE "AnchorUnresolvedExposure"
           SET "investigationState" = 'RESOLVED', "disposition" = 'RECORDED_PENDING_ADOPTION'
           WHERE "observedEvidenceReference" = $1 AND "capacityState" = 'ACTIVE'`,
          `intent:${input.intentKey}`,
        )
        if (input.evidenceWriter) await input.evidenceWriter(tx, { refund })
        return { status: 'RECORDED' as const }
      }
      if (refund.status === 'failed' || refund.status === 'canceled') {
        await tx.refundIntent.update({
          where: { intentKey: input.intentKey },
          data: {
            intentStatus: 'REJECTED_DEFINITIVE',
            dispatchState: 'RETURNED',
            stripeRefundId: refund.id,
            resolvedAt: new Date(),
            failureClass: `stripe_refund_${refund.status}`,
            failureEvidence: evidence,
          },
        })
        await releaseLegacyCapacity(tx, input.intentKey, `stripe_refund_${refund.status}`)
        return { status: 'REJECTED_DEFINITIVE' as const }
      }
      await tx.refundIntent.update({
        where: { intentKey: input.intentKey },
        data: { intentStatus: 'DISPATCHED', dispatchState: 'RETURNED', stripeRefundId: refund.id, failureEvidence: evidence },
      })
      return { status: 'DISPATCHED' as const }
    }

    if (input.classification.kind === 'pre_send') {
      await tx.refundIntent.update({
        where: { intentKey: input.intentKey },
        data: {
          intentStatus: 'ABANDONED',
          dispatchState: 'RETURNED',
          resolvedAt: new Date(),
          failureClass: 'PRE_SEND_TRANSPORT',
          failureEvidence: input.classification.evidence,
        },
      })
      await releaseLegacyCapacity(tx, input.intentKey, 'PRE_SEND_TRANSPORT')
      return { status: 'ABANDONED' as const }
    }

    await tx.refundIntent.update({
      where: { intentKey: input.intentKey },
      data: {
        intentStatus: 'UNKNOWN_OUTCOME',
        dispatchState: 'RETURNED',
        failureClass: 'AMBIGUOUS_DISPATCH',
        failureEvidence: input.classification.evidence,
      },
    })
    return { status: 'UNKNOWN_OUTCOME' as const }
  })
}

/** Release a LEGACY_EXPOSURE representation and append the TERMINAL_FAILURE ledger event. */
export async function releaseLegacyCapacity(tx: any, intentKey: string, reason: string): Promise<void> {
  const intent = await lockIntentRow(tx, intentKey)
  if (intent.capacityOwner !== 'LEGACY_EXPOSURE') return
  const exposureRows: any[] = await tx.$queryRawUnsafe(
    `UPDATE "AnchorUnresolvedExposure"
     SET "capacityState" = 'RELEASED', "investigationState" = 'RESOLVED',
         "disposition" = 'DEFINITIVE_NO_EFFECT', "resolvedAt" = now()
     WHERE "observedEvidenceReference" = $1 AND "capacityState" = 'ACTIVE'
     RETURNING "id"`,
    `intent:${intentKey}`,
  )
  await appendOwnershipEvent(tx, {
    intentKey,
    previousOwner: 'LEGACY_EXPOSURE',
    newOwner: 'RELEASED',
    capacityArtifactId: exposureRows?.[0]?.id ?? null,
    transitionReason: 'TERMINAL_FAILURE',
    dispatchEpoch: Number(intent.dispatchEpoch ?? 0),
  })
}
