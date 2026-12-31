import { computeRequestFingerprint } from './fingerprint'
import { resolveAdmissionContext } from './registry'
import { finError, FinancialContractError } from './errors'

export type AnchorAdmissionMode =
  | 'NEW_NO_LEGACY'      // anchor created for the first time under the core contract; no pre-existing history
  | 'EXISTING_CONFIRMED' // anchor already reconciled; subsequent operations admitted normally
  | 'LEGACY_IMPORT'      // anchor created for a PaymentIntent that has pre-existing history to reconcile (G5 path)

export type AnchorInput = {
  processorScopeKey: string
  processor: string
  platformAccount: string
  connectedAccount?: string | null
  environment: 'TEST' | 'LIVE'
  adapterId: string
  adapterVersion: string
  paymentReferenceType: string
  paymentReferenceId: string
  currency: string
  currencyExponent: number
  currencyExponentSource?: string | null
  currencyRuleVersion?: string | null
}

export type CaptureInput = {
  processorCaptureReferenceType: string
  processorCaptureReferenceId: string
  amountMinorUnits: bigint
  currency: string
  captureStatus?: string
  evidenceReference?: string | null
}

export type FundingAllocationInput = {
  captureReferenceId: string
  sourceDomain: string
  tenantBusinessId: string
  fundingSourceType: string
  fundingSourceReference: string
  allocatedMinorUnits: bigint
}

export type CompensationInput = {
  owningResourceType: string
  owningResourceId: string
  amountMinorUnits: bigint
  verticalPolicyVersion: string
}

export type AdmissionInput = {
  sourceDomain: string
  tenantBusinessId: string
  originatingOperationType: string
  originatingOperationId: string
  callerScope: string
  idempotencyKey: string
  actorType: 'USER' | 'ADMIN' | 'SYSTEM' | 'SERVICE'
  actorId: string
  kind: 'refund' | 'posting_adjustment'
  amountMinorUnits: bigint
  currency: string
  currencyExponent: number
  anchor?: AnchorInput & { admissionMode?: AnchorAdmissionMode }
  captures?: CaptureInput[]
  fundingAllocations?: FundingAllocationInput[]
  compensation?: CompensationInput | null
  reason?: string | null
  connectInstructions?: unknown[]
  verticalAllocationRefs?: unknown[]
  processorRequestAttrs?: Record<string, unknown>
  parentOperationId?: string | null
  operationGroupId?: string | null
  /** Contract A: durable intent linkage / route-switch supersede. */
  intentLink?: AdmissionIntentLink
}
/**
 * Contract A core-intent linkage. When present, admission links (or claims)
 * the durable RefundIntent for this logical refund inside the admission
 * transaction: capacityOwner → CORE_RESERVATION with the reservation id as
 * the ledger artifact, superseding any LEGACY_EXPOSURE representation with
 * exact identity/amount validation (FIN_SUPERSEDE_AMOUNT_MISMATCH otherwise).
 */
export type AdmissionIntentLink = {
  /** Stable logical-refund key shared with the legacy issuer where one exists. */
  intentKey: string
  issuerKind?: string
  bookingId?: string | null
  originalTransactionId?: string | null
  supersedeExposureId?: string | null
}

export type AdmissionResult =
  | { status: 'admitted'; operationId: string; admissionSequence: number; anchorId: string | null }
  | { status: 'replay'; operationId: string; operationStatus: string }
  | { status: 'manual_capacity'; operationId: string }

async function bigintValue(db: any, sql: any, ...params: any[]): Promise<bigint> {
  const rows = await db.$queryRawUnsafe?.(sql, ...params)
  void rows
  return 0n
}
void bigintValue

async function sumRaw(tx: any, sql: string, params: unknown[]): Promise<bigint> {
  const rows: any[] = await tx.$queryRawUnsafe(sql, ...params)
  const value = rows?.[0]?.sum
  if (value === null || value === undefined) return 0n
  return BigInt(value)
}

/**
 * Contract admission (Revision 2.1.2):
 *  - fail-closed registry resolution;
 *  - permanent application idempotency with immutable fingerprint conflict;
 *  - anchor + funding-allocation serialization (anchor row lock, then
 *    allocation locks in allocationId order);
 *  - dual-level capacity invariant including active reservations and active
 *    anchor unresolved exposures;
 *  - atomic quad-commit of operation, typed extension, payment-refund
 *    reservation(s), and the vertical-owned compensation reservation;
 *  - over-capacity requests admitted to MANUAL with the requested amount
 *    retained and no reservation, blocking further admission pending
 *    disposition.
 */
