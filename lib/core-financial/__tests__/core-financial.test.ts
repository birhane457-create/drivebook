import { describe, expect, it } from 'vitest'
import { canonicalJson, computeRequestFingerprint } from '../fingerprint'
import { resolveAdmissionContext } from '../registry'
import { admitFinancialOperation, type AdmissionInput } from '../admission'
import { FinancialContractError } from '../errors'
import { makeFakeDb } from './fake-db'
import { claimPendingRefundOperations, executeRefundOperation } from '../refund-worker'

const domainRow = {
  sourceDomain: 'driving_marketplace',
  enabled: true,
  permittedOperationTypes: ['booking_cancellation', 'admin_transaction_refund'],
  permittedCallerScopes: ['admin_route', 'public_route'],
  mandatoryConsumers: ['driving_financial_projection'],
  mandatoryConsumerSetVersion: 3,
  policyVersion: 'p7',
}
const scopeRow = { callerScope: 'admin_route', enabled: true }

function baseInput(overrides: Partial<AdmissionInput> = {}): AdmissionInput {
  return {
    sourceDomain: 'driving_marketplace',
    tenantBusinessId: 'biz-1',
    originatingOperationType: 'admin_transaction_refund',
    originatingOperationId: 'txn-1',
    callerScope: 'admin_route',
    idempotencyKey: 'key-1',
    actorType: 'ADMIN',
    actorId: 'admin-1',
    kind: 'refund',
    amountMinorUnits: 5000n,
    currency: 'AUD',
    currencyExponent: 2,
    anchor: {
      processorScopeKey: 'stripe|platform|platform|LIVE|stripe-adapter|v',
      processor: 'stripe',
      platformAccount: 'platform',
      connectedAccount: null,
      environment: 'LIVE',
      adapterId: 'stripe-adapter',
      adapterVersion: 'v',
      paymentReferenceType: 'payment_intent',
      paymentReferenceId: 'pi_1',
      currency: 'AUD',
      currencyExponent: 2,
    },
    captures: [{ processorCaptureReferenceType: 'charge', processorCaptureReferenceId: 'ch_1', amountMinorUnits: 10000n, currency: 'AUD' }],
    fundingAllocations: [
      {
        captureReferenceId: 'ch_1',
        sourceDomain: 'driving_marketplace',
        tenantBusinessId: 'biz-1',
        fundingSourceType: 'marketplace_original_payment',
        fundingSourceReference: 'txn-1',
        allocatedMinorUnits: 10000n,
      },
    ],
    compensation: {
      owningResourceType: 'driving_wallet_funding',
      owningResourceId: 'pi_1',
      amountMinorUnits: 5000n,
      verticalPolicyVersion: 'driving-refund-policy-1',
    },
    ...overrides,
  } as AdmissionInput
}

describe('fingerprint canonicalization', () => {
  it('is order-independent and stable', () => {
    const a = computeRequestFingerprint({ z: 1, a: { y: [1, 2], x: 's' } })
    const b = computeRequestFingerprint({ a: { x: 's', y: [1, 2] }, z: 1 })
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
  })
})

describe('registry fail-closed resolution', () => {
  it('rejects unknown domains, operation types, and caller scopes', async () => {
    const { db } = makeFakeDb({ domain: { driving_marketplace: domainRow }, callerScope: { admin_route: scopeRow } })
    await expect(resolveAdmissionContext(db, { sourceDomain: 'tradie_saas', originatingOperationType: 'booking_cancellation', callerScope: 'admin_route' })).rejects.toMatchObject({ code: 'FIN_DOMAIN_UNREGISTERED' })
    await expect(resolveAdmissionContext(db, { sourceDomain: 'driving_marketplace', originatingOperationType: 'unknown_type', callerScope: 'admin_route' })).rejects.toMatchObject({ code: 'FIN_OPERATION_TYPE_UNREGISTERED' })
    await expect(resolveAdmissionContext(db, { sourceDomain: 'driving_marketplace', originatingOperationType: 'admin_transaction_refund', callerScope: 'ghost_scope' })).rejects.toMatchObject({ code: 'FIN_CALLER_SCOPE_UNREGISTERED' })
    const ctx = await resolveAdmissionContext(db, { sourceDomain: 'driving_marketplace', originatingOperationType: 'admin_transaction_refund', callerScope: 'admin_route' })
    expect(ctx).toMatchObject({ policyVersion: 'p7', mandatoryConsumerSetVersion: 3, mandatoryConsumers: ['driving_financial_projection'] })
  })
})

