/**
 * CRIT-2 worker claim + OUTCOME_RECEIVED evidence recovery tests.
 *
 * Exercises the actual application functions:
 *   - claimPendingRefundOperations / executeRefundOperation / resumeTerminalFromEvidence
 *   - recordAttemptOutcome evidence persistence shape
 *
 * The terminal routine (applyRefundTerminalOutcome) runs against a fixture DB
 * implementing the queries it issues, so status mapping, amount/currency
 * validation and idempotent-recovery behaviour are tested end-to-end at the
 * application-function level. SQL-level persistence and concurrency behaviour
 * is covered by pg.migration.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  claimPendingRefundOperations,
  executeRefundOperation,
  resumeTerminalFromEvidence,
  type WorkerClaim,
  type ProcessorOutcomeEvidence,
} from '../refund-worker'
import { recordAttemptOutcome } from '../attempts'

// Stripe adapter mock: lets the dispatch path be exercised without any live
// processor call. Refund responses are programmed per test.
const stripeMock = vi.hoisted(() => ({ refunds: { create: vi.fn() } }))
vi.mock('@/lib/services/stripe', () => ({ stripe: stripeMock }))

const OP = {
  id: 'op-1',
  amountMinorUnits: '5000',
  currency: 'AUD',
  paymentReferenceId: 'pi_1',
  processorScopeKey: 'stripe|test',
}

// ── Claim-path fixture ────────────────────────────────────────────────────────

function makeWorkerDb(opts: {
  pendingOps?: Array<typeof OP>
  dispatchingAttempt?: any
  outcomeReceivedRow?: any
  unknownAttempt?: boolean
  expiredPreparedAttempt?: any
  activeLeasedAttempt?: boolean
  reclaimRowCount?: number
} = {}) {
  const {
    pendingOps = [],
    dispatchingAttempt = null,
    outcomeReceivedRow = null,
    unknownAttempt = false,
    expiredPreparedAttempt = null,
    activeLeasedAttempt = false,
    reclaimRowCount = 1,
  } = opts
  const created: Record<string, any[]> = {}
  const rawAttemptUpdates: any[][] = []
  const rawOpUpdates: any[][] = []

  const db: any = {
    async $transaction(fn: any) { return fn(db) },
    async $queryRawUnsafe(sql: string, ...params: any[]) {
      if (sql.includes('FOR UPDATE OF fo SKIP LOCKED')) {
        return pendingOps.map(op => ({ ...op }))
      }
      if (sql.includes("'DISPATCHING'") && sql.includes('SELECT')) {
        return dispatchingAttempt ? [dispatchingAttempt] : []
      }
      if (sql.includes("'UNKNOWN'") && sql.includes('OperationAttempt') && sql.includes('UPDATE')) {
        rawAttemptUpdates.push(params); return { rowCount: 1 }
      }
      if (sql.includes("'UNKNOWN'") && sql.includes('FinancialOperation') && sql.includes('UPDATE')) {
        rawOpUpdates.push(params); return { rowCount: 1 }
      }
      if (sql.includes("'OUTCOME_RECEIVED'")) {
        return outcomeReceivedRow ? [outcomeReceivedRow] : []
      }
      if (sql.includes("'UNKNOWN'") && sql.includes('SELECT')) {
        return unknownAttempt ? [{ id: 'att-unknown' }] : []
      }
      if (sql.includes('"claimedUntil" IS NULL OR "claimedUntil" < now()') && sql.includes('SELECT')) {
        return expiredPreparedAttempt ? [expiredPreparedAttempt] : []
      }
      if (sql.includes('RETURNING "id"') && sql.includes('"claimedUntil" IS NULL OR "claimedUntil" < now()')) {
        return reclaimRowCount > 0 ? [{ id: params[2] }] : []
      }
      if (sql.includes('"claimedUntil" >= now()') && !sql.includes('DISPATCHING')) {
        return activeLeasedAttempt ? [{ id: 'att-active-lease' }] : []
      }
      if (sql.includes('RETURNING "id"') && sql.includes("'DISPATCHING'")) {
        return [{ id: params[0] }]
      }
      if (sql.includes('MAX("attemptNumber")')) return [{ n: 1 }]
      return []
    },
    operationAttempt: {
      async create({ data }: any) {
        const row = { id: `att-${Date.now()}`, ...data }
        ;(created.operationAttempt ??= []).push(row)
        return row
      },
      async updateMany() { return { count: 1 } },
      async update() { return {} },
    },
    financialOperation: {
      async findUnique() { return { operationStatus: 'PENDING' } },
      async update() { return {} },
    },
  }
  return { db, created, rawAttemptUpdates, rawOpUpdates }
}

// ── Terminal-recovery fixture ────────────────────────────────────────────────
// Implements the queries applyRefundTerminalOutcome issues so resumeTerminalFromEvidence
// can be exercised at application-function level.

function makeTerminalDb(opts: {
  operationStatus?: string
  opAmountMinorUnits?: string
  opCurrency?: string
  anchorId?: string | null
} = {}) {
  const {
    operationStatus = 'PENDING',
    opAmountMinorUnits = '5000',
    opCurrency = 'AUD',
    anchorId = null,
  } = opts
  const opRow = {
    id: 'op-1',
    operationStatus,
    amountMinorUnits: opAmountMinorUnits,
    currency: opCurrency,
    anchorId,
    kind: 'refund',
    eventSchemaVersion: '1',
    operationGroupId: null,
    sourceDomain: 'driving_marketplace',
    tenantBusinessId: 'biz-1',
    originatingOperationType: 'booking_cancellation',
    originatingOperationId: 'bk-1',
    policyVersion: 'p1',
    actorType: 'ADMIN',
    actorId: 'a1',
    reconciliationStatus: 'OPEN',
    mandatoryConsumers: [],
  }
  const opUpdates: any[] = []
  const outbox: any[] = []
  const processorRefs: any[] = []
  const exposures: any[] = []
  const attemptUpdates: any[] = []

  const db: any = {
    async $transaction(fn: any) { return fn(db) },
    async $queryRawUnsafe(sql: string, ...params: any[]) {
      if (sql.includes('FROM "FinancialOperation"') && sql.includes('FOR UPDATE')) {
        return [opRow]
      }
      if (sql.includes('RETURNING "id"') && sql.includes("'DISPATCHING'")) {
        return [{ id: params[0] }]
      }
      return []
    },
    financialOperation: {
      async findUnique() { return { ...opRow, amountMinorUnits: opRow.amountMinorUnits } },
      async update({ where, data }: any) {
        opUpdates.push({ where, data })
        Object.assign(opRow, data)
        return opRow
      },
    },
    financialRefundAllocation: { async updateMany() { return { count: 1 } } },
    paymentRefundReservation: { async updateMany() { return { count: 1 } } },
    processorReference: {
      async findUnique() { return null },
      async create({ data }: any) { processorRefs.push(data); return { id: 'pr-1', ...data } },
      async update() { return {} },
    },
    externalProcessorOutcome: {
      async upsert({ create }: any) { processorRefs.push(create); return { id: 'obs-1', ...create } },
    },
    anchorUnresolvedExposure: {
      async create({ data }: any) { exposures.push(data); return { id: 'exp-1', ...data } },
    },
    operationAttempt: {
      async update({ where, data }: any) { attemptUpdates.push({ where, data }); return {} },
      async updateMany({ where, data }: any) { attemptUpdates.push({ where, data }); return { count: 1 } },
    },
    financialOutboxEvent: {
      async create({ data }: any) { outbox.push(data); return { id: 'evt-1', ...data } },
    },
  }
  return { db, opUpdates, outbox, processorRefs, exposures, attemptUpdates, opRow }
}

function recoveryClaim(ev?: ProcessorOutcomeEvidence): WorkerClaim {
  return {
    operationId: 'op-1',
    anchorPaymentReferenceId: 'pi_1',
    processorScopeKey: 'stripe|test',
    principalMinorUnits: 5000n,
    currency: 'AUD',
    attemptId: 'att-or',
    attemptNumber: 1,
    processorIdempotencyKey: 'refund-op-1-a1',
    workerId: 'worker-B',
    recoveryKind: 'outcome_received',
    processorEvidence: ev,
  }
}

const FULL_EVIDENCE: ProcessorOutcomeEvidence = {
  processorOutcomeRef: 're_123',
  processorOutcomeStatus: 'succeeded',
  processorOutcomeAmountMinorUnits: 5000n,
  processorOutcomeCurrency: 'AUD',
  processorOutcomeFailureReason: null,
}

describe('worker claim — attempt-state routing', () => {
  it('creates a PREPARED attempt with lease fields; operation status untouched', async () => {
    const { db, created, rawOpUpdates } = makeWorkerDb({ pendingOps: [{ ...OP }] })
    const claims = await claimPendingRefundOperations(db, 1)
    expect(claims).toHaveLength(1)
    expect(claims[0].processorIdempotencyKey).toMatch(/^refund-op-1-a1$/)
    expect(claims[0].recoveryKind).toBeUndefined()
    expect(created.operationAttempt).toHaveLength(1)
    expect(created.operationAttempt[0].claimedByWorkerId).toBe(claims[0].workerId)
    expect(created.operationAttempt[0].claimedUntil.getTime()).toBeGreaterThan(Date.now())
    expect(rawOpUpdates).toHaveLength(0)
  })

  it('DISPATCHING: atomic UNKNOWN transition inside claim tx; no claim returned', async () => {
    const { db, rawAttemptUpdates, rawOpUpdates, created } = makeWorkerDb({
      pendingOps: [{ ...OP }],
      dispatchingAttempt: { id: 'att-disp', attemptNumber: 1, processorIdempotencyKey: 'refund-op-1-a1' },
    })
    const claims = await claimPendingRefundOperations(db, 1)
    expect(claims).toHaveLength(0)
    expect(rawAttemptUpdates).toHaveLength(1)
    expect(rawOpUpdates).toHaveLength(1)
    expect(created.operationAttempt ?? []).toHaveLength(0)
  })

  it('DISPATCHING atomicity: failure of the operation update rolls the claim back', async () => {
    const failing: any = {
      async $transaction(fn: any) { return fn(failing) },
      async $queryRawUnsafe(sql: string) {
        if (sql.includes('FOR UPDATE OF fo SKIP LOCKED')) return [{ ...OP }]
        if (sql.includes("'DISPATCHING'") && sql.includes('SELECT')) return [{ id: 'att-disp' }]
        if (sql.includes("'UNKNOWN'") && sql.includes('OperationAttempt') && sql.includes('UPDATE')) return { rowCount: 1 }
        if (sql.includes("'UNKNOWN'") && sql.includes('FinancialOperation') && sql.includes('UPDATE')) throw new Error('injected operation update failure')
        return []
      },
      operationAttempt: { async create({ data }: any) { return { id: 'x', ...data } } },
    }
    await expect(claimPendingRefundOperations(failing, 1)).rejects.toThrow('injected operation update failure')
  })

  it('OUTCOME_RECEIVED with full evidence: claim carries processorEvidence', async () => {
    const { db, created } = makeWorkerDb({
      pendingOps: [{ ...OP }],
      outcomeReceivedRow: {
        id: 'att-or', attemptNumber: 1, processorIdempotencyKey: 'refund-op-1-a1',
        processorOutcomeRef: 're_123', processorOutcomeStatus: 'succeeded',
        processorOutcomeAmountMinorUnits: '5000', processorOutcomeCurrency: 'AUD',
        processorOutcomeFailureReason: null,
      },
    })
    const claims = await claimPendingRefundOperations(db, 1)
    expect(claims).toHaveLength(1)
    expect(claims[0].recoveryKind).toBe('outcome_received')
    expect(claims[0].processorEvidence?.processorOutcomeRef).toBe('re_123')
    expect(claims[0].processorEvidence?.processorOutcomeAmountMinorUnits).toBe(5000n)
    expect(claims[0].processorEvidence?.processorOutcomeCurrency).toBe('AUD')
    expect(created.operationAttempt ?? []).toHaveLength(0)
  })

  it('OUTCOME_RECEIVED with missing evidence fields: claim carries undefined evidence (routes to MANUAL later)', async () => {
    const fixture = makeWorkerDb({
      pendingOps: [{ ...OP }],
      outcomeReceivedRow: {
        id: 'att-or', attemptNumber: 1, processorIdempotencyKey: 'refund-op-1-a1',
        processorOutcomeRef: 're_123',
        processorOutcomeStatus: null,
        processorOutcomeAmountMinorUnits: null,
        processorOutcomeCurrency: null,
        processorOutcomeFailureReason: null,
      },
    })
    const c = await claimPendingRefundOperations(fixture.db, 1)
    expect(c).toHaveLength(1)
    expect(c[0].recoveryKind).toBe('outcome_received')
    expect(c[0].processorEvidence).toBeUndefined()
  })

  it('UNKNOWN attempt: operation skipped, no fresh attempt', async () => {
    const { db, created } = makeWorkerDb({ pendingOps: [{ ...OP }], unknownAttempt: true })
    expect(await claimPendingRefundOperations(db, 1)).toHaveLength(0)
    expect(created.operationAttempt ?? []).toHaveLength(0)
  })

  it('expired-lease PREPARED: re-claimed under the same idempotency key', async () => {
    const { db, created } = makeWorkerDb({
      pendingOps: [{ ...OP }],
      expiredPreparedAttempt: { id: 'att-exp', attemptNumber: 1, processorIdempotencyKey: 'refund-op-1-a1' },
    })
    const claims = await claimPendingRefundOperations(db, 1)
    expect(claims).toHaveLength(1)
    expect(claims[0].processorIdempotencyKey).toBe('refund-op-1-a1')
    expect(created.operationAttempt ?? []).toHaveLength(0)
  })

  it('expired-lease re-claim race lost (0 RETURNING rows): operation skipped', async () => {
    const { db } = makeWorkerDb({
      pendingOps: [{ ...OP }],
      expiredPreparedAttempt: { id: 'att-exp', attemptNumber: 1, processorIdempotencyKey: 'refund-op-1-a1' },
      reclaimRowCount: 0,
    })
    expect(await claimPendingRefundOperations(db, 1)).toHaveLength(0)
  })

  it('active-lease PREPARED: skipped (another worker owns it)', async () => {
    const { db } = makeWorkerDb({ pendingOps: [{ ...OP }], activeLeasedAttempt: true })
    expect(await claimPendingRefundOperations(db, 5)).toHaveLength(0)
  })

  it('empty pool: no claims', async () => {
    const { db } = makeWorkerDb({})
    expect(await claimPendingRefundOperations(db, 5)).toHaveLength(0)
  })
})

describe('OUTCOME_RECEIVED recovery — evidence-driven terminal reconstruction', () => {
  it('succeeded evidence maps to SUCCEEDED using observed amount and currency', async () => {
    const t = makeTerminalDb()
    const r = await resumeTerminalFromEvidence(t.db, recoveryClaim({ ...FULL_EVIDENCE }))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_SUCCEEDED')
    expect(t.opUpdates[0].data.operationStatus).toBe('SUCCEEDED')
  })

  it('pending evidence maps to provider_pending → operation UNKNOWN', async () => {
    const t = makeTerminalDb()
    const r = await resumeTerminalFromEvidence(t.db, recoveryClaim({
      ...FULL_EVIDENCE, processorOutcomeStatus: 'pending',
    }))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_UNKNOWN')
    expect(t.opUpdates[0].data.operationStatus).toBe('UNKNOWN')
  })

  it('failed evidence maps to FAILED with the persisted failure reason', async () => {
    const t = makeTerminalDb()
    const r = await resumeTerminalFromEvidence(t.db, recoveryClaim({
      ...FULL_EVIDENCE, processorOutcomeStatus: 'failed', processorOutcomeFailureReason: 'expired_card',
    }))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_FAILED')
    expect(t.opUpdates[0].data.failureReason).toContain('expired_card')
  })

  it('canceled evidence maps to MANUAL (canceled hold)', async () => {
    const t = makeTerminalDb()
    const r = await resumeTerminalFromEvidence(t.db, recoveryClaim({
      ...FULL_EVIDENCE, processorOutcomeStatus: 'canceled',
    }))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_MANUAL')
    expect(t.opUpdates[0].data.operationStatus).toBe('MANUAL')
  })

  it('amount mismatch routes to MANUAL/INTEGRITY — success is never inferred', async () => {
    const t = makeTerminalDb()
    const r = await resumeTerminalFromEvidence(t.db, recoveryClaim({
      ...FULL_EVIDENCE, processorOutcomeAmountMinorUnits: 4000n,
    }))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_INTEGRITY')
    expect(t.opUpdates[0].data.operationStatus).toBe('MANUAL')
    expect(t.opUpdates[0].data.failureReason).toBe('FIN_OUTCOME_AMOUNT_MISMATCH')
  })

  it('currency mismatch routes to MANUAL/INTEGRITY', async () => {
    const t = makeTerminalDb()
    const r = await resumeTerminalFromEvidence(t.db, recoveryClaim({
      ...FULL_EVIDENCE, processorOutcomeCurrency: 'USD',
    }))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_INTEGRITY')
    expect(t.opUpdates[0].data.failureReason).toBe('FIN_OUTCOME_AMOUNT_MISMATCH')
  })

  it('missing evidence routes to MANUAL with MISSING_EVIDENCE reason — never success', async () => {
    const t = makeTerminalDb()
    const r = await resumeTerminalFromEvidence(t.db, recoveryClaim(undefined))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_MANUAL')
    expect(t.opUpdates[0].data.operationStatus).toBe('MANUAL')
    expect(t.opUpdates[0].data.failureReason).toBe('OUTCOME_RECEIVED_RECOVERY_MISSING_EVIDENCE')
  })

  it('repeated recovery after the operation is already terminal returns ALREADY_TERMINAL without new writes', async () => {
    const t = makeTerminalDb({ operationStatus: 'SUCCEEDED' })
    const r = await resumeTerminalFromEvidence(t.db, recoveryClaim({ ...FULL_EVIDENCE }))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_ALREADY_TERMINAL')
    expect(t.opUpdates).toHaveLength(0)
    expect(t.outbox).toHaveLength(0)
  })

  it('executeRefundOperation dispatches OUTCOME_RECEIVED recovery to the evidence path', async () => {
    const t = makeTerminalDb()
    const r = await executeRefundOperation(t.db, recoveryClaim({ ...FULL_EVIDENCE }))
    expect(r.status).toBe('OUTCOME_RECEIVED_RECOVERY_SUCCEEDED')
  })
})

describe('recordAttemptOutcome — immutable evidence persistence', () => {
  it('persists ref, status, observed amount, currency and failure reason', async () => {
    const updates: any[] = []
    const db = {
      operationAttempt: {
        async update({ where, data }: any) { updates.push({ where, data }); return {} },
      },
    }
    await recordAttemptOutcome(db, 'att-1', {
      status: 'OUTCOME_RECEIVED',
      processorOutcomeRef: 're_9',
      processorOutcomeStatus: 'succeeded',
      processorOutcomeAmountMinorUnits: 5000n,
      processorOutcomeCurrency: 'AUD',
      processorOutcomeFailureReason: null,
    })
    expect(updates).toHaveLength(1)
    expect(updates[0].where.id).toBe('att-1')
    expect(updates[0].data.attemptStatus).toBe('OUTCOME_RECEIVED')
    expect(updates[0].data.processorOutcomeRef).toBe('re_9')
    expect(updates[0].data.processorOutcomeStatus).toBe('succeeded')
    expect(updates[0].data.processorOutcomeAmountMinorUnits).toBe(5000n)
    expect(updates[0].data.processorOutcomeCurrency).toBe('AUD')
    expect(updates[0].data.processorOutcomeFailureReason).toBeNull()
    expect(updates[0].data.finishedAt).toBeInstanceOf(Date)
  })

  it('persists failure evidence for failed refunds', async () => {
    const updates: any[] = []
    const db = {
      operationAttempt: {
        async update({ data }: any) { updates.push(data); return {} },
      },
    }
    await recordAttemptOutcome(db, 'att-2', {
      status: 'OUTCOME_RECEIVED',
      processorOutcomeRef: 're_10',
      processorOutcomeStatus: 'failed',
      processorOutcomeAmountMinorUnits: 5000n,
      processorOutcomeCurrency: 'AUD',
      processorOutcomeFailureReason: 'insufficient_funds',
    })
    expect(updates[0].processorOutcomeStatus).toBe('failed')
    expect(updates[0].processorOutcomeFailureReason).toBe('insufficient_funds')
  })
})

describe('dispatch path â€” observed-evidence recording and incomplete-response rejection', () => {
  function dispatchClaim(): WorkerClaim {
    return {
      operationId: 'op-1',
      anchorPaymentReferenceId: 'pi_1',
      processorScopeKey: 'stripe|test',
      principalMinorUnits: 5000n,
      currency: 'AUD',
      attemptId: 'att-disp',
      attemptNumber: 1,
      processorIdempotencyKey: 'refund-op-1-a1',
      workerId: 'worker-X',
    }
  }

  it('complete processor response records observed amount and currency as evidence', async () => {
    stripeMock.refunds.create.mockResolvedValueOnce({
      id: 're_ok', status: 'succeeded', amount: 5000, currency: 'AUD',
    })
    const t = makeTerminalDb()
    const r = await executeRefundOperation(t.db, dispatchClaim())
    expect(r.status).toBe('SUCCEEDED')
    const outcome = t.attemptUpdates.find(u => u.data.attemptStatus === 'OUTCOME_RECEIVED')
    expect(outcome).toBeTruthy()
    expect(outcome!.data.processorOutcomeRef).toBe('re_ok')
    expect(outcome!.data.processorOutcomeStatus).toBe('succeeded')
    expect(outcome!.data.processorOutcomeAmountMinorUnits).toBe(5000n)
    expect(outcome!.data.processorOutcomeCurrency).toBe('AUD')
    expect(t.opUpdates[0].data.operationStatus).toBe('SUCCEEDED')
  })

  it('processor response missing amount is rejected: UNKNOWN, no fabricated evidence', async () => {
    stripeMock.refunds.create.mockResolvedValueOnce({
      id: 're_noamt', status: 'succeeded', currency: 'AUD',
    })
    const t = makeTerminalDb()
    const r = await executeRefundOperation(t.db, dispatchClaim())
    expect(r.status).toBe('UNKNOWN')
    // No OUTCOME_RECEIVED evidence row was recorded for the incomplete response.
    expect(t.attemptUpdates.find(u => u.data.attemptStatus === 'OUTCOME_RECEIVED')).toBeUndefined()
    const unknown = t.attemptUpdates.find(u => u.data.attemptStatus === 'UNKNOWN')
    expect(unknown!.data.errorClass).toBe('PROCESSOR_RESPONSE_INCOMPLETE')
    expect(t.opUpdates[0].data.operationStatus).toBe('UNKNOWN')
  })

  it('processor response missing currency is rejected: UNKNOWN, no fabricated evidence', async () => {
    stripeMock.refunds.create.mockResolvedValueOnce({
      id: 're_nocur', status: 'succeeded', amount: 5000,
    })
    const t = makeTerminalDb()
    const r = await executeRefundOperation(t.db, dispatchClaim())
    expect(r.status).toBe('UNKNOWN')
    expect(t.attemptUpdates.find(u => u.data.attemptStatus === 'OUTCOME_RECEIVED')).toBeUndefined()
    expect(t.opUpdates[0].data.operationStatus).toBe('UNKNOWN')
  })

  it('observed amount different from the request flows to MANUAL/INTEGRITY â€” requested values never substitute', async () => {
    stripeMock.refunds.create.mockResolvedValueOnce({
      id: 're_diff', status: 'succeeded', amount: 7000, currency: 'AUD',
    })
    const t = makeTerminalDb()
    const r = await executeRefundOperation(t.db, dispatchClaim())
    expect(r.status).toBe('INTEGRITY')
    // Evidence recorded is the observed amount, not the requested 5000.
    const outcome = t.attemptUpdates.find(u => u.data.attemptStatus === 'OUTCOME_RECEIVED')!
    expect(outcome.data.processorOutcomeAmountMinorUnits).toBe(7000n)
    expect(t.opUpdates[0].data.operationStatus).toBe('MANUAL')
    expect(t.opUpdates[0].data.failureReason).toBe('FIN_OUTCOME_AMOUNT_MISMATCH')
  })
})

describe('dispatch path â€” remaining incomplete-response cases', () => {
  function dispatchClaim(): WorkerClaim {
    return {
      operationId: 'op-1',
      anchorPaymentReferenceId: 'pi_1',
      processorScopeKey: 'stripe|test',
      principalMinorUnits: 5000n,
      currency: 'AUD',
      attemptId: 'att-disp2',
      attemptNumber: 1,
      processorIdempotencyKey: 'refund-op-1-a1',
      workerId: 'worker-Y',
    }
  }

  it('processor response missing refund id is rejected: UNKNOWN, no fabricated evidence', async () => {
    stripeMock.refunds.create.mockResolvedValueOnce({
      status: 'succeeded', amount: 5000, currency: 'AUD',
    })
    const t = makeTerminalDb()
    const r = await executeRefundOperation(t.db, dispatchClaim())
    expect(r.status).toBe('UNKNOWN')
    expect(t.attemptUpdates.find(u => u.data.attemptStatus === 'OUTCOME_RECEIVED')).toBeUndefined()
    const unknown = t.attemptUpdates.find(u => u.data.attemptStatus === 'UNKNOWN')
    expect(unknown!.data.errorClass).toBe('PROCESSOR_RESPONSE_INCOMPLETE')
    expect(t.opUpdates[0].data.operationStatus).toBe('UNKNOWN')
  })

  it('processor response missing status is rejected: UNKNOWN, no fabricated evidence', async () => {
    stripeMock.refunds.create.mockResolvedValueOnce({
      id: 're_nostatus', amount: 5000, currency: 'AUD',
    })
    const t = makeTerminalDb()
    const r = await executeRefundOperation(t.db, dispatchClaim())
    expect(r.status).toBe('UNKNOWN')
    expect(t.attemptUpdates.find(u => u.data.attemptStatus === 'OUTCOME_RECEIVED')).toBeUndefined()
    expect(t.opUpdates[0].data.operationStatus).toBe('UNKNOWN')
  })
})

describe('dispatch path â€” Stripe initialization failure handling', () => {
  function dispatchClaim(): WorkerClaim {
    return {
      operationId: 'op-1',
      anchorPaymentReferenceId: 'pi_1',
      processorScopeKey: 'stripe|test',
      principalMinorUnits: 5000n,
      currency: 'AUD',
      attemptId: 'att-init',
      attemptNumber: 1,
      processorIdempotencyKey: 'refund-op-1-a1',
      workerId: 'worker-Z',
    }
  }

  it('module init failure returns STRIPE_INIT_FAILED with no attempt or operation writes', async () => {
    vi.doMock('@/lib/services/stripe', () => { throw new Error('module init failed') })
    try {
      const t = makeTerminalDb()
      const r = await executeRefundOperation(t.db, dispatchClaim())
      expect(r.status).toBe('STRIPE_INIT_FAILED')
      // Pre-dispatch posture preserved: nothing mutated, attempt stays PREPARED.
      expect(t.attemptUpdates).toHaveLength(0)
      expect(t.opUpdates).toHaveLength(0)
    } finally {
      vi.doMock('@/lib/services/stripe', () => ({ stripe: stripeMock }))
    }
  })

  it('malformed adapter (stripe missing) returns STRIPE_MODULE_UNAVAILABLE with no writes', async () => {
    vi.doMock('@/lib/services/stripe', () => ({ stripe: undefined }))
    try {
      const t = makeTerminalDb()
      const r = await executeRefundOperation(t.db, dispatchClaim())
      expect(r.status).toBe('STRIPE_MODULE_UNAVAILABLE')
      expect(t.attemptUpdates).toHaveLength(0)
      expect(t.opUpdates).toHaveLength(0)
    } finally {
      vi.doMock('@/lib/services/stripe', () => ({ stripe: stripeMock }))
    }
  })
})