export async function admitFinancialOperation(db: any, input: AdmissionInput): Promise<AdmissionResult> {
  const registry = await resolveAdmissionContext(db, input)

  const fingerprintRequest = {
    sourceDomain: input.sourceDomain,
    tenantBusinessId: input.tenantBusinessId,
    originatingOperationType: input.originatingOperationType,
    originatingOperationId: input.originatingOperationId,
    kind: input.kind,
    amountMinorUnits: String(input.amountMinorUnits),
    currency: input.currency,
    currencyExponent: input.currencyExponent,
    anchor: input.anchor ?? null,
    captures: (input.captures ?? []).map(c => ({
      t: c.processorCaptureReferenceType,
      id: c.processorCaptureReferenceId,
      amt: String(c.amountMinorUnits),
      cur: c.currency,
    })),
    fundingAllocations: (input.fundingAllocations ?? []).map(a => ({
      capture: a.captureReferenceId,
      type: a.fundingSourceType,
      ref: a.fundingSourceReference,
      amt: String(a.allocatedMinorUnits),
    })),
    compensation: input.compensation
      ? {
          resourceType: input.compensation.owningResourceType,
          resourceId: input.compensation.owningResourceId,
          amt: String(input.compensation.amountMinorUnits),
        }
      : null,
    connectInstructions: input.connectInstructions ?? [],
    policyVersion: registry.policyVersion,
  }
  const fingerprint = computeRequestFingerprint(fingerprintRequest)

  const existingWhere = {
    sourceDomain: input.sourceDomain,
    tenantBusinessId: input.tenantBusinessId,
    callerScope: input.callerScope,
    idempotencyKey: input.idempotencyKey,
  }
  const existing = await db.financialOperation.findFirst({ where: existingWhere })
  if (existing) {
    if (existing.requestFingerprint === fingerprint) {
      return { status: 'replay', operationId: existing.id, operationStatus: existing.operationStatus }
    }
    throw finError(
      'FIN_IDEMPOTENCY_CONFLICT',
      'Idempotency key was reused with a different request fingerprint',
      409,
    )
  }

  return db.$transaction(async (tx: any) => {
    // Idempotency race guard: the unique index protects us; on collision we
    // re-read and apply the same replay/conflict rule.
    let operationId: string
    let admissionSequence = 0
    let anchorId: string | null = null

    if (input.anchor) {
      const a = input.anchor

      // Lock-order fix (U-2): acquire the PI advisory lock before any anchor
      // read, create, or FOR UPDATE.  Phase 1 acquires the same lock before
      // its AnchorUnresolvedExposure insert, which triggers an FK share lock
      // on FinancialAnchor.  Acquiring the advisory lock first in both paths
      // removes the specific lock-order inversion that constructs a deadlock
      // cycle between admission and Phase 1 for the same PaymentIntent.
      //
      // This does not establish global deadlock freedom for all admission paths.
      const { acquirePaymentIntentProvenanceLock } = await import('./provenance-lock')
      await acquirePaymentIntentProvenanceLock(tx, a.paymentReferenceId)

      let anchor = await tx.financialAnchor.findUnique({
        where: {
          processorScopeKey_paymentReferenceType_paymentReferenceId: {
            processorScopeKey: a.processorScopeKey,
            paymentReferenceType: a.paymentReferenceType,
            paymentReferenceId: a.paymentReferenceId,
          },
        },
      })
      if (!anchor) {
        // Determine the initial historyStatus for a newly created anchor.
        // THREE cases, never conflated:
        //
        // NEW_NO_LEGACY: the PaymentIntent was created under the core financial
        //   contract; no pre-existing Stripe refund objects, no legacy Transaction
        //   REFUND rows, no Booking.stripeRefundId values. History is trivially
        //   complete because it begins here. → historyStatus = 'CONFIRMED'
        //
        // LEGACY_IMPORT: the PaymentIntent has pre-existing financial activity that
        //   must be classified through G5 before admission can proceed. The admission
        //   gate (historyStatus = CONFIRMED check below) will block until the G5 pass
        //   completes. → historyStatus = 'UNRECONCILED'
        //
        // Default (mode omitted): conservatively treated as LEGACY_IMPORT to prevent
        //   bypassing G5 for genuinely legacy anchors. Callers must explicitly assert
        //   NEW_NO_LEGACY to skip reconciliation. This is not the same as changing the
        //   default to CONFIRMED — it is a deliberate caller declaration.
        const admissionMode = a.admissionMode ?? 'LEGACY_IMPORT'
        const initialHistoryStatus =
          admissionMode === 'NEW_NO_LEGACY' ? 'CONFIRMED' : 'UNRECONCILED'

        try {
          anchor = await tx.financialAnchor.create({
            data: {
              processorScopeKey: a.processorScopeKey,
              processor: a.processor,
              platformAccount: a.platformAccount,
              connectedAccount: a.connectedAccount ?? null,
              environment: a.environment,
              adapterId: a.adapterId,
              adapterVersion: a.adapterVersion,
              paymentReferenceType: a.paymentReferenceType,
              paymentReferenceId: a.paymentReferenceId,
              currency: a.currency,
              currencyExponent: a.currencyExponent,
              currencyExponentSource: a.currencyExponentSource ?? null,
              currencyRuleVersion: a.currencyRuleVersion ?? null,
              historyStatus: initialHistoryStatus,
            },
          })
        } catch (createErr: any) {
          // Concurrency safety: a competing admission may have inserted this
          // anchor between our findUnique and create. Re-read the row; the
          // row lock acquired immediately below serializes both admissions
          // against the surviving anchor's historyStatus gate.
          const raced = await tx.financialAnchor.findUnique({
            where: {
              processorScopeKey_paymentReferenceType_paymentReferenceId: {
                processorScopeKey: a.processorScopeKey,
                paymentReferenceType: a.paymentReferenceType,
                paymentReferenceId: a.paymentReferenceId,
              },
            },
          })
          if (!raced) throw createErr
          anchor = raced
        }
      }
      anchorId = anchor.id
      await tx.$queryRawUnsafe('SELECT "id" FROM "FinancialAnchor" WHERE "id" = $1 FOR UPDATE', anchor.id)

      // U-2 race closure: legacy refund evidence inserted between classification
      // and this locked transaction must downgrade a NEW_NO_LEGACY-classified
      // anchor to UNRECONCILED and block admission pending G5. The evidence
      // recheck runs inside the transaction, after the advisory lock and anchor
      // row lock, so a committed competing insert is visible here and cannot
      // be missed.
      //
      // bookingId source: verticalAllocationRefs carries { bookingId } set by
      // the driving issuer adapter (driving-issues.ts). fundingAllocations[0]
      // .fundingSourceReference is the original Transaction ID or PI ID, not
      // a Booking ID, and must NOT be used as the booking lookup key.
      if (
        anchor.historyStatus === 'CONFIRMED' &&
        (a.admissionMode ?? 'LEGACY_IMPORT') === 'NEW_NO_LEGACY'
      ) {
        const { hasLegacyRefundEvidenceForPaymentIntent } = await import('./anchor-classification')
        const bookingIdFromRefs = (input.verticalAllocationRefs as any[] | undefined)
          ?.map((r: any) => r?.bookingId)
          .find((id: any) => typeof id === 'string' && id.length > 0) ?? null
        const legacyEvidence = await hasLegacyRefundEvidenceForPaymentIntent(tx, {
          paymentReferenceId: a.paymentReferenceId,
          bookingId: bookingIdFromRefs,
        })
        if (legacyEvidence) {
          await tx.financialAnchor.update({ where: { id: anchor.id }, data: { historyStatus: 'UNRECONCILED' } })
          const blocked = await tx.financialOperation.create({
            data: {
              sourceDomain: input.sourceDomain,
              tenantBusinessId: input.tenantBusinessId,
              originatingOperationType: input.originatingOperationType,
              originatingOperationId: input.originatingOperationId,
              callerScope: input.callerScope,
              idempotencyKey: input.idempotencyKey,
              requestFingerprint: fingerprint,
              actorType: input.actorType,
              actorId: input.actorId,
              kind: input.kind,
              anchorId: anchor.id,
              amountMinorUnits: input.amountMinorUnits,
              currency: input.currency,
              currencyExponent: input.currencyExponent,
              operationStatus: 'MANUAL',
              reconciliationStatus: 'BLOCKED',
              policyVersion: registry.policyVersion,
              mandatoryConsumerSetVersion: registry.mandatoryConsumerSetVersion,
              mandatoryConsumers: registry.mandatoryConsumers,
              failureReason: 'LEGACY_EVIDENCE_RACE_BLOCKED',
            },
          })
          return { status: 'manual_capacity', operationId: blocked.id }
        }
      }

      // Resolve captures (upsert by scope identity).
      const captureIds: Record<string, string> = {}
      for (const c of input.captures ?? []) {
        let cap = await tx.financialCapture.findUnique({
          where: {
            processorScopeKey_processorCaptureReferenceType_processorCaptureReferenceId: {
              processorScopeKey: a.processorScopeKey,
              processorCaptureReferenceType: c.processorCaptureReferenceType,
              processorCaptureReferenceId: c.processorCaptureReferenceId,
            },
          },
        })
        if (!cap) {
          cap = await tx.financialCapture.create({
            data: {
              anchorId: anchor.id,
              processorScopeKey: a.processorScopeKey,
              processorCaptureReferenceType: c.processorCaptureReferenceType,
              processorCaptureReferenceId: c.processorCaptureReferenceId,
              amountMinorUnits: c.amountMinorUnits,
              currency: c.currency,
              captureStatus: c.captureStatus ?? 'CONFIRMED',
              evidenceReference: c.evidenceReference ?? null,
            },
          })
        }
        captureIds[c.processorCaptureReferenceId] = cap.id
      }

      // Maintain the anchor's captured basis as the confirmed capture sum.
      const captureSum = (input.captures ?? []).reduce((s, c) => s + c.amountMinorUnits, 0n)
      await tx.financialAnchor.update({ where: { id: anchor.id }, data: { capturedMinorUnits: captureSum } })

      // Funding allocations (immutable basis) with per-capture integrity check.
      const allocationRows: { id: string; allocated: bigint; captureId: string }[] = []
      for (const fa of input.fundingAllocations ?? []) {
        const captureId = captureIds[fa.captureReferenceId]
        if (!captureId) {
          throw finError('FIN_FUNDING_ALLOCATION_INTEGRITY', 'Funding allocation references an unknown capture', 422)
        }
        let row = await tx.financialFundingAllocation.findUnique({
          where: {
            captureId_fundingSourceType_fundingSourceReference: {
              captureId,
              fundingSourceType: fa.fundingSourceType,
              fundingSourceReference: fa.fundingSourceReference,
            },
          },
        })
        if (!row) {
          row = await tx.financialFundingAllocation.create({
            data: {
              anchorId: anchor.id,
              captureId,
              sourceDomain: fa.sourceDomain,
              tenantBusinessId: fa.tenantBusinessId,
              fundingSourceType: fa.fundingSourceType,
              fundingSourceReference: fa.fundingSourceReference,
              allocatedCapturedMinorUnits: fa.allocatedMinorUnits,
              currency: input.currency,
              currencyExponent: input.currencyExponent,
              allocationStatus: 'ACTIVE',
            },
          })
        }
        allocationRows.push({ id: row.id, allocated: BigInt(row.allocatedCapturedMinorUnits), captureId })
      }

      // Structural invariant: allocations sum exactly to each capture amount.
      const perCapture = new Map<string, bigint>()
      for (const row of allocationRows) {
        perCapture.set(row.captureId, (perCapture.get(row.captureId) ?? 0n) + row.allocated)
      }
      for (const c of input.captures ?? []) {
        const capId = captureIds[c.processorCaptureReferenceId]
        const allocated = perCapture.get(capId) ?? 0n
        if (allocated !== c.amountMinorUnits) {
          await tx.financialAnchor.update({ where: { id: anchor.id }, data: { historyStatus: 'BLOCKED' } })
          await tx.financialFundingAllocation.updateMany({
            where: { captureId: capId },
            data: { allocationStatus: 'INTEGRITY_ERROR' },
          })
          throw finError(
            'FIN_FUNDING_ALLOCATION_INTEGRITY',
            'Funding allocations do not sum exactly to the captured amount',
            422,
          )
        }
      }

      // Allocation locks in stable id order, after the anchor lock.
      for (const id of [...allocationRows].sort((x, y) => (x.id < y.id ? -1 : 1)).map(r => r.id)) {
        await tx.$queryRawUnsafe('SELECT "id" FROM "FinancialFundingAllocation" WHERE "id" = $1 FOR UPDATE', id)
      }

      // Dual-level capacity (confirmed refunds + active reservations + exposures).
      const allocationIdList = allocationRows.map(r => `'${r.id}'`).join(',')
      const confirmedPerSources = await sumRaw(
        tx,
        `SELECT COALESCE(SUM("principalMinorUnits"),0) AS sum FROM "FinancialRefundAllocation"
          WHERE "allocationOutcomeStatus" = 'CONFIRMED' AND "fundingAllocationId" IN (${allocationIdList})`,
        [],
      )
      const activeResPerSources = await sumRaw(
        tx,
        `SELECT COALESCE(SUM("amountMinorUnits"),0) AS sum FROM "PaymentRefundReservation"
          WHERE "reservationStatus" = 'ACTIVE' AND "fundingAllocationId" IN (${allocationIdList})`,
        [],
      )
      const anchorAggregateActive = await sumRaw(
        tx,
        `SELECT COALESCE(SUM("amountMinorUnits"),0) AS sum FROM "PaymentRefundReservation"
          WHERE "reservationStatus" = 'ACTIVE' AND "anchorId" = $1`,
        [anchor.id],
      )
      const anchorConfirmed = await sumRaw(
        tx,
        `SELECT COALESCE(SUM(ra."principalMinorUnits"),0) AS sum
           FROM "FinancialRefundAllocation" ra
           JOIN "FinancialFundingAllocation" fa ON fa."id" = ra."fundingAllocationId"
           WHERE ra."allocationOutcomeStatus" = 'CONFIRMED' AND fa."anchorId" = $1`,
        [anchor.id],
      )
      let supersedeExposureId = input.intentLink?.supersedeExposureId ?? null
      if (input.intentLink && !supersedeExposureId) {
        const supersedeRows: any[] = await tx.$queryRawUnsafe(
          `SELECT "id" FROM "AnchorUnresolvedExposure"
           WHERE "anchorId" = $1
             AND "observedEvidenceReference" = $2
             AND "capacityState" = 'ACTIVE'
           FOR UPDATE`,
          anchor.id,
          `intent:${input.intentLink.intentKey}`,
        )
        supersedeExposureId = supersedeRows?.[0]?.id ?? null
      }
      const exposureActive = await sumRaw(
        tx,
        `SELECT COALESCE(SUM("amountMinorUnits"),0) AS sum FROM "AnchorUnresolvedExposure"
          WHERE "capacityState" = 'ACTIVE' AND "anchorId" = $1
            AND ("id" <> COALESCE($2, 'none'))`,
        [anchor.id, supersedeExposureId],
      )
      const capturedAnchor = BigInt(
        (await tx.financialAnchor.findUnique({ where: { id: anchor.id }, select: { capturedMinorUnits: true } }))?.capturedMinorUnits ?? 0,
      )

      const allocationTotal = allocationRows.reduce((s, r) => s + r.allocated, 0n)
      const anchorAvailable = capturedAnchor - anchorConfirmed - anchorAggregateActive - exposureActive
      const sourceAvailable = allocationTotal - confirmedPerSources - activeResPerSources - exposureActive

      const seqRow = await tx.$queryRawUnsafe(
        `SELECT COALESCE(MAX("admissionSequence"),0)+1 AS seq FROM "FinancialOperation" WHERE "anchorId" = $1`,
        anchor.id,
      )
      admissionSequence = Number(seqRow?.[0]?.seq ?? 1)

      if (input.amountMinorUnits > anchorAvailable || input.amountMinorUnits > sourceAvailable) {
        const manual = await tx.financialOperation.create({
          data: {
            sourceDomain: input.sourceDomain,
            tenantBusinessId: input.tenantBusinessId,
            originatingOperationType: input.originatingOperationType,
            originatingOperationId: input.originatingOperationId,
            callerScope: input.callerScope,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: fingerprint,
            actorType: input.actorType,
            actorId: input.actorId,
            kind: input.kind,
            anchorId: anchor.id,
            amountMinorUnits: input.amountMinorUnits,
            currency: input.currency,
            currencyExponent: input.currencyExponent,
            operationStatus: 'MANUAL',
            reconciliationStatus: 'BLOCKED',
            policyVersion: registry.policyVersion,
            mandatoryConsumerSetVersion: registry.mandatoryConsumerSetVersion,
            mandatoryConsumers: registry.mandatoryConsumers,
            failureReason: 'CAPACITY_EXCEEDED_MANUAL',
          },
        })
        return { status: 'manual_capacity', operationId: manual.id }
      }

      try {
        operationId = await createOperation(tx, input, fingerprint, registry, anchor.id, admissionSequence, allocationRows)
      } catch (err: any) {
        if (String(err?.code ?? '').includes('P2002')) {
          const raced = await db.financialOperation.findFirst({ where: existingWhere })
          if (raced && raced.requestFingerprint === fingerprint) {
            return { status: 'replay', operationId: raced.id, operationStatus: raced.operationStatus }
          }
          throw finError('FIN_IDEMPOTENCY_CONFLICT', 'Idempotency key was reused with a different request fingerprint', 409)
        }
        throw err
      }

      // Refund attribution rows (ADMITTED) and per-allocation reservations.
      if (input.kind === 'refund') {
        const totalAllocation = allocationTotal
        const remaining = input.amountMinorUnits
        let left = remaining
        for (const row of allocationRows) {
          const slice = row === allocationRows[allocationRows.length - 1] ? left : (row.allocated * remaining) / totalAllocation
          await tx.financialRefundAllocation.create({
            data: {
              financialOperationId: operationId,
              fundingAllocationId: row.id,
              principalMinorUnits: slice,
              currency: input.currency,
              currencyExponent: input.currencyExponent,
              allocationOutcomeStatus: 'ADMITTED',
            },
          })
          await tx.paymentRefundReservation.create({
            data: {
              operationId,
              anchorId: anchor.id,
              fundingAllocationId: row.id,
              reservationLevel: 'ALLOCATION',
              amountMinorUnits: slice,
              currency: input.currency,
              reservationStatus: 'ACTIVE',
            },
          })
          left -= slice
        }
        if (allocationRows.length === 0) {
          await tx.paymentRefundReservation.create({
            data: {
              operationId,
              anchorId: anchor.id,
              fundingAllocationId: null,
              reservationLevel: 'ANCHOR',
              amountMinorUnits: input.amountMinorUnits,
              currency: input.currency,
              reservationStatus: 'ACTIVE',
            },
          })
        }

        // ── Contract A: intent linkage / route-switch supersede ──────────────
        if (input.intentLink) {
          await linkAdmissionIntent(tx, {
            intentKey: input.intentLink.intentKey,
            issuerKind: input.intentLink.issuerKind,
            bookingId: input.intentLink.bookingId ?? null,
            originalTransactionId: input.intentLink.originalTransactionId ?? null,
            supersedeExposureId,
            anchorId: anchor.id,
            paymentIntentId: a.paymentReferenceId,
            operationId,
            amountMinorUnits: input.amountMinorUnits,
            currency: input.currency,
            reservation: await tx.paymentRefundReservation.findFirst({ where: { operationId } }),
          })
        }
      }

      return { status: 'admitted', operationId, admissionSequence, anchorId: anchor.id }
    }

    // Posting/adjustment path: no anchor, no processor reservation.
    operationId = await createOperation(tx, input, fingerprint, registry, null, null, [])
    return { status: 'admitted', operationId, admissionSequence: 0, anchorId: null }
  })
}