describe('admission contract', () => {
  it('replays an identical scoped key and fingerprint without new rows', async () => {
    const input = baseInput()
    const { db, created } = makeFakeDb({
      domain: { driving_marketplace: domainRow },
      callerScope: { admin_route: scopeRow },
      operationByScopeKey: { id: 'op-existing', requestFingerprint: computeRequestFingerprint(admissionFingerprintView(input)), operationStatus: 'PENDING' },
    })
    const result = await admitFinancialOperation(db, input)
    expect(result).toEqual({ status: 'replay', operationId: 'op-existing', operationStatus: 'PENDING' })
    expect(created.financialOperation ?? []).toHaveLength(0)
  })

  it('rejects key reuse with a different fingerprint', async () => {
    const input = baseInput()
    const { db } = makeFakeDb({
      domain: { driving_marketplace: domainRow },
      callerScope: { admin_route: scopeRow },
      operationByScopeKey: { id: 'op-existing', requestFingerprint: 'different', operationStatus: 'PENDING' },
    })
    await expect(admitFinancialOperation(db, input)).rejects.toBeInstanceOf(FinancialContractError)
  })

  it('admits atomically with attribution, reservations, extension, and compensation snapshot', async () => {
    const { db, created, updates } = makeFakeDb({ domain: { driving_marketplace: domainRow }, callerScope: { admin_route: scopeRow } })
    const result = await admitFinancialOperation(db, baseInput())
    expect(result.status).toBe('admitted')
    expect(created.financialOperation).toHaveLength(1)
    expect(created.financialOperation[0]).toMatchObject({ operationStatus: 'PENDING', mandatoryConsumerSetVersion: 3, policyVersion: 'p7', admissionSequence: 1 })
    expect(created.financialRefundAllocation).toHaveLength(1)
    expect(created.paymentRefundReservation).toHaveLength(1)
    expect(created.verticalCompensationReservation).toHaveLength(1)
    expect(created.refundOperationExtension).toHaveLength(1)
    expect(updates.financialAnchor?.[0]?.data.capturedMinorUnits).toBe(10000n)
  })

  it('admits a posting_adjustment operation with its extension atomically and no anchor or reservation', async () => {
    const { db, created } = makeFakeDb({ domain: { driving_marketplace: domainRow }, callerScope: { admin_route: scopeRow } })
    const result = await admitFinancialOperation(db, {
      ...baseInput(),
      kind: 'posting_adjustment' as const,
      anchor: undefined,
      captures: undefined,
      fundingAllocations: undefined,
      compensation: null,
      processorRequestAttrs: {
        postingPurpose: 'wallet_correction',
        originalPostingReference: 'wt-123',
        adjustmentReason: 'insufficient_prior_debit',
        adjustmentType: 'reversal',
        authorizationReference: 'auth-1',
      },
      verticalAllocationRefs: [],
    })
    expect(result.status).toBe('admitted')
    expect(created.financialOperation).toHaveLength(1)
    expect(created.financialOperation[0]).toMatchObject({ kind: 'posting_adjustment', operationStatus: 'PENDING' })
    expect(created.postingAdjustmentExtension).toHaveLength(1)
    expect(created.postingAdjustmentExtension[0]).toMatchObject({
      postingPurpose: 'wallet_correction',
      adjustmentReason: 'insufficient_prior_debit',
      adjustmentType: 'reversal',
    })
    expect(created.paymentRefundReservation ?? []).toHaveLength(0)
    expect(created.verticalCompensationReservation ?? []).toHaveLength(0)
    expect(created.financialAnchor ?? []).toHaveLength(0)
  })

  it('routes over-capacity requests to MANUAL with the requested amount and no reservation', async () => {
    const { db, created } = makeFakeDb({
      domain: { driving_marketplace: domainRow },
      callerScope: { admin_route: scopeRow },
      sums: { anchorActiveReservation: '10000', confirmedAllocation: '0', activeReservation: '0', anchorConfirmed: '0', exposure: '0' },
    })
    const result = await admitFinancialOperation(db, baseInput({ amountMinorUnits: 12000n }))
    expect(result).toMatchObject({ status: 'manual_capacity' })
    expect(created.financialOperation[0]).toMatchObject({ operationStatus: 'MANUAL', failureReason: 'CAPACITY_EXCEEDED_MANUAL', amountMinorUnits: 12000n })
    expect(created.paymentRefundReservation ?? []).toHaveLength(0)
    expect(created.verticalCompensationReservation ?? []).toHaveLength(0)
  })

  it('U-2 recheck extracts bookingId from verticalAllocationRefs, not fundingAllocations reference', async () => {
    // The funding allocation fundingSourceReference is a Transaction ID or PI ID
    // in driving-issues.ts — not a Booking ID. The recheck must look in
    // verticalAllocationRefs[n].bookingId.
    //
    // This test passes anchorByScope:null so the admission creates a fresh
    // NEW_NO_LEGACY anchor (historyStatus=CONFIRMED). The recheck then runs
    // and must find legacy evidence via the booking marker (stripeRefundId set)
    // using the bookingId from verticalAllocationRefs — NOT from
    // fundingAllocations[0].fundingSourceReference ('txn-1', a Transaction ID).
    const { db, created } = makeFakeDb({
      domain: { driving_marketplace: domainRow },
      callerScope: { admin_route: scopeRow },
      anchorByScope: null,  // force fresh anchor creation
      bookingMarkerRace: { stripeRefundId: 're_legacy', paymentIntentId: 'pi_1' },
    })
    const inputWithBookingRef = baseInput({
      anchor: { ...baseInput().anchor!, admissionMode: 'NEW_NO_LEGACY' },
      verticalAllocationRefs: [{ bookingId: 'booking-99' }],
    })
    const result = await admitFinancialOperation(db, inputWithBookingRef)
    // The recheck found legacy evidence via the booking lookup and blocked the admission.
    expect(result.status).toBe('manual_capacity')
    expect(created.financialOperation[0]).toMatchObject({ failureReason: 'LEGACY_EVIDENCE_RACE_BLOCKED' })
  })
})

