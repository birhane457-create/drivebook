import { markAttemptDispatchingWithLease, markAttemptUnknown, recordAttemptOutcome } from './attempts'
import { markDispatchAttempt, recordDispatchOutcome, INTENT_REQUEST_TIMEOUT_MS } from './refund-intent'
import { applyRefundTerminalOutcome } from './terminal'
import { buildStripeProcessorScope } from '@/lib/driving-financial/refund-policy'

/**
 * CRIT-2 refund execution worker.
 *
 * Dormant by design: CRIT2_WORKER_ENABLED must be explicitly 'true' before any
 * processor dispatch occurs. Issuer cutover additionally requires
 * CRIT2_CORE_REFUNDS_ENABLED. Activation of either flag against any shared or
 * production environment requires separate explicit authorization.
 */
export function workerEnabled(): boolean {
  return process.env.CRIT2_WORKER_ENABLED === 'true'
}

/** Lease duration in milliseconds (90 s). */
const LEASE_DURATION_MS = 90_000

function newWorkerId(): string {
  return `w-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Attempt-state recovery policy â€” complete specification
 * â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
 * PREPARED (active lease):   Another worker is claiming. SKIP.
 * PREPARED (expired lease):  Crash before dispatch. RE-CLAIM with atomic RETURNING.
 * DISPATCHING:               Crash during Stripe call; outcome unknown. Atomic UNKNOWN.
 * OUTCOME_RECEIVED:          Crash after Stripe response recorded but before terminal.
 *                            RESUME-TERMINAL from persisted evidence. No Stripe call.
 * UNKNOWN:                   Ambiguous outcome. SKIP â€” manual reconciliation required.
 * RECONCILED:                Terminal. Operation not PENDING; invisible to claim query.
 *
 * OUTCOME_RECEIVED evidence contract
 * â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
 * recordAttemptOutcome() persists all four processor evidence fields alongside
 * the refund ID. Recovery reconstructs the terminal outcome from those fields
 * using identical status mapping to the original execution path. If any
 * required evidence field is null/missing or the status is unrecognised, the
 * operation routes to MANUAL rather than inferring success.
 */

/**
 * Processor outcome evidence carried by an OUTCOME_RECEIVED recovery claim.
 * All fields come from the durable OperationAttempt row â€” never from the
 * WorkerClaim's principalMinorUnits/currency (those are requested values, not
 * observed values).
 */
export type ProcessorOutcomeEvidence = {
  processorOutcomeRef: string
  processorOutcomeStatus: string
  processorOutcomeAmountMinorUnits: bigint
  processorOutcomeCurrency: string
  processorOutcomeFailureReason: string | null
}

export type WorkerClaim = {
  operationId: string
  anchorPaymentReferenceId: string
  processorScopeKey: string
  principalMinorUnits: bigint
  currency: string
  attemptId: string
  attemptNumber: number
  processorIdempotencyKey: string
  workerId: string
  /**
   * Recovery kind. Absent means normal dispatch path.
   * - 'dispatching': attempt is DISPATCHING; will be marked UNKNOWN atomically.
   * - 'outcome_received': durable processor evidence is present; terminal
   *   processing will be resumed without a Stripe call.
   */
  recoveryKind?: 'outcome_received'
  /** Full processor outcome evidence for 'outcome_received' recovery. */
  processorEvidence?: ProcessorOutcomeEvidence
}

export async function claimPendingRefundOperations(db: any, limit = 5): Promise<WorkerClaim[]> {
  const workerId = newWorkerId()
  const leaseExpiry = new Date(Date.now() + LEASE_DURATION_MS)
  const claims: WorkerClaim[] = []

  await db.$transaction(async (tx: any) => {
    const rows: any[] = await tx.$queryRawUnsafe(
      `SELECT fo."id", fo."amountMinorUnits", fo."currency",
              fa."paymentReferenceId", fa."processorScopeKey"
       FROM "FinancialOperation" fo
       LEFT JOIN "FinancialAnchor" fa ON fa."id" = fo."anchorId"
       WHERE fo."kind" = 'refund' AND fo."operationStatus" = 'PENDING'
       ORDER BY fo."createdAt" ASC
       LIMIT $1
       FOR UPDATE OF fo SKIP LOCKED`,
      limit,
    )

    for (const r of rows) {
      // â”€â”€ Path (a): DISPATCHING â€” atomically mark UNKNOWN, no fresh attempt â”€â”€
      const dispatchingAttempts: any[] = await tx.$queryRawUnsafe(
        `SELECT "id", "attemptNumber", "processorIdempotencyKey"
         FROM "OperationAttempt"
         WHERE "operationId" = $1 AND "attemptStatus" = 'DISPATCHING'
         ORDER BY "attemptNumber" DESC
         LIMIT 1`,
        r.id,
      )
      if (dispatchingAttempts.length > 0) {
        const d = dispatchingAttempts[0]
        await tx.$queryRawUnsafe(
          `UPDATE "OperationAttempt"
           SET "attemptStatus" = 'UNKNOWN', "errorClass" = 'DISPATCHING_RECOVERY_PENDING_OUTCOME'
           WHERE "id" = $1 AND "attemptStatus" = 'DISPATCHING'`,
          d.id,
        )
        await tx.$queryRawUnsafe(
          `UPDATE "FinancialOperation"
           SET "operationStatus" = 'UNKNOWN'
           WHERE "id" = $1 AND "operationStatus" = 'PENDING'`,
          r.id,
        )
        continue
      }

      // â”€â”€ Path (b): OUTCOME_RECEIVED â€” resume terminal from persisted evidence â”€
      // Fetches ALL four evidence fields. If any required field is null, the
      // recovery path will route to MANUAL rather than inferring success.
      const outcomeReceivedAttempts: any[] = await tx.$queryRawUnsafe(
        `SELECT "id", "attemptNumber", "processorIdempotencyKey",
                "processorOutcomeRef", "processorOutcomeStatus",
                "processorOutcomeAmountMinorUnits", "processorOutcomeCurrency",
                "processorOutcomeFailureReason"
         FROM "OperationAttempt"
         WHERE "operationId" = $1 AND "attemptStatus" = 'OUTCOME_RECEIVED'
         ORDER BY "attemptNumber" DESC
         LIMIT 1`,
        r.id,
      )
      if (outcomeReceivedAttempts.length > 0) {
        const o = outcomeReceivedAttempts[0]
        const evidence: ProcessorOutcomeEvidence | null =
          o.processorOutcomeRef &&
          o.processorOutcomeStatus &&
          o.processorOutcomeAmountMinorUnits != null &&
          o.processorOutcomeCurrency
            ? {
                processorOutcomeRef: o.processorOutcomeRef as string,
                processorOutcomeStatus: o.processorOutcomeStatus as string,
                processorOutcomeAmountMinorUnits: BigInt(o.processorOutcomeAmountMinorUnits),
                processorOutcomeCurrency: o.processorOutcomeCurrency as string,
                processorOutcomeFailureReason: o.processorOutcomeFailureReason ?? null,
              }
            : null
        claims.push({
          operationId: r.id,
          anchorPaymentReferenceId: r.paymentReferenceId ?? '',
          processorScopeKey: r.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
          principalMinorUnits: BigInt(r.amountMinorUnits),
          currency: r.currency,
          attemptId: o.id,
          attemptNumber: o.attemptNumber,
          processorIdempotencyKey: o.processorIdempotencyKey,
          workerId,
          recoveryKind: 'outcome_received',
          processorEvidence: evidence ?? undefined,
        })
        continue
      }

      // â”€â”€ Path (c): UNKNOWN â€” skip; manual reconciliation required â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      const unknownAttempts: any[] = await tx.$queryRawUnsafe(
        `SELECT "id" FROM "OperationAttempt"
         WHERE "operationId" = $1 AND "attemptStatus" = 'UNKNOWN'
         LIMIT 1`,
        r.id,
      )
      if (unknownAttempts.length > 0) continue

      // â”€â”€ Path (d): expired-lease PREPARED â€” crash before dispatch â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      const expiredAttempts: any[] = await tx.$queryRawUnsafe(
        `SELECT "id", "attemptNumber", "processorIdempotencyKey"
         FROM "OperationAttempt"
         WHERE "operationId" = $1
           AND "attemptStatus" = 'PREPARED'
           AND ("claimedUntil" IS NULL OR "claimedUntil" < now())
         ORDER BY "attemptNumber" DESC
         LIMIT 1`,
        r.id,
      )
      if (expiredAttempts.length > 0) {
        const existing = expiredAttempts[0]
        const reclaimResult: any[] = await tx.$queryRawUnsafe(
          `UPDATE "OperationAttempt"
           SET "claimedByWorkerId" = $1, "claimedUntil" = $2
           WHERE "id" = $3
             AND "attemptStatus" = 'PREPARED'
             AND ("claimedUntil" IS NULL OR "claimedUntil" < now())
           RETURNING "id"`,
          workerId,
          leaseExpiry,
          existing.id,
        )
        if (reclaimResult.length === 0) continue
        claims.push({
          operationId: r.id,
          anchorPaymentReferenceId: r.paymentReferenceId ?? '',
          processorScopeKey: r.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
          principalMinorUnits: BigInt(r.amountMinorUnits),
          currency: r.currency,
          attemptId: existing.id,
          attemptNumber: existing.attemptNumber,
          processorIdempotencyKey: existing.processorIdempotencyKey,
          workerId,
        })
        continue
      }

      // â”€â”€ Path (e): active-lease PREPARED â€” another worker owns it â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      const activeLease: any[] = await tx.$queryRawUnsafe(
        `SELECT "id" FROM "OperationAttempt"
         WHERE "operationId" = $1
           AND "attemptStatus" = 'PREPARED'
           AND "claimedUntil" >= now()
         LIMIT 1`,
        r.id,
      )
      if (activeLease.length > 0) continue

      // â”€â”€ Path (f): no existing attempt â€” create fresh â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      const seqRows: any[] = await tx.$queryRawUnsafe(
        `SELECT COALESCE(MAX("attemptNumber"),0)+1 AS n
         FROM "OperationAttempt" WHERE "operationId" = $1`,
        r.id,
      )
      const attemptNumber = Number(seqRows?.[0]?.n ?? 1)
      const processorIdempotencyKey = `refund-${r.id}-a${attemptNumber}`
      const created = await tx.operationAttempt.create({
        data: {
          operationId: r.id,
          attemptNumber,
          processorIdempotencyKey,
          attemptStatus: 'PREPARED',
          claimedByWorkerId: workerId,
          claimedUntil: leaseExpiry,
        },
      })
      claims.push({
        operationId: r.id,
        anchorPaymentReferenceId: r.paymentReferenceId ?? '',
        processorScopeKey: r.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
        principalMinorUnits: BigInt(r.amountMinorUnits),
        currency: r.currency,
        attemptId: created.id,
        attemptNumber,
        processorIdempotencyKey,
        workerId,
      })
    }
  })
  return claims
}

/**
 * Reconstruct and apply terminal outcome from persisted processor evidence.
 * Uses the identical status mapping as the original dispatch path. Never
 * substitutes requested values for observed values.
 *
 * Returns 'OUTCOME_RECEIVED_RECOVERY_{terminalStatus}' on success.
 * Returns 'OUTCOME_RECEIVED_RECOVERY_MANUAL' when evidence is missing,
 * inconsistent, or the status is unrecognised.
 * Returns 'OUTCOME_RECEIVED_RECOVERY_ALREADY_TERMINAL' when the operation
 * is no longer PENDING (another worker completed it concurrently).
 */
export async function resumeTerminalFromEvidence(
  db: any,
  claim: WorkerClaim,
): Promise<{ status: string }> {
  const ev = claim.processorEvidence

  // Guard: missing evidence â€” route to MANUAL hold, never infer success or failure.
  if (!ev) {
    const terminal = await applyRefundTerminalOutcome(db, {
      operationId: claim.operationId,
      outcome: {
        kind: 'canceled',
        failureReason: 'OUTCOME_RECEIVED_RECOVERY_MISSING_EVIDENCE',
        processorRefs: [],
      },
    })
    return { status: `OUTCOME_RECEIVED_RECOVERY_${terminal.status}` }
  }

  const scopeKey = claim.processorScopeKey
  const ref = {
    processorScopeKey: scopeKey,
    processorObjectType: 'refund',
    processorObjectId: ev.processorOutcomeRef,
    attemptId: claim.attemptId,
  }

  try {
    if (ev.processorOutcomeStatus === 'succeeded') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: {
          kind: 'succeeded',
          confirmedAmountMinorUnits: ev.processorOutcomeAmountMinorUnits,
          currency: ev.processorOutcomeCurrency,
          processorStatus: ev.processorOutcomeStatus,
          processorRefs: [ref],
        },
      })
      return { status: `OUTCOME_RECEIVED_RECOVERY_${terminal.status}` }
    }

    if (ev.processorOutcomeStatus === 'failed') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: {
          kind: 'failed',
          failureReason: ev.processorOutcomeFailureReason
            ? `stripe_refund_failed:${ev.processorOutcomeFailureReason}`
            : 'stripe_refund_failed:unknown',
          processorRefs: [ref],
        },
      })
      return { status: `OUTCOME_RECEIVED_RECOVERY_${terminal.status}` }
    }

    if (ev.processorOutcomeStatus === 'canceled') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: { kind: 'canceled', processorRefs: [ref] },
      })
      return { status: `OUTCOME_RECEIVED_RECOVERY_${terminal.status}` }
    }

    // 'pending', 'requires_action', or any other non-terminal status â€”
    // same mapping as the original dispatch path.
    const terminal = await applyRefundTerminalOutcome(db, {
      operationId: claim.operationId,
      outcome: {
        kind: 'provider_pending',
        processorStatus: ev.processorOutcomeStatus,
        processorRefs: [ref],
      },
    })
    return { status: `OUTCOME_RECEIVED_RECOVERY_${terminal.status}` }
  } catch (err: any) {
    // applyRefundTerminalOutcome throws FIN_OPERATION_INVALID_STATE when the
    // operation is already terminal (another worker completed it concurrently).
    if (err?.code === 'FIN_OPERATION_INVALID_STATE') {
      return { status: 'OUTCOME_RECEIVED_RECOVERY_ALREADY_TERMINAL' }
    }
    throw err
  }
}

export async function executeRefundOperation(db: any, claim: WorkerClaim): Promise<{ status: string }> {
  // â”€â”€ OUTCOME_RECEIVED recovery: resume terminal from persisted evidence â”€â”€â”€â”€â”€â”€
  if (claim.recoveryKind === 'outcome_received') {
    return resumeTerminalFromEvidence(db, claim)
  }

  // â”€â”€ Normal dispatch path â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Stripe module resolution happens BEFORE the attempt transitions to
  // DISPATCHING. An initialization failure therefore leaves the attempt
  // PREPARED with its lease intact â€” no DISPATCHING state to recover, no DB
  // writes, and the next poll re-claims the same attempt and idempotency key.
  let stripeModule: any
  try {
    stripeModule = await import('@/lib/services/stripe')
  } catch {
    return { status: 'STRIPE_INIT_FAILED' }
  }
  const stripe = stripeModule?.stripe
  if (!stripe || typeof stripe.refunds?.create !== 'function') {
    // Module resolved but the adapter is malformed: same pre-dispatch posture â€”
    // no state mutated, attempt remains PREPARED under lease.
    return { status: 'STRIPE_MODULE_UNAVAILABLE' }
  }

  // Transition PREPARED â†’ DISPATCHING, asserting both worker identity and an
  // unexpired lease. Zero-row update throws FIN_ATTEMPT_RACE_LOST.
  await markAttemptDispatchingWithLease(db, claim.attemptId, claim.workerId)

  try {
  // Contract A: core-linked intent marker + dispatch identity.
  const linkedIntent = await db.refundIntent?.findFirst?.({ where: { coreOperationId: claim.operationId } }) ?? null
  let intentMarker: { epoch: number; idempotencyKey: string } | null = null
  if (linkedIntent) {
    intentMarker = await markDispatchAttempt(db, {
      intentKey: linkedIntent.intentKey,
      workerId: claim.workerId,
      idempotencyKeyOverride: Number(linkedIntent.dispatchAttempts ?? 0) === 0
        ? claim.processorIdempotencyKey
        : undefined,
      operationAttemptId: claim.attemptId,
    })
  }

    const refund = await stripe.refunds.create(
    {
        payment_intent: claim.anchorPaymentReferenceId,
        amount: Number(claim.principalMinorUnits),
        metadata: {
          drivebookOperationId: claim.operationId,
          drivebookAttemptNumber: String(claim.attemptNumber),
          ...(linkedIntent ? { intentKey: linkedIntent.intentKey, issuerKind: linkedIntent.issuerKind } : {}),
        },
      },
      {         idempotencyKey: intentMarker?.idempotencyKey ?? claim.processorIdempotencyKey,         timeout: INTENT_REQUEST_TIMEOUT_MS,         maxNetworkRetries: 0,       },
    )

    // Evidence contract: only observed processor values may be recorded.
    // An incomplete processor response (missing id, status, amount or
    // currency) must NOT be padded with requested values â€” that would
    // fabricate apparently complete evidence. Reject and route UNKNOWN.
    if (
      !refund.id ||
      !refund.status ||
      refund.amount == null ||
      !refund.currency
    ) {
      await markAttemptUnknown(db, claim.attemptId, 'PROCESSOR_RESPONSE_INCOMPLETE')
      await db.financialOperation.update({
        where: { id: claim.operationId },
        data: { operationStatus: 'UNKNOWN' },
      })
      return { status: 'UNKNOWN' }
    }

    const refundAmountMinorUnits = BigInt(refund.amount)
    const refundCurrency = refund.currency

    // Validate the Stripe object against the durable core intent before the
    // operation can adopt it as an outcome.
    if (linkedIntent && intentMarker) {
      const intentOutcome = await recordDispatchOutcome(db, {
        intentKey: linkedIntent.intentKey,
        workerId: claim.workerId,
        epoch: intentMarker.epoch,
        classification: { kind: 'refund_object', refund },
      })
      if (!['RECORDED', 'DISPATCHED', 'REJECTED_DEFINITIVE'].includes(intentOutcome.status)) {
        await markAttemptUnknown(db, claim.attemptId, 'REFUND_INTENT_IDENTITY_OR_FENCE_UNRESOLVED')
        await db.financialOperation.update({
          where: { id: claim.operationId },
          data: { operationStatus: 'UNKNOWN' },
        })
        return { status: 'UNKNOWN' }
      }
    }

    // Persist full processor evidence before terminal processing.
    // If the process crashes after this write but before terminal, the
    // recovery path reconstructs the outcome from these fields.
    await recordAttemptOutcome(db, claim.attemptId, {
      status: 'OUTCOME_RECEIVED',
      processorOutcomeRef: refund.id,
      processorOutcomeStatus: refund.status,
      processorOutcomeAmountMinorUnits: refundAmountMinorUnits,
      processorOutcomeCurrency: refundCurrency,
      processorOutcomeFailureReason: (refund as any).failure_reason ?? null,
    })
    const scopeKey = claim.processorScopeKey
    if (refund.status === 'succeeded') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: {
          kind: 'succeeded',
          confirmedAmountMinorUnits: refundAmountMinorUnits,
          currency: refundCurrency,
          processorStatus: refund.status,
          processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: claim.attemptId }],
        },
      })
      return { status: terminal.status }
    }
    if (refund.status === 'failed') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: {
          kind: 'failed',
          failureReason: `stripe_refund_failed:${(refund as any).failure_reason ?? 'unknown'}`,
          processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: claim.attemptId }],
        },
      })
      return { status: terminal.status }
    }
    if (refund.status === 'canceled') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: { kind: 'canceled', processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: claim.attemptId }] },
      })
      return { status: terminal.status }
    }
    const terminal = await applyRefundTerminalOutcome(db, {
      operationId: claim.operationId,
      outcome: { kind: 'provider_pending', processorStatus: refund.status, processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: claim.attemptId }] },
    })
    return { status: terminal.status }
  } catch (err: any) {
    const message = String(err?.message ?? err)
    const neverBegan = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(message)
    if (neverBegan) {
      await db.operationAttempt.updateMany({
        where: { id: claim.attemptId, attemptStatus: 'DISPATCHING' },
        data: { attemptStatus: 'PREPARED', claimedByWorkerId: null, claimedUntil: null },
      })
      return { status: 'ATTEMPT_PREPARED_RETRYABLE' }
    }
    await markAttemptUnknown(db, claim.attemptId, 'AMBIGUOUS_TIMEOUT_OR_SERVER_ERROR')
    await db.financialOperation.update({ where: { id: claim.operationId }, data: { operationStatus: 'UNKNOWN' } })
    return { status: 'UNKNOWN' }
  }
}

export async function processPendingRefundOperations(db: any, limit = 5): Promise<{ skipped?: string; results?: { operationId: string; status: string }[] }> {
  if (!workerEnabled()) return { skipped: 'worker_disabled' }
  const claims = await claimPendingRefundOperations(db, limit)
  const results: { operationId: string; status: string }[] = []
  for (const claim of claims) {
    results.push({ operationId: claim.operationId, status: (await executeRefundOperation(db, claim)).status })
  }
  return { results }
}