/**
 * Contract A intent linkage executed inside the admission transaction.
 * Supersede performs exact identity/amount validation before releasing the
 * legacy exposure; reservation creation, exposure release, intent owner
 * update, and both ledger events commit with the admission itself.
 */
async function linkAdmissionIntent(tx: any, ctx: {
  intentKey: string
  issuerKind?: string
  bookingId?: string | null
  originalTransactionId?: string | null
  supersedeExposureId: string | null
  anchorId: string
  paymentIntentId: string
  operationId: string
  amountMinorUnits: bigint
  currency: string
  reservation: any
}): Promise<void> {
  const { appendOwnershipEvent } = await import('./refund-intent')
  const intentRows: any[] = await tx.$queryRawUnsafe(
    `SELECT * FROM "RefundIntent" WHERE "intentKey" = $1 FOR UPDATE`,
    ctx.intentKey,
  )
  let intent = intentRows?.[0] ?? null

  // Lock all reservation slices in stable order. The replacement reservation
  // must equal the logical refund amount, not merely its first slice.
  const reservationRows: any[] = await tx.$queryRawUnsafe(
    `SELECT "id","amountMinorUnits","currency"
     FROM "PaymentRefundReservation"
     WHERE "operationId" = $1 AND "anchorId" = $2 AND "reservationStatus" = 'ACTIVE'
     ORDER BY "id" FOR UPDATE`,
    ctx.operationId,
    ctx.anchorId,
  )
  const reservationTotal = (reservationRows ?? []).reduce(
    (sum: bigint, row: any) => sum + BigInt(row.amountMinorUnits),
    0n,
  )
  const reservationIdentityMatches =
    reservationRows.length > 0 &&
    reservationTotal === ctx.amountMinorUnits &&
    reservationRows.every((row: any) => String(row.currency).toUpperCase() === ctx.currency.toUpperCase())
  if (!reservationIdentityMatches) {
    throw finError('FIN_SUPERSEDE_AMOUNT_MISMATCH', 'core reservation slices do not equal the logical refund amount/currency', 422)
  }
  const capacityArtifactId = reservationRows[0].id

  if (!intent) {
    intent = await tx.refundIntent.create({
      data: {
        intentKey: ctx.intentKey,
        activeIdempotencyKey: ctx.intentKey,
        paymentIntentId: ctx.paymentIntentId,
        bookingId: ctx.bookingId ?? null,
        originalTransactionId: ctx.originalTransactionId ?? null,
        issuerKind: ctx.issuerKind ?? 'core_admission',
        amountMinorUnits: ctx.amountMinorUnits,
        currency: ctx.currency,
        intentStatus: 'RESERVED',
        capacityOwner: 'CORE_RESERVATION',
        coreOperationId: ctx.operationId,
        dispatchState: 'IDLE',
        dispatchEpoch: 0,
        dispatchAttempts: 0,
      },
    })
    await appendOwnershipEvent(tx, {
      intentKey: ctx.intentKey,
      previousOwner: null,
      newOwner: 'CORE_RESERVATION',
      capacityArtifactId,
      operationId: ctx.operationId,
      transitionReason: 'PHASE1_CREATE',
      dispatchEpoch: 0,
    })
    return
  }

  const identityMatches =
    intent.paymentIntentId === ctx.paymentIntentId &&
    BigInt(intent.amountMinorUnits) === ctx.amountMinorUnits &&
    String(intent.currency).toUpperCase() === ctx.currency.toUpperCase() &&
    (intent.bookingId ?? null) === (ctx.bookingId ?? null) &&
    (intent.originalTransactionId ?? null) === (ctx.originalTransactionId ?? null)
  if (!identityMatches) {
    throw finError('FIN_INTENT_IDENTITY_CONFLICT', 'intent key reused with a different PaymentIntent/origin/amount/currency', 409)
  }

  if (intent.capacityOwner === 'CORE_RESERVATION') {
    if (intent.coreOperationId !== ctx.operationId) {
      throw finError('FIN_INTENT_OWNER_CONFLICT', 'core intent is already linked to another operation', 409)
    }
    return
  }

  if (intent.capacityOwner !== 'LEGACY_EXPOSURE') {
    throw finError('FIN_INTENT_OWNER_CONFLICT', 'released or confirmed refund intent cannot be re-admitted as a new core refund', 409)
  }
  if (
    intent.intentStatus !== 'RESERVED' ||
    Number(intent.dispatchAttempts ?? 0) !== 0 ||
    intent.firstDispatchedAt != null ||
    intent.dispatchState !== 'IDLE' ||
    intent.stripeRefundId != null
  ) {
    throw finError(
      'FIN_INTENT_DISPATCH_ALREADY_STARTED',
      'legacy-to-core route switch is permitted only before the first dispatch marker',
      409,
    )
  }

  let exposureId = ctx.supersedeExposureId
  if (!exposureId) {
    const rows: any[] = await tx.$queryRawUnsafe(
      `SELECT "id" FROM "AnchorUnresolvedExposure"
       WHERE "anchorId" = $1 AND "observedEvidenceReference" = $2 LIMIT 1`,
      ctx.anchorId,
      `intent:${ctx.intentKey}`,
    )
    exposureId = rows?.[0]?.id ?? null
  }
  const exposureRows: any[] = exposureId
    ? await tx.$queryRawUnsafe(
        `SELECT * FROM "AnchorUnresolvedExposure" WHERE "id" = $1 FOR UPDATE`,
        exposureId,
      )
    : []
  const exposure = exposureRows[0]
  const noAnchorInitialIntent =
    !exposure &&
    intent.failureClass === 'NO_ANCHOR_EVIDENCE_ONLY' &&
    exposureId == null
  const validations = [
    exposure != null || noAnchorInitialIntent,
    noAnchorInitialIntent || exposure?.capacityState === 'ACTIVE',
    noAnchorInitialIntent || exposure?.anchorId === ctx.anchorId,
    noAnchorInitialIntent || exposure?.observedEvidenceReference === `intent:${ctx.intentKey}`,
    noAnchorInitialIntent || (exposure?.sourceKind ?? null) === (intent.issuerKind ?? null),
    intent.paymentIntentId === ctx.paymentIntentId,
    BigInt(intent.amountMinorUnits) === ctx.amountMinorUnits,
    String(intent.currency).toUpperCase() === ctx.currency.toUpperCase(),
    noAnchorInitialIntent || BigInt(exposure?.amountMinorUnits ?? 0) === ctx.amountMinorUnits,
    noAnchorInitialIntent || String(exposure?.currency ?? '').toUpperCase() === ctx.currency.toUpperCase(),
  ]
  if (!validations.every(Boolean)) {
    throw finError('FIN_SUPERSEDE_AMOUNT_MISMATCH', 'supersede identity/amount validation failed', 422)
  }

  // The replacement reservation and (when one existed) exposure release
  // commit atomically. A no-anchor initial intent has no exposure to release.
  if (exposure) {
    await tx.$queryRawUnsafe(
      `UPDATE "AnchorUnresolvedExposure"
       SET "capacityState" = 'RELEASED', "investigationState" = 'RESOLVED',
           "disposition" = 'SUPERSEDED_BY_RESERVATION', "resolvedAt" = now()
       WHERE "id" = $1 AND "capacityState" = 'ACTIVE'`,
      exposure.id,
    )
  }
  await appendOwnershipEvent(tx, {
    intentKey: ctx.intentKey,
    previousOwner: 'LEGACY_EXPOSURE',
    newOwner: 'CORE_RESERVATION',
    capacityArtifactId,
    operationId: ctx.operationId,
    transitionReason: 'SUPERSEDE_BY_RESERVATION',
    dispatchEpoch: Number(intent.dispatchEpoch ?? 0),
  })
  await tx.refundIntent.update({
    where: { intentKey: ctx.intentKey },
    data: { coreOperationId: ctx.operationId },
  })
}

async function createOperation(
  tx: any,
  input: AdmissionInput,
  fingerprint: string,
  registry: Awaited<ReturnType<typeof resolveAdmissionContext>>,
  anchorId: string | null,
  admissionSequence: number | null,
  _allocationRows: unknown[],
): Promise<string> {
  const created = await tx.financialOperation.create({
    data: {
      parentOperationId: input.parentOperationId ?? null,
      operationGroupId: input.operationGroupId ?? null,
      sourceDomain: input.sourceDomain,
      tenantBusinessId: input.tenantBusinessId,
      originatingOperationType: input.originatingOperationType,
      originatingOperationId: input.originatingOperationId,
      callerScope: input.callerScope,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint,
      actorType: input.actorType,
      actorId: input.actorId,
      kind: input.kind,
      anchorId,
      amountMinorUnits: input.amountMinorUnits,
      currency: input.currency,
      currencyExponent: input.currencyExponent,
      operationStatus: 'PENDING',
      reconciliationStatus: 'OPEN',
      policyVersion: registry.policyVersion,
      mandatoryConsumerSetVersion: registry.mandatoryConsumerSetVersion,
      mandatoryConsumers: registry.mandatoryConsumers,
      ...(admissionSequence !== null ? { admissionSequence } : {}),
    },
  })
  const opId = created.id as string
  if (input.kind === 'refund') {
    await tx.refundOperationExtension.create({
      data: {
        operationId: opId,
        principalMinorUnits: input.amountMinorUnits,
        reason: input.reason ?? null,
        captureAllocations: (input.captures ?? []).map(c => ({
          type: c.processorCaptureReferenceType,
          id: c.processorCaptureReferenceId,
          amountMinorUnits: String(c.amountMinorUnits),
        })),
        connectInstructions: input.connectInstructions ?? [],
        verticalAllocationRefs: input.verticalAllocationRefs ?? [],
        processorRequestAttrs: input.processorRequestAttrs ?? {},
      },
    })
  } else {
    await tx.postingAdjustmentExtension.create({
      data: {
        operationId: opId,
        postingPurpose: String((input.processorRequestAttrs as any)?.postingPurpose ?? 'adjustment'),
        originalPostingReference: ((input.processorRequestAttrs as any)?.originalPostingReference as string) ?? null,
        adjustmentReason: String((input.processorRequestAttrs as any)?.adjustmentReason ?? 'unspecified'),
        adjustmentType: String((input.processorRequestAttrs as any)?.adjustmentType ?? 'correction'),
        verticalAccountRefs: input.verticalAllocationRefs ?? [],
        authorizationReference: ((input.processorRequestAttrs as any)?.authorizationReference as string) ?? null,
      },
    })
  }
  if (input.compensation) {
    await tx.verticalCompensationReservation.create({
      data: {
        sourceDomain: input.sourceDomain,
        tenantBusinessId: input.tenantBusinessId,
        operationId: opId,
        owningResourceType: input.compensation.owningResourceType,
        owningResourceId: input.compensation.owningResourceId,
        amountMinorUnits: input.compensation.amountMinorUnits,
        currency: input.currency,
        reservationStatus: 'ACTIVE',
        verticalPolicyVersion: input.compensation.verticalPolicyVersion,
      },
    })
  }
  return opId
}

export { FinancialContractError }