function admissionFingerprintView(input: AdmissionInput) {
  return {
    sourceDomain: input.sourceDomain,
    tenantBusinessId: input.tenantBusinessId,
    originatingOperationType: input.originatingOperationType,
    originatingOperationId: input.originatingOperationId,
    kind: input.kind,
    amountMinorUnits: String(input.amountMinorUnits),
    currency: input.currency,
    currencyExponent: input.currencyExponent,
    anchor: input.anchor ?? null,
    captures: (input.captures ?? []).map(c => ({ t: c.processorCaptureReferenceType, id: c.processorCaptureReferenceId, amt: String(c.amountMinorUnits), cur: c.currency })),
    fundingAllocations: (input.fundingAllocations ?? []).map(a => ({ capture: a.captureReferenceId, type: a.fundingSourceType, ref: a.fundingSourceReference, amt: String(a.allocatedMinorUnits) })),
    compensation: input.compensation ? { resourceType: input.compensation.owningResourceType, resourceId: input.compensation.owningResourceId, amt: String(input.compensation.amountMinorUnits) } : null,
    connectInstructions: [],
    policyVersion: 'p7',
  }
}

// ── Worker claim tests ────────────────────────────────────────────────────────

function makeWorkerDb(opts: {
  pendingOps?: Array<{ id: string; amountMinorUnits: string; currency: string; paymentReferenceId: string; processorScopeKey: string }>
  existingPreparedAttempt?: { id: string; attemptNumber: number; processorIdempotencyKey: string } | null
  stripeResult?: 'succeeded' | 'failed' | 'econnrefused'
}) {
  const { pendingOps = [], existingPreparedAttempt = null, stripeResult = 'succeeded' } = opts
  const created: Record<string, any[]> = {}

  const db: any = {
    async $transaction(fn: any) { return fn(db) },
    async $queryRawUnsafe(sql: string, ...params: any[]) {
      if (sql.includes('FOR UPDATE OF fo SKIP LOCKED')) {
        return pendingOps.map(op => ({
          id: op.id,
          amountMinorUnits: op.amountMinorUnits,
          currency: op.currency,
          paymentReferenceId: op.paymentReferenceId,
          processorScopeKey: op.processorScopeKey,
        }))
      }
      if (sql.includes('"attemptStatus" = \'PREPARED\'') || sql.includes("attemptStatus = 'PREPARED'")) {
        // Crash-recovery check for existing PREPARED attempt.
        return existingPreparedAttempt ? [existingPreparedAttempt] : []
      }
      if (sql.includes('MAX("attemptNumber")')) return [{ n: existingPreparedAttempt ? existingPreparedAttempt.attemptNumber + 1 : 1 }]
      if (sql.includes('FOR UPDATE') && sql.includes('FinancialOperation')) {
        const op = pendingOps[0]
        return [{ operationStatus: 'PENDING', kind: 'refund', amountMinorUnits: op?.amountMinorUnits ?? '5000', currency: op?.currency ?? 'AUD', anchorId: 'anchor-1' }]
      }
      return []
    },
    operationAttempt: {
      async create({ data }: any) {
        const row = { id: `att-${Date.now()}`, ...data }
        ;(created.operationAttempt ??= []).push(row)
        return row
      },
      async updateMany({ where, data }: any) {
        ;(created.attemptUpdates ??= []).push({ where, data })
        return { count: 1 }
      },
    },
    financialOperation: {
      async update({ where, data }: any) {
        ;(created.operationUpdates ??= []).push({ where, data })
        return { id: where.id, ...data }
      },
    },
  }
  return { db, created }
}

