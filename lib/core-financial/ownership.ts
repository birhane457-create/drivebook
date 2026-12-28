/**
 * Contract A — ownership-history-aware reversal for late dispatch
 * observations (INV-A12'). Restoration is derived exclusively from the
 * append-only RefundCapacityOwnershipEvent ledger; missing or contradictory
 * history yields the REVERSAL_OWNERSHIP_UNKNOWN full-anchor ACTIVE hold.
 * Reopening, artifact restoration, and owner update commit atomically.
 */

import { appendOwnershipEvent } from './refund-intent'
import { insertExposureValidated, insertHoldExposure } from './exposures'

export type LedgerEventRow = {
  sequence: number
  previousOwner: string | null
  newOwner: string
  capacityArtifactId: string | null
  operationId: string | null
  transitionReason: string
}

export type ChainValidation =
  | { ok: true }
  | { ok: false; contradiction: string }

export function validateOwnershipChain(events: LedgerEventRow[]): ChainValidation {
  if (events.length === 0) return { ok: false, contradiction: 'EMPTY_CHAIN' }
  const sorted = [...events].sort((a, b) => a.sequence - b.sequence)
  if (sorted[0].sequence !== 1) return { ok: false, contradiction: 'FIRST_SEQUENCE_NOT_ONE' }
  if (sorted[0].transitionReason !== 'PHASE1_CREATE' || sorted[0].previousOwner !== null) {
    return { ok: false, contradiction: 'FIRST_EVENT_NOT_PHASE1_CREATE_NULL_PREV' }
  }
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].sequence !== sorted[i - 1].sequence + 1) {
      return { ok: false, contradiction: 'SEQUENCE_GAP' }
    }
    if (sorted[i].previousOwner !== sorted[i - 1].newOwner) {
      return { ok: false, contradiction: 'PREVIOUS_OWNER_MISMATCH' }
    }
    const artifactBearing = ['LEGACY_EXPOSURE', 'CORE_RESERVATION', 'CONFIRMED_ALLOCATION']
    if (artifactBearing.includes(sorted[i].newOwner) && sorted[i].capacityArtifactId == null) {
      return { ok: false, contradiction: 'NULL_ARTIFACT_FOR_OWNER_TRANSITION' }
    }
  }
  return { ok: true }
}

function lastArtifactBearingOwnerBeforeTerminal(chain: LedgerEventRow[]): LedgerEventRow | null {
  const sorted = [...chain].sort((a, b) => a.sequence - b.sequence)
  const terminalIdx = sorted.findIndex(e => e.transitionReason === 'TERMINAL_FAILURE')
  const boundary = terminalIdx === -1 ? sorted.length : terminalIdx
  const artifactBearing = ['LEGACY_EXPOSURE', 'CORE_RESERVATION', 'CONFIRMED_ALLOCATION']
  for (let i = boundary - 1; i >= 0; i--) {
    if (artifactBearing.includes(sorted[i].newOwner)) return sorted[i]
  }
  return null
}

/**
 * Reconcile a late dispatch observation against the intent's committed state.
 * Equal refund id → idempotent no-op. A divergent refund id against a
 * REJECTED_DEFINITIVE intent reopens fail-closed capacity using the ledger.
 */
export async function reconcileLateObservation(db: any, input: {
  intentKey: string
  observedRefundId?: string | null
  observedAmountMinorUnits?: bigint | null
  observedCurrency?: string | null
}): Promise<{ outcome: 'ALREADY_RECORDED' | 'CONFLICT_HOLD' | 'REVERSED_LEGACY' | 'REVERSED_CORE' | 'REVERSED_UNKNOWN_HOLD' | 'INTENT_OPEN' }> {
  return db.$transaction(async (tx: any) => {
    const intent = await tx.refundIntent.findUnique({ where: { intentKey: input.intentKey } })
    if (!intent) return { outcome: 'INTENT_OPEN' as const }
    if (['REJECTED_DEFINITIVE', 'ABANDONED'].includes(intent.intentStatus) && !input.observedRefundId) {
      await applyReversalHold(tx, intent, 'LATE_OBSERVATION_REFUND_ID_MISSING')
      return { outcome: 'REVERSED_UNKNOWN_HOLD' as const }
    }
    if (input.observedRefundId) {
      if (input.observedAmountMinorUnits == null || !input.observedCurrency) {
        await applyReversalHold(tx, intent, 'LATE_OBSERVATION_IDENTITY_INCOMPLETE')
        return { outcome: 'REVERSED_UNKNOWN_HOLD' as const }
      }
      if (
        input.observedAmountMinorUnits !== BigInt(intent.amountMinorUnits) ||
        input.observedCurrency.toUpperCase() !== String(intent.currency).toUpperCase()
      ) {
        await applyReversalHold(tx, intent, 'LATE_OBSERVATION_IDENTITY_MISMATCH')
        return { outcome: 'CONFLICT_HOLD' as const }
      }
    }
    if (!['REJECTED_DEFINITIVE', 'ABANDONED'].includes(intent.intentStatus)) {
      if (intent.stripeRefundId && input.observedRefundId && intent.stripeRefundId !== input.observedRefundId) {
        await applyReversalHold(tx, intent, 'LATE_OBSERVATION_REFUND_ID_CONFLICT')
        return { outcome: 'CONFLICT_HOLD' as const }
      }
      return { outcome: 'INTENT_OPEN' as const }
    }
    if (intent.stripeRefundId && input.observedRefundId && intent.stripeRefundId === input.observedRefundId) {
      return { outcome: 'ALREADY_RECORDED' as const }
    }

    const events: LedgerEventRow[] = await tx.refundCapacityOwnershipEvent.findMany({
      where: { intentKey: input.intentKey },
    })
    const validation = validateOwnershipChain(events)
    if (!validation.ok) {
      await applyReversalHold(tx, intent, `REVERSAL_OWNERSHIP_UNKNOWN:${validation.contradiction}`)
      return { outcome: 'REVERSED_UNKNOWN_HOLD' as const }
    }
    const pivot = lastArtifactBearingOwnerBeforeTerminal(events)
    const amount = input.observedAmountMinorUnits ?? BigInt(intent.amountMinorUnits)
    const currency = input.observedCurrency ?? intent.currency
    const epoch = Number(intent.dispatchEpoch ?? 0)

    if (!pivot) {
      await applyReversalHold(tx, intent, 'REVERSAL_OWNERSHIP_UNKNOWN:NO_ARTIFACT_TRANSITION')
      return { outcome: 'REVERSED_UNKNOWN_HOLD' as const }
    }

    if (pivot.newOwner === 'LEGACY_EXPOSURE') {
      const exposureRes = await insertExposureValidated(tx, {
        anchorId: await anchorIdFor(tx, intent.paymentIntentId),
        observedEvidenceReference: `intent:${input.intentKey}`,
        amountMinorUnits: amount,
        currency,
        sourceKind: intent.issuerKind,
        failureClass: 'REVERSAL_REOPEN',
        investigationState: 'OPEN',
        capacityState: 'ACTIVE',
      })
      await appendOwnershipEvent(tx, {
        intentKey: input.intentKey,
        previousOwner: 'RELEASED',
        newOwner: 'LEGACY_EXPOSURE',
        capacityArtifactId: exposureRes.exposureId,
        transitionReason: 'REVERSAL_REOPEN',
        dispatchEpoch: epoch,
      })
      await tx.refundIntent.update({
        where: { intentKey: input.intentKey },
        data: { intentStatus: 'UNKNOWN_OUTCOME', dispatchState: 'RETURNED', resolvedAt: null },
      })
      return { outcome: 'REVERSED_LEGACY' as const }
    }

    if (pivot.newOwner === 'CORE_RESERVATION') {
      const coreOperationId = pivot.operationId ?? intent.coreOperationId ?? null
      if (!coreOperationId) {
        await applyReversalHold(tx, intent, 'REVERSAL_CORE_OPERATION_MISSING')
        return { outcome: 'REVERSED_UNKNOWN_HOLD' as const }
      }
      const reservation = await tx.paymentRefundReservation.create({
        data: {
          operationId: coreOperationId,
          anchorId: await anchorIdFor(tx, intent.paymentIntentId),
          fundingAllocationId: null,
          reservationLevel: 'ANCHOR',
          amountMinorUnits: amount,
          currency,
          reservationStatus: 'ACTIVE',
        },
      })
      if (pivot.operationId) {
        await tx.financialOperation.update({
          where: { id: pivot.operationId },
          data: { operationStatus: 'UNKNOWN' },
        })
      }
      await appendOwnershipEvent(tx, {
        intentKey: input.intentKey,
        previousOwner: 'RELEASED',
        newOwner: 'CORE_RESERVATION',
        capacityArtifactId: reservation.id,
        operationId: coreOperationId,
        transitionReason: 'REVERSAL_REOPEN',
        dispatchEpoch: epoch,
      })
      await tx.refundIntent.update({
        where: { intentKey: input.intentKey },
        data: { intentStatus: 'UNKNOWN_OUTCOME', dispatchState: 'RETURNED', resolvedAt: null },
      })
      return { outcome: 'REVERSED_CORE' as const }
    }

    // CONFIRMED_ALLOCATION pivot — terminal capacity; escalate to conflict hold.
    await applyReversalHold(tx, intent, 'REVERSAL_ALLOCATION_TERMINAL_CONFLICT')
    return { outcome: 'CONFLICT_HOLD' as const }
  })
}

async function anchorIdFor(tx: any, paymentIntentId: string): Promise<string> {
  const rows: any[] = await tx.$queryRawUnsafe(
    `SELECT "id" FROM "FinancialAnchor"
     WHERE "paymentReferenceType" = 'payment_intent' AND "paymentReferenceId" = $1 LIMIT 1`,
    paymentIntentId,
  )
  if (!rows?.[0]) throw new Error(`reversal anchor missing for PI ${paymentIntentId}`)
  return rows[0].id
}

async function applyReversalHold(tx: any, intent: any, reason: string): Promise<void> {
  const anchorId = await anchorIdFor(tx, intent.paymentIntentId)
  const capturedRows: any[] = await tx.$queryRawUnsafe(
    `SELECT "capturedMinorUnits" FROM "FinancialAnchor" WHERE "id" = $1`,
    anchorId,
  )
  const captured = BigInt(capturedRows?.[0]?.capturedMinorUnits ?? intent.amountMinorUnits)
  await insertHoldExposure(tx, {
    anchorId,
    holdReference: `hold:reversal-ownership-unknown:${intent.paymentIntentId}`,
    amountMinorUnits: captured,
    currency: intent.currency,
    reason,
  })
  await tx.refundIntent.update({
    where: { intentKey: intent.intentKey },
    data: { intentStatus: 'UNKNOWN_OUTCOME', dispatchState: 'RETURNED', resolvedAt: null, failureClass: reason },
  })
}
