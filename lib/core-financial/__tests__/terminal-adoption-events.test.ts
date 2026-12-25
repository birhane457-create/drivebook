import { describe, expect, it } from 'vitest'
import { applyRefundTerminalOutcome } from '../terminal'
import { adoptOperationOutcome, recordExternalObservation } from '../adoption'
import { recordOutcomeAcknowledgement } from '../events'
import { makeFakeDb } from './fake-db'

const opFixture = (overrides: Record<string, any> = {}) => ({
  id: 'op-1',
  kind: 'refund',
  operationStatus: 'PENDING',
  amountMinorUnits: 5000n,
  currency: 'AUD',
  anchorId: 'anchor-1',
  reconciliationStatus: 'OPEN',
  mandatoryConsumers: ['driving_financial_projection'],
  eventSchemaVersion: '1',
  operationGroupId: null,
  sourceDomain: 'driving_marketplace',
  tenantBusinessId: 'biz-1',
  originatingOperationType: 'admin_transaction_refund',
  originatingOperationId: 'txn-1',
  policyVersion: 'p7',
  actorType: 'ADMIN',
  actorId: 'admin-1',
  ...overrides,
})

const refInput = {
  processorScopeKey: 'stripe|platform|platform|LIVE|stripe-adapter|v',
  processorObjectType: 'refund',
  processorObjectId: 're_1',
}

describe('terminal transition routine', () => {
  it('applies exact-match success atomically: status, allocations, reservations, references, attempts, outbox', async () => {
    const { db, created, updates } = makeFakeDb({ operationById: { 'op-1': opFixture() } })
    const result = await applyRefundTerminalOutcome(db, {
      operationId: 'op-1',
      outcome: { kind: 'succeeded', confirmedAmountMinorUnits: 5000n, currency: 'AUD', processorRefs: [refInput] },
    })
    expect(result.status).toBe('SUCCEEDED')
    expect(updates.financialOperation[0].data).toMatchObject({ operationStatus: 'SUCCEEDED', reconciliationStatus: 'AWAITING_VERTICAL_ACK' })
    expect(updates.refundAllocationMany[0].data.allocationOutcomeStatus).toBe('CONFIRMED')
    expect(updates.paymentReservationMany[0].data.reservationStatus).toBe('RELEASED')
    expect(created.processorReference[0]).toMatchObject({ adoptionStatus: 'ADOPTED', processorObjectId: 're_1' })
    expect(created.financialOutboxEvent[0].payload).toMatchObject({ operationStatus: 'SUCCEEDED', amountMinorUnits: '5000' })
    expect(updates.operationAttemptMany[0].data.attemptStatus).toBe('RECONCILED')
  })

  it('routes amount mismatches to MANUAL with an observation and unresolved exposure', async () => {
    const { db, created, updates } = makeFakeDb({ operationById: { 'op-1': opFixture() } })
    const result = await applyRefundTerminalOutcome(db, {
      operationId: 'op-1',
      outcome: { kind: 'succeeded', confirmedAmountMinorUnits: 4000n, currency: 'AUD', processorRefs: [refInput] },
    })
    expect(result.status).toBe('INTEGRITY')
    expect(updates.financialOperation[0].data).toMatchObject({ operationStatus: 'MANUAL', failureReason: 'FIN_OUTCOME_AMOUNT_MISMATCH', reconciliationStatus: 'BLOCKED' })
    expect(created.anchorUnresolvedExposure[0]).toMatchObject({ amountMinorUnits: 4000n, exposureStatus: 'ACTIVE' })
    expect(created.paymentRefundReservation ?? []).toHaveLength(0)
  })

  it('maps provider pending to UNKNOWN with retained reservations, failure to FAILED with released reservations, and cancel to MANUAL', async () => {
    const pending = makeFakeDb({ operationById: { 'op-1': opFixture() } })
    expect((await applyRefundTerminalOutcome(pending.db, { operationId: 'op-1', outcome: { kind: 'provider_pending', processorStatus: 'pending' } })).status).toBe('UNKNOWN')
    expect(pending.updates.financialOperation[0].data.operationStatus).toBe('UNKNOWN')

    const failed = makeFakeDb({ operationById: { 'op-1': opFixture() } })
    const failedResult = await applyRefundTerminalOutcome(failed.db, {
      operationId: 'op-1',
      outcome: { kind: 'failed', failureReason: 'stripe_refund_failed', processorRefs: [refInput] },
    })
    expect(failedResult.status).toBe('FAILED')
    expect(failed.updates.refundAllocationMany[0].data.allocationOutcomeStatus).toBe('ATTEMPTED')
    expect(failed.updates.paymentReservationMany[0].data.reservationStatus).toBe('RELEASED')

    const canceled = makeFakeDb({ operationById: { 'op-1': opFixture() } })
    const canceledResult = await applyRefundTerminalOutcome(canceled.db, { operationId: 'op-1', outcome: { kind: 'canceled' } })
    expect(canceledResult.status).toBe('MANUAL')
    expect(canceled.created.paymentRefundReservation ?? []).toHaveLength(0)
  })
})

describe('adoption and acknowledgement lifecycle', () => {
  it('records an anchor-level observation exactly once with a single-count exposure', async () => {
    const first = makeFakeDb({})
    const once = await recordExternalObservation(first.db, { ...refInput, anchorId: 'anchor-1', amountMinorUnits: 2000n, currency: 'AUD' })
    expect(once.exposureApplied).toBe(true)
    expect(first.created.anchorUnresolvedExposure).toHaveLength(1)

    const second = makeFakeDb({
      observationByScope: { re_1: { id: 'obs-1' } },
    })
    const replay = await recordExternalObservation(second.db, { ...refInput, anchorId: 'anchor-1', amountMinorUnits: 2000n, currency: 'AUD' })
    expect(replay.exposureApplied).toBe(false)
    expect(second.created.anchorUnresolvedExposure ?? []).toHaveLength(0)
  })

  it('adopts by exact operation and attempt identity, reducing the matching exposure and terminalising success', async () => {
    const { db, created, updates } = makeFakeDb({
      operationById: { 'op-1': opFixture({ operationStatus: 'UNKNOWN' }) },
      attemptRows: [{ id: 'att-1', operationId: 'op-1', attemptNumber: 1, processorIdempotencyKey: 'refund-op-1-a1' }],
      observationByScope: { re_1: { id: 'obs-1', anchorId: 'anchor-1', amountMinorUnits: 5000n, currency: 'AUD' } },
      exposureRows: [{ id: 'exp-1', amountMinorUnits: 5000n, exposureStatus: 'ACTIVE', observedEvidenceReference: 'obs:re_1', anchorId: 'anchor-1' }],
    })
    const result = await adoptOperationOutcome(db, {
      operationId: 'op-1',
      attemptNumber: 1,
      ...refInput,
    })
    expect(result.status).toBe('SUCCEEDED')
    expect(created.processorReference[0]).toMatchObject({ adoptionStatus: 'ADOPTED', operationId: 'op-1' })
    expect(updates.anchorUnresolvedExposure[0].data).toMatchObject({ exposureStatus: 'RESOLVED', amountMinorUnits: 0n })
    expect(updates.externalProcessorOutcome[0].data).toMatchObject({ reconciliationState: 'ADOPTED', adoptedOperationId: 'op-1' })
  })

  it('rejects adoption without an exact attempt identity', async () => {
    const { db } = makeFakeDb({ operationById: { 'op-1': opFixture() }, attemptRows: [] })
    await expect(adoptOperationOutcome(db, { operationId: 'op-1', attemptNumber: 1, ...refInput })).rejects.toMatchObject({ code: 'FIN_REFERENCE_DISPUTED' })
  })

  it('keeps observers non-blocking, satisfies mandatory acknowledgements, and reconciles the operation', async () => {
    const op = opFixture({ operationStatus: 'SUCCEEDED', reconciliationStatus: 'AWAITING_VERTICAL_ACK', anchorId: 'anchor-1' })
    const observerFirst = makeFakeDb({ operationById: { 'op-1': op } })
    const observerResult = await recordOutcomeAcknowledgement(observerFirst.db, {
      eventId: 'evt-1', operationId: 'op-1', consumerIdentity: 'email_observer', sourceDomain: 'driving_marketplace', result: 'CONSUMED',
    })
    expect(observerResult.reconciliationStatus).toBe('AWAITING_VERTICAL_ACK')

    const acked = makeFakeDb({
      operationById: { 'op-1': op },
      acknowledgementRows: [{ eventId: 'evt-0', consumerIdentity: 'driving_financial_projection' }],
    })
    const mandatoryResult = await recordOutcomeAcknowledgement(acked.db, {
      eventId: 'evt-1', operationId: 'op-1', consumerIdentity: 'driving_financial_projection', sourceDomain: 'driving_marketplace', result: 'CONSUMED', postingReference: 'txn-9',
    })
    expect(mandatoryResult.reconciliationStatus).toBe('RECONCILED')
    expect(acked.updates.compensationMany[0].data.reservationStatus).toBe('CONSUMED')
  })

  it('blocks reconciliation on a mandatory MANUAL_HOLD', async () => {
    const { db, updates } = makeFakeDb({ operationById: { 'op-1': opFixture({ operationStatus: 'SUCCEEDED' }) } })
    const result = await recordOutcomeAcknowledgement(db, {
      eventId: 'evt-2', operationId: 'op-1', consumerIdentity: 'driving_financial_projection', sourceDomain: 'driving_marketplace', result: 'MANUAL_HOLD',
    })
    expect(result.reconciliationStatus).toBe('BLOCKED')
    expect(updates.financialOperation[0].data.reconciliationStatus).toBe('BLOCKED')
  })
})