describe('worker claim — no DISPATCHING operation status', () => {
  it('claim creates a PREPARED attempt atomically and returns it in the claim object', async () => {
    const { db, created } = makeWorkerDb({
      pendingOps: [{ id: 'op-1', amountMinorUnits: '5000', currency: 'AUD', paymentReferenceId: 'pi_1', processorScopeKey: 'stripe|test' }],
    })
    const claims = await claimPendingRefundOperations(db, 1)
    expect(claims).toHaveLength(1)
    expect(claims[0].operationId).toBe('op-1')
    expect(claims[0].attemptId).toBeTruthy()
    expect(claims[0].processorIdempotencyKey).toMatch(/^refund-op-1-a1$/)
    // Attempt row was created inside the claim transaction.
    expect(created.operationAttempt).toHaveLength(1)
    expect(created.operationAttempt[0].attemptStatus).toBe('PREPARED')
    // Operation status was NOT changed — DISPATCHING is not a valid DB status.
    expect(created.operationUpdates ?? []).toHaveLength(0)
  })

  it('claim reuses an existing PREPARED attempt on crash recovery without creating a new one', async () => {
    const existing = { id: 'att-prior', attemptNumber: 1, processorIdempotencyKey: 'refund-op-1-a1' }
    const { db, created } = makeWorkerDb({
      pendingOps: [{ id: 'op-1', amountMinorUnits: '5000', currency: 'AUD', paymentReferenceId: 'pi_1', processorScopeKey: 'stripe|test' }],
      existingPreparedAttempt: existing,
    })
    const claims = await claimPendingRefundOperations(db, 1)
    expect(claims).toHaveLength(1)
    expect(claims[0].attemptId).toBe('att-prior')
    expect(claims[0].processorIdempotencyKey).toBe('refund-op-1-a1')
    // No new attempt created — existing one reused.
    expect(created.operationAttempt ?? []).toHaveLength(0)
  })

  it('concurrent second claim on an empty pool returns no claims (SKIP LOCKED semantics)', async () => {
    // Simulate the case where the pending-op query returns nothing (the row
    // is locked by a concurrent worker's transaction).
    const { db } = makeWorkerDb({ pendingOps: [] })
    const claims = await claimPendingRefundOperations(db, 5)
    expect(claims).toHaveLength(0)
  })

  it('executeRefundOperation uses the pre-committed attempt from the claim, not createNextAttempt', async () => {
    // The claim carries attemptId, attemptNumber and processorIdempotencyKey.
    // executeRefundOperation must use them directly — it must not call
    // createNextAttempt (which would create a second attempt with a different key).
    // We verify this by checking that operationAttempt.create is NOT called.
    const { db, created } = makeWorkerDb({
      pendingOps: [{ id: 'op-1', amountMinorUnits: '5000', currency: 'AUD', paymentReferenceId: 'pi_1', processorScopeKey: 'stripe|test' }],
      stripeResult: 'succeeded',
    })
    // Inject terminal stub so the test doesn't reach Stripe.
    db.operationAttempt.updateMany = async (args: any) => {
      ;(created.attemptUpdates ??= []).push(args)
      return { count: 1 }
    }
    db.operationAttempt.update = async (args: any) => {
      ;(created.attemptUpdates ??= []).push(args)
      return {}
    }
    // Provide a fake terminal path: immediately throw so we exit after markAttemptDispatching.
    db.financialOperation.update = async (args: any) => {
      ;(created.operationUpdates ??= []).push(args)
      return {}
    }

    const claim = {
      operationId: 'op-1',
      anchorPaymentReferenceId: 'pi_1',
      processorScopeKey: 'stripe|test',
      principalMinorUnits: 5000n,
      currency: 'AUD',
      attemptId: 'att-pre-committed',
      attemptNumber: 1,
      processorIdempotencyKey: 'refund-op-1-a1',
    }

    // markAttemptDispatching expects PREPARED → DISPATCHING on the specific attemptId.
    // After that the Stripe call will throw (no stripe mock), producing UNKNOWN.
    // The important check: operationAttempt.create was not called.
    try {
      await executeRefundOperation(db, claim)
    } catch {
      // Expected: no Stripe mock wired.
    }
    expect(created.operationAttempt ?? []).toHaveLength(0)
  })
})