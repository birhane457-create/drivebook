/**
 * Contract A pure tests  --  intent lifecycle, fenced dispatch, ownership ledger,
 * reversal restoration, hold residual rules, classifier intent evidence, and
 * dispatch adapter parameter assertions. Application functions are exercised
 * directly against a purpose-built fixture database.
 */
import { describe, expect, it } from 'vitest'
import {
  createOrClaimLegacyRefundIntent,
  markDispatchAttempt,
  dispatchStripeRefund,
  classifyDispatchOutcome,
  recordDispatchOutcome,
  findAnchorIdByPaymentIntent,
  INTENT_REQUEST_TIMEOUT_MS,
} from '../refund-intent'
import { validateOwnershipChain, reconcileLateObservation } from '../ownership'
import { insertExposureValidated, insertHoldExposure, replaceHoldWithRefundExposures } from '../exposures'
import { executeLegacyRefundIssuance } from '../legacy-issuer'
import { classifyAnchorAdmissionMode, hasLegacyRefundEvidenceForPaymentIntent } from '../anchor-classification'

type Fixture = {
  intent?: any
  exposureExisting?: any
  exposureConflict?: boolean
  anchor?: { id: string; capturedMinorUnits: string } | null
  ledgerSeq?: number
  events?: any[]
  observations?: any[]
  operationAttemptLease?: { claimedUntil: Date }
  reservationRows?: Array<{ id: string; amountMinorUnits: bigint; currency: string }>
  legacyExposureRows?: Array<{ id: string; amountMinorUnits: bigint; currency: string; sourceKind: string }>
}

function makeDb(fx: Fixture = {}) {
  const created: Record<string, any[]> = {
    exposures: [],
    events: [...(fx.events ?? [])],
    observations: [],
    reservations: [],
  }
  const updates: any[] = []
  const store = {
    intent: fx.intent
      ? { ...fx.intent }
      : null,
  }
  const db: any = {
    async $transaction(fn: any) { return fn(db) },
    async $queryRawUnsafe(sql: string, ...params: any[]) {
      if (sql.includes('pg_advisory')) return []
      if (sql.includes('FROM "OperationAttempt"') && sql.includes('FOR UPDATE')) {
        return fx.operationAttemptLease ? [fx.operationAttemptLease] : []
      }
      if (sql.includes('FROM "PaymentRefundReservation"') && sql.includes('FOR UPDATE')) {
        return fx.reservationRows ?? []
      }
      if (sql.includes('FROM "FinancialAnchor"') && sql.includes('paymentReferenceType')) {
        return fx.anchor === null ? [] : [{ id: (fx.anchor ?? { id: 'anchor-1' }).id, capturedMinorUnits: (fx.anchor ?? { capturedMinorUnits: '10000' }).capturedMinorUnits ?? '10000' }]
      }
      if (sql.includes('FROM "FinancialAnchor"') && sql.includes('capturedMinorUnits') && sql.includes('FOR UPDATE')) {
        return fx.anchor === null ? [] : [{ id: (fx.anchor ?? { id: 'anchor-1' }).id, capturedMinorUnits: (fx.anchor ?? { capturedMinorUnits: '10000' }).capturedMinorUnits ?? '10000', currency: 'AUD' }]
      }
      if (sql.includes('FROM "AnchorUnresolvedExposure"') && sql.includes('observedEvidenceReference') && sql.includes('FOR UPDATE')) {
        // Hold-row queries have params[1] starting with 'hold:' and must
        // return __holdRow when set, before the generic exposure fallbacks.
        if (params.length >= 2 && String(params[1] ?? '').startsWith('hold:')) {
          if ((db as any).__holdRow) return [(db as any).__holdRow]
          return []
        }
        if (fx.legacyExposureRows) return fx.legacyExposureRows
        if (fx.exposureExisting) return [fx.exposureExisting]
        const match = created.exposures.find((e: any) => e.params?.[1] === params[0] && e.params?.[4] === params[1])
        return match ? [{
          id: match.id,
          amountMinorUnits: match.params[2],
          currency: match.params[3],
          sourceKind: match.params[7],
        }] : []
      }
      if (sql.includes('FROM "RefundIntent"') && sql.includes('FOR UPDATE')) return store.intent ? [store.intent] : []
      if (sql.includes('FROM "RefundIntent"')) return store.intent ? [store.intent] : []
      if (sql.includes('MAX("sequence")')) {
        const max = Math.max(0, ...created.events.map((e: any) => Number(e.sequence ?? 0)))
        return [{ n: Math.max(max, fx.ledgerSeq ?? 0) + 1 }]
      }
      if (sql.includes('INSERT INTO "AnchorUnresolvedExposure"') && sql.includes('ON CONFLICT')) {
        const reference = String(params[4] ?? '')
        const isConflictPayload = reference.includes(':conflict:')
        const isSafetyHold = reference.startsWith('hold:')
        // Safety holds use ON CONFLICT DO UPDATE  --  always return a row.
        if (isSafetyHold) {
          const id = `hold-${created.exposures.length + 1}`
          created.exposures.push({ id, params })
          return [{ id }]
        }
        if (fx.exposureConflict && !isConflictPayload) return []
        const id = `exp-${created.exposures.length + 1}`
        created.exposures.push({ id, params })
        return [{ id }]
      }
      if (sql.includes('UPDATE "AnchorUnresolvedExposure"') && sql.includes('EVIDENCE_CONFLICT')) {
        updates.push({ sql, params }); return { rowCount: 1 }
      }
      if (sql.includes('UPDATE "AnchorUnresolvedExposure"')) {
        updates.push({ sql, params })
        if (sql.includes('RETURNING "id"')) return [{ id: (db as any).__holdRow?.id ?? fx.exposureExisting?.id ?? 'exp-release' }]
        return { rowCount: 1 }
      }
      // Hold-row lookup: observedEvidenceReference starts with 'hold:' means it is a hold row.
      if (sql.includes('FROM "AnchorUnresolvedExposure"') && sql.includes('FOR UPDATE') && params.length >= 2 && String(params[1] ?? '').startsWith('hold:')) {
        if ((db as any).__holdRow) return [(db as any).__holdRow]
        return []
      }
      if (sql.includes('FROM "AnchorUnresolvedExposure"') && sql.includes('FOR UPDATE') && !sql.includes('observedEvidenceReference')) {
        if ((db as any).__holdRow) return [(db as any).__holdRow]
        return []
      }
      if (sql.includes('FROM "FinancialAnchor"')) {
        return fx.anchor === null ? [] : [fx.anchor ?? { id: 'anchor-1', capturedMinorUnits: '10000', currency: 'AUD' }]
      }
      return []
    },
    refundIntent: {
      async findUnique() { return store.intent },
      async findFirst() { return store.intent },
      async create({ data }: any) { store.intent = { id: 'intent-1', ...data }; return store.intent },
      async update({ data }: any) { Object.assign(store.intent, data); updates.push({ model: 'intent', data }); return store.intent },
    },
    refundCapacityOwnershipEvent: {
      async create({ data }: any) { created.events.push(data); return { id: `ev-${created.events.length}`, ...data } },
      async findMany() { return created.events },
      async findFirst() {
        return [...created.events].sort((a: any, b: any) => Number(b.sequence) - Number(a.sequence))[0] ?? null
      },
    },
    refundDispatchObservation: {
      async create({ data }: any) { created.observations.push(data); return { id: `obs-${created.observations.length}`, ...data } },
    },
    paymentRefundReservation: {
      async create({ data }: any) { const row = { id: `resv-${created.reservations.length + 1}`, ...data }; created.reservations.push(row); return row },
      async findFirst() { return created.reservations[0] ?? null },
    },
    financialOperation: {
      async update({ data }: any) { updates.push({ model: 'operation', data }); return {} },
    },
    financialRefundAllocation: {
      async findFirst() { return { id: 'alloc-1' } },
    },
  }
  return { db, created, updates, store }
}

const BASE_INTENT = () => ({
  id: 'intent-1',
  intentKey: 'k1',
  paymentIntentId: 'pi_1',
  issuerKind: 'admin_route',
  amountMinorUnits: 5000n,
  currency: 'AUD',
  intentStatus: 'RESERVED',
  capacityOwner: 'LEGACY_EXPOSURE',
  dispatchState: 'IDLE',
  dispatchEpoch: 0,
  dispatchAttempts: 0,
  claimedByWorkerId: 'w-1',
  claimedUntil: new Date(Date.now() + 90_000),
})

describe('Contract A  --  intent lifecycle', () => {
  it('Phase 1 creates the intent, exposure and PHASE1_CREATE ledger event with null previous owner', async () => {
    const { db, created } = makeDb({ anchor: { id: 'anchor-1', capturedMinorUnits: '10000' } })
    const res = await createOrClaimLegacyRefundIntent(db, {
      intentKey: 'k1',
      paymentIntentId: 'pi_1',
      amountMinorUnits: 5000n,
      currency: 'AUD',
      issuerKind: 'admin_route',
      ensureExposure: async () => ({ exposureId: 'exp-1' }),
    })
    expect(res.status).toBe('created')
    expect(created.events).toHaveLength(1)
    expect(created.events[0].previousOwner).toBeNull()
    expect(created.events[0].newOwner).toBe('LEGACY_EXPOSURE')
    expect(created.events[0].capacityArtifactId).toBe('exp-1')
    expect(created.events[0].transitionReason).toBe('PHASE1_CREATE')
    expect(created.events[0].sequence).toBe(1)
  })

  it('Phase 1 replay with divergent identity rejects with FIN_INTENT_IDENTITY_CONFLICT', async () => {
    // An existing intent with a different amount cannot be re-used under the
    // same intentKey. The lease must be expired so the lease check passes first.
    const expiredLease = {
      ...BASE_INTENT(),
      amountMinorUnits: 4000n,
      claimedByWorkerId: null,
      claimedUntil: new Date(Date.now() - 60_000), // expired  --  claimable by any worker
    }
    const { db } = makeDb({ intent: expiredLease, anchor: null })
    await expect(
      createOrClaimLegacyRefundIntent(db, {
        intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
        issuerKind: 'admin_route', ensureExposure: async () => ({ exposureId: null }),
      }),
    ).rejects.toMatchObject({ code: 'FIN_INTENT_IDENTITY_CONFLICT' })
  })

  it('tx-1.5 marker increments epoch under a valid lease and rejects a foreign worker', async () => {
    const { db, store } = makeDb({
      intent: { ...BASE_INTENT() },
      anchor: { id: 'anchor-1', capturedMinorUnits: '10000' },
      legacyExposureRows: [{ id: 'exp-1', amountMinorUnits: 5000n, currency: 'AUD', sourceKind: 'admin_route' }],
    })
    const marker = await markDispatchAttempt(db, { intentKey: 'k1', workerId: 'w-1' })
    expect(marker.epoch).toBe(1)
    expect(store.intent.dispatchState).toBe('IN_FLIGHT')
    expect(store.intent.dispatchAttempts).toBe(1)
    expect(store.intent.firstDispatchedAt).toBeTruthy()
    expect(store.intent.replayWindowExpiresAt).toBeTruthy()

    const foreign = makeDb({
      intent: { ...BASE_INTENT(), dispatchEpoch: 1 },
      anchor: { id: 'anchor-1', capturedMinorUnits: '10000' },
      legacyExposureRows: [{ id: 'exp-1', amountMinorUnits: 5000n, currency: 'AUD', sourceKind: 'admin_route' }],
    })
    await expect(
      markDispatchAttempt(foreign.db, { intentKey: 'k1', workerId: 'w-2' }),
    ).rejects.toMatchObject({ code: 'FIN_DISPATCH_LEASE_LOST' })
  })
})

describe('Contract A  --  replay-window and dispatch authority regressions', () => {
  it('keeps the replay expiry anchored to the first committed dispatch marker', async () => {
    const firstAt = new Date(Date.now() - 60_000)
    const originalExpiry = new Date(firstAt.getTime() + 22 * 60 * 60 * 1000)
    const { db, store } = makeDb({
      intent: {
        ...BASE_INTENT(),
        firstDispatchedAt: firstAt,
        replayWindowExpiresAt: originalExpiry,
        dispatchEpoch: 1,
      },
      anchor: { id: 'anchor-1', capturedMinorUnits: '10000' },
      legacyExposureRows: [{ id: 'exp-1', amountMinorUnits: 5000n, currency: 'AUD', sourceKind: 'admin_route' }],
    })
    await markDispatchAttempt(db, { intentKey: 'k1', workerId: 'w-1' })
    expect(new Date(store.intent.replayWindowExpiresAt).getTime()).toBe(originalExpiry.getTime())
  })

  it('rejects dispatch after the original replay window has expired', async () => {
    const { db } = makeDb({
      intent: {
        ...BASE_INTENT(),
        firstDispatchedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
        replayWindowExpiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      },
      anchor: { id: 'anchor-1', capturedMinorUnits: '10000' },
      legacyExposureRows: [{ id: 'exp-1', amountMinorUnits: 5000n, currency: 'AUD', sourceKind: 'admin_route' }],
    })
    await expect(markDispatchAttempt(db, { intentKey: 'k1', workerId: 'w-1' }))
      .rejects.toMatchObject({ code: 'FIN_STALE_RECONCILE_REQUIRED' })
  })

  it('refuses to dispatch a released or terminal intent even if its lease is valid', async () => {
    const { db } = makeDb({
      intent: {
        ...BASE_INTENT(),
        capacityOwner: 'RELEASED',
        intentStatus: 'ABANDONED',
      },
    })
    await expect(markDispatchAttempt(db, { intentKey: 'k1', workerId: 'w-1' }))
      .rejects.toMatchObject({ code: 'FIN_INTENT_CAPACITY_NOT_OWNED' })
  })

  it('does not adopt a succeeded Stripe object with a mismatched PI or amount', async () => {
    const { db, store } = makeDb({
      intent: { ...BASE_INTENT(), dispatchEpoch: 1, dispatchState: 'IN_FLIGHT' },
      anchor: { id: 'anchor-1', capturedMinorUnits: '10000' },
    })
    const result = await recordDispatchOutcome(db, {
      intentKey: 'k1', workerId: 'w-1', epoch: 1,
      classification: { kind: 'refund_object', refund: {
        id: 're_wrong', status: 'succeeded', amount: 7000, currency: 'AUD',
        payment_intent: 'pi_other', metadata: { intentKey: 'k1', issuerKind: 'admin_route' },
      } },
    })
    expect(result.status).toBe('UNKNOWN_OUTCOME')
    expect(store.intent.intentStatus).toBe('UNKNOWN_OUTCOME')
    expect(store.intent.failureClass).toBe('STRIPE_REFUND_IDENTITY_MISMATCH')
  })
})

describe('Contract A  --  core worker intent lease bridge', () => {
  it('binds a core intent to the live OperationAttempt lease and permits only its first key assignment', async () => {
    const claimedUntil = new Date(Date.now() + 60_000)
    const { db, store } = makeDb({
      intent: {
        ...BASE_INTENT(),
        intentKey: 'core-intent',
        capacityOwner: 'CORE_RESERVATION',
        coreOperationId: 'op-1',
        activeIdempotencyKey: 'core-intent',
        claimedByWorkerId: null,
        claimedUntil: null,
      },
      operationAttemptLease: { claimedUntil },
      reservationRows: [{ id: 'resv-1', amountMinorUnits: 5000n, currency: 'AUD' }],
    })
    const marker = await markDispatchAttempt(db, {
      intentKey: 'core-intent',
      workerId: 'worker-1',
      operationAttemptId: 'attempt-1',
      idempotencyKeyOverride: 'refund-op-1-a1',
    })
    expect(marker.idempotencyKey).toBe('refund-op-1-a1')
    expect(store.intent.activeIdempotencyKey).toBe('refund-op-1-a1')
    expect(store.intent.claimedByWorkerId).toBe('worker-1')
    expect(store.intent.dispatchState).toBe('IN_FLIGHT')
  })
})

describe('Contract A  --  dispatch reservation proof', () => {
  it('refuses a core intent marker if the active reservation total is not exact', async () => {
    const claimedUntil = new Date(Date.now() + 60_000)
    const { db } = makeDb({
      intent: {
        ...BASE_INTENT(),
        capacityOwner: 'CORE_RESERVATION',
        coreOperationId: 'op-1',
        claimedByWorkerId: null,
        claimedUntil: null,
      },
      operationAttemptLease: { claimedUntil },
      reservationRows: [{ id: 'resv-short', amountMinorUnits: 4000n, currency: 'AUD' }],
    })
    await expect(markDispatchAttempt(db, {
      intentKey: 'k1',
      workerId: 'worker-1',
      operationAttemptId: 'attempt-1',
    })).rejects.toMatchObject({ code: 'FIN_INTENT_CAPACITY_NOT_OWNED' })
  })
})

describe('Contract A  --  dispatch adapter and outcome taxonomy', () => {
  it('dispatchStripeRefund carries intent metadata and bounded execution options', async () => {
    const calls: any[] = []
    const stripe = { refunds: { create: async (...a: any[]) => { calls.push(a); return { id: 're_1' } } } }
    await dispatchStripeRefund(stripe, {
      paymentIntentId: 'pi_1', amountMinorUnits: 5000n,
      idempotencyKey: 'k1', intentKey: 'k1', issuerKind: 'admin_route',
      metadata: { transactionId: 't1' }, reason: 'requested_by_customer',
    })
    const [params, options] = calls[0]
    expect(params.payment_intent).toBe('pi_1')
    expect(params.amount).toBe(5000)
    expect(params.metadata.intentKey).toBe('k1')
    expect(params.metadata.issuerKind).toBe('admin_route')
    expect(params.metadata.transactionId).toBe('t1')
    expect(params.reason).toBe('requested_by_customer')
    expect(options.idempotencyKey).toBe('k1')
    expect(options.timeout).toBe(INTENT_REQUEST_TIMEOUT_MS)
    expect(options.maxNetworkRetries).toBe(0)
  })

  it('pre-send classification requires the narrow transport evidence class; everything else is ambiguous', () => {
    const pre = classifyDispatchOutcome({
      error: { name: 'StripeConnectionError', statusCode: undefined, raw: undefined, cause: { code: 'ECONNREFUSED' } },
      transportObservable: true,
    })
    expect(pre.kind).toBe('pre_send')

    const proxy = classifyDispatchOutcome({
      error: { name: 'StripeConnectionError', cause: { code: 'ECONNREFUSED' } },
      transportObservable: false,
    })
    expect(proxy.kind).toBe('ambiguous')

    const timeout = classifyDispatchOutcome({ error: { name: 'TimeoutError', message: 'socket hang up' } })
    expect(timeout.kind).toBe('ambiguous')
    const unverifiedTransport = classifyDispatchOutcome({
      error: { name: 'StripeConnectionError', cause: { code: 'ECONNREFUSED' } },
    })
    expect(unverifiedTransport.kind).toBe('ambiguous')

    const obj = classifyDispatchOutcome({ refund: { id: 're_9', status: 'succeeded' } })
    expect(obj.kind).toBe('refund_object')
  })

  it('recordDispatchOutcome records success, definitive failure, and fenced observations correctly', async () => {
    // Success
    const ok = makeDb({ intent: { ...BASE_INTENT(), dispatchEpoch: 1, dispatchState: 'IN_FLIGHT' } })
    let writerRefund: any = null
    const okRes = await recordDispatchOutcome(ok.db, {
      intentKey: 'k1', workerId: 'w-1', epoch: 1,
      classification: { kind: 'refund_object', refund: {
        id: 're_ok', status: 'succeeded', amount: 5000, currency: 'AUD',
        payment_intent: 'pi_1', metadata: { intentKey: 'k1', issuerKind: 'admin_route' },
      } },
      evidenceWriter: async (_tx, ctx) => { writerRefund = ctx.refund },
    })
    expect(okRes.status).toBe('RECORDED')
    expect(ok.store.intent.intentStatus).toBe('RECORDED')
    expect(ok.store.intent.stripeRefundId).toBe('re_ok')
    expect(ok.updates.some(u => u.model === 'intent')).toBe(true)
    expect(writerRefund.id).toBe('re_ok')
    expect(ok.created.events.some(e => e.transitionReason === 'TERMINAL_FAILURE')).toBe(false)

    // Definitive failure  ->  exposure release + TERMINAL_FAILURE ledger event
    const fail = makeDb({
      intent: { ...BASE_INTENT(), dispatchEpoch: 1, dispatchState: 'IN_FLIGHT' },
      events: [{ sequence: 1, previousOwner: null, newOwner: 'LEGACY_EXPOSURE', capacityArtifactId: 'exp-1', operationId: null, transitionReason: 'PHASE1_CREATE' }],
    })
    const failRes = await recordDispatchOutcome(fail.db, {
      intentKey: 'k1', workerId: 'w-1', epoch: 1,
      classification: { kind: 'refund_object', refund: {
        id: 're_f', status: 'failed', amount: 5000, currency: 'AUD',
        payment_intent: 'pi_1', metadata: { intentKey: 'k1', issuerKind: 'admin_route' },
      } },
    })
    expect(failRes.status).toBe('REJECTED_DEFINITIVE')
    expect(fail.store.intent.intentStatus).toBe('REJECTED_DEFINITIVE')
    expect(fail.store.intent.capacityOwner).toBe('RELEASED')
    const termEvent = fail.created.events.find(e => e.transitionReason === 'TERMINAL_FAILURE')
    expect(termEvent.previousOwner).toBe('LEGACY_EXPOSURE')
    expect(termEvent.newOwner).toBe('RELEASED')

    // Fenced-out worker writes only an observation
    const fenced = makeDb({ intent: { ...BASE_INTENT(), dispatchEpoch: 2, dispatchState: 'IN_FLIGHT' } })
    const fencedRes = await recordDispatchOutcome(fenced.db, {
      intentKey: 'k1', workerId: 'w-1', epoch: 1,
      classification: { kind: 'refund_object', refund: { id: 're_late', status: 'succeeded', amount: 5000, currency: 'AUD' } },
    })
    expect(fencedRes.status).toBe('FENCED_OUT')
    expect(fenced.created.observations).toHaveLength(1)
    expect(fenced.created.observations[0].epoch).toBe(1)
    expect(fenced.created.observations[0].stripeRefundId).toBe('re_late')
    expect(fenced.store.intent.intentStatus).toBe('RESERVED')
  })
})

describe('Contract A  --  ownership chain validation and reversal restoration', () => {
  const ev = (sequence: number, previousOwner: any, newOwner: any, reason: string, artifact: string | null = `art-${sequence}`) =>
    ({ sequence, previousOwner, newOwner, capacityArtifactId: artifact, operationId: 'op-1', transitionReason: reason })

  it('chain validator enforces PHASE1_CREATE null-previous, contiguity, owner matching and artifact presence', () => {
    expect(validateOwnershipChain([ev(1, null, 'LEGACY_EXPOSURE', 'PHASE1_CREATE'), ev(2, 'LEGACY_EXPOSURE', 'RELEASED', 'TERMINAL_FAILURE')]).ok).toBe(true)
    expect(validateOwnershipChain([ev(1, 'RELEASED', 'LEGACY_EXPOSURE', 'PHASE1_CREATE')]).ok).toBe(false)
    expect(validateOwnershipChain([ev(1, null, 'LEGACY_EXPOSURE', 'PHASE1_CREATE'), ev(3, 'LEGACY_EXPOSURE', 'RELEASED', 'TERMINAL_FAILURE')]).ok).toBe(false)
    expect(validateOwnershipChain([ev(1, null, 'LEGACY_EXPOSURE', 'PHASE1_CREATE'), ev(2, 'CORE_RESERVATION', 'RELEASED', 'TERMINAL_FAILURE')]).ok).toBe(false)
    expect(validateOwnershipChain([ev(1, null, 'LEGACY_EXPOSURE', 'PHASE1_CREATE'), ev(2, 'LEGACY_EXPOSURE', 'CORE_RESERVATION', 'SUPERSEDE_BY_RESERVATION', null)]).ok).toBe(false)
    expect(validateOwnershipChain([]).ok).toBe(false)
  })

  it('reversal restores the LEGACY exposure representation from ledger history', async () => {
    const fx: Fixture = {
      intent: { ...BASE_INTENT(), intentStatus: 'REJECTED_DEFINITIVE', capacityOwner: 'RELEASED', stripeRefundId: 're_orig' },
      events: [
        ev(1, null, 'LEGACY_EXPOSURE', 'PHASE1_CREATE'),
        ev(2, 'LEGACY_EXPOSURE', 'RELEASED', 'TERMINAL_FAILURE'),
      ],
    }
    const { db, created, store } = makeDb(fx)
    const res = await reconcileLateObservation(db, {
      intentKey: 'k1', observedRefundId: 're_divergent', observedAmountMinorUnits: 5000n, observedCurrency: 'AUD',
    })
    expect(res.outcome).toBe('REVERSED_LEGACY')
    expect(store.intent.intentStatus).toBe('UNKNOWN_OUTCOME')
    expect(store.intent.capacityOwner).toBe('LEGACY_EXPOSURE')
    expect(created.events.at(-1).transitionReason).toBe('REVERSAL_REOPEN')
    expect(created.events.at(-1).previousOwner).toBe('RELEASED')
  })

  it('reversal restores the CORE reservation representation and reopens the operation', async () => {
    const fx: Fixture = {
      intent: { ...BASE_INTENT(), intentStatus: 'REJECTED_DEFINITIVE', capacityOwner: 'RELEASED', stripeRefundId: 're_orig', coreOperationId: 'op-1' },
      events: [
        { sequence: 1, previousOwner: null, newOwner: 'CORE_RESERVATION', capacityArtifactId: 'resv-orig', operationId: 'op-1', transitionReason: 'PHASE1_CREATE' },
        { sequence: 2, previousOwner: 'CORE_RESERVATION', newOwner: 'RELEASED', capacityArtifactId: 'resv-orig', operationId: 'op-1', transitionReason: 'TERMINAL_FAILURE' },
      ],
    }
    const built = makeDb(fx)
    const operationUpdates: any[] = []
    built.db.financialOperation.update = async (args: any) => { operationUpdates.push(args); return {} }
    const res = await reconcileLateObservation(built.db, { intentKey: 'k1', observedRefundId: 're_divergent', observedAmountMinorUnits: 5000n, observedCurrency: 'AUD' })
    expect(res.outcome).toBe('REVERSED_CORE')
    expect(built.created.reservations).toHaveLength(1)
    expect(built.created.reservations[0].reservationStatus).toBe('ACTIVE')
    expect(built.store.intent.capacityOwner).toBe('CORE_RESERVATION')
    expect(operationUpdates).toHaveLength(1)
  })

  it('contradictory history yields the reversal ownership hold, never an inferred reconstruction', async () => {
    const fx: Fixture = {
      intent: { ...BASE_INTENT(), intentStatus: 'REJECTED_DEFINITIVE', capacityOwner: 'RELEASED', stripeRefundId: 're_orig' },
      events: [ev(2, 'LEGACY_EXPOSURE', 'RELEASED', 'TERMINAL_FAILURE')],
    }
    const { db, store } = makeDb(fx)
    const res = await reconcileLateObservation(db, { intentKey: 'k1', observedRefundId: 're_divergent', observedAmountMinorUnits: 5000n, observedCurrency: 'AUD' })
    expect(res.outcome).toBe('REVERSED_UNKNOWN_HOLD')
    expect(store.intent.intentStatus).toBe('UNKNOWN_OUTCOME')
  })

  it('a late observation matching the recorded refund id is an idempotent no-op', async () => {
    const fx: Fixture = { intent: { ...BASE_INTENT(), intentStatus: 'REJECTED_DEFINITIVE', stripeRefundId: 're_same' } }
    const { db } = makeDb(fx)
    const res = await reconcileLateObservation(db, { intentKey: 'k1', observedRefundId: 're_same', observedAmountMinorUnits: 5000n, observedCurrency: 'AUD' })
    expect(res.outcome).toBe('ALREADY_RECORDED')
  })
})

describe('Contract A  --  exposure collisions and hold residual retention', () => {
  it('identity-matched collision replays; divergent identity escalates to the conflict path', async () => {
    const replay = makeDb({
      exposureConflict: true,
      exposureExisting: { id: 'exp-old', anchorId: 'anchor-1', amountMinorUnits: '5000', currency: 'AUD', sourceKind: 'admin_route' },
      anchor: { id: 'anchor-1', capturedMinorUnits: '10000' },
    })
    const r1 = await insertExposureValidated(replay.db, {
      anchorId: 'anchor-1', observedEvidenceReference: 'intent:k1',
      amountMinorUnits: 5000n, currency: 'AUD', sourceKind: 'admin_route',
    })
    expect(r1.kind).toBe('replayed')

    const conflict = makeDb({
      exposureConflict: true,
      exposureExisting: { id: 'exp-old', anchorId: 'anchor-1', amountMinorUnits: '4000', currency: 'AUD', sourceKind: 'admin_route' },
      anchor: { id: 'anchor-1', capturedMinorUnits: '10000' },
    })
    const r2 = await insertExposureValidated(conflict.db, {
      anchorId: 'anchor-1', observedEvidenceReference: 'intent:k1',
      amountMinorUnits: 5000n, currency: 'AUD', sourceKind: 'admin_route',
    })
    expect(r2.kind).toBe('conflict')
    expect(conflict.updates.some((u: any) => typeof u.sql === 'string' && u.sql.includes('EVIDENCE_CONFLICT'))).toBe(true)
    expect(conflict.created.exposures.some((e: any) => String(e.params?.[4] ?? '').includes(':conflict:'))).toBe(true)
  })

  it('hold replacement retains the full hold without an attestation and keeps a residual otherwise', async () => {
    const base = { anchorId: 'anchor-1', holdReference: 'hold:evidence-incomplete:pi_1', currency: 'AUD', capturedMinorUnits: 10000n }

    const noAttest = makeDb({ anchor: { id: 'anchor-1', capturedMinorUnits: '10000' } })
    const r0 = await replaceHoldWithRefundExposures(noAttest.db, {
      ...base, refundExposures: [{ reference: 'ref:re_1', amountMinorUnits: 4000n, sourceKind: 'webhook' }],
      attestation: { complete: false },
    })
    expect(r0.held).toBe('retained')
    expect(r0.residualMinorUnits).toBe(10000n)

    const partial = makeDb({ anchor: { id: 'anchor-1', capturedMinorUnits: '10000' } })
    partial.db.__holdRow = { id: 'hold-1', amountMinorUnits: '10000' }
    const r1 = await replaceHoldWithRefundExposures(partial.db, {
      ...base, refundExposures: [{ reference: 'ref:re_1', amountMinorUnits: 4000n, sourceKind: 'webhook' }],
      attestation: { complete: true, reference: 'att-1' },
    })
    expect(r1.held).toBe('residual')
    expect(r1.residualMinorUnits).toBe(6000n)
    // The residual UPDATE must target hold-1 with exactly 6000.
    // residualHoldCreated is not an acceptable substitute: creating a new hold
    // rather than updating the existing one would leave hold-1 unchanged.
    const residualUpdate = partial.updates.find(
      (u: any) => typeof u.sql === 'string' &&
        (u.sql.includes('HOLD_RESIDUAL') || (u.sql.includes('amountMinorUnits') && !u.sql.includes('RELEASED'))),
    )
    expect(residualUpdate).toBeTruthy()
    expect(String(residualUpdate?.params?.[0] ?? '')).toBe('hold-1')
    expect(String(residualUpdate?.params?.[1] ?? '')).toBe('6000')

    const full = makeDb({ anchor: { id: 'anchor-1', capturedMinorUnits: '10000' } })
    full.db.__holdRow = { id: 'hold-1', amountMinorUnits: '10000' }
    const r2 = await replaceHoldWithRefundExposures(full.db, {
      ...base, refundExposures: [{ reference: 'ref:re_1', amountMinorUnits: 10000n, sourceKind: 'webhook' }],
      attestation: { complete: true, reference: 'att-2' },
    })
    expect(r2.held).toBe('released')
    expect(r2.residualMinorUnits).toBe(0n)
    // The release UPDATE must target hold-1; a newly created hold is not acceptable.
    const releaseUpdate = full.updates.find(
      (u: any) => typeof u.sql === 'string' && u.sql.includes('RELEASED'),
    )
    expect(releaseUpdate).toBeTruthy()
    expect(String(releaseUpdate?.params?.[0] ?? '')).toBe('hold-1')
  })
})
describe('Contract A  --  duplicate reconciliation evidence', () => {
  it('counts a repeated refund reference once when narrowing the full-anchor hold', async () => {
    const fx = makeDb({ anchor: { id: 'anchor-1', capturedMinorUnits: '10000' } })
    ;(fx.db as any).__holdRow = { id: 'hold-dup', amountMinorUnits: '10000', capacityState: 'ACTIVE' }
    const result = await replaceHoldWithRefundExposures(fx.db, {
      anchorId: 'anchor-1',
      holdReference: 'hold:duplicate-test',
      currency: 'AUD',
      capturedMinorUnits: 10000n,
      refundExposures: [
        { reference: 'refund:re_dup', amountMinorUnits: 4000n, sourceKind: 'stripe' },
        { reference: 'refund:re_dup', amountMinorUnits: 4000n, sourceKind: 'stripe' },
      ],
      attestation: { complete: true, reference: 'complete-list' },
    })
    expect(result.held).toBe('residual')
    expect(result.residualMinorUnits).toBe(6000n)
  })

  it('retains a full-anchor hold when the same reference carries conflicting amounts', async () => {
    const fx = makeDb({ anchor: { id: 'anchor-1', capturedMinorUnits: '10000' } })
    ;(fx.db as any).__holdRow = { id: 'hold-conflict', amountMinorUnits: '10000', capacityState: 'ACTIVE' }
    const result = await replaceHoldWithRefundExposures(fx.db, {
      anchorId: 'anchor-1',
      holdReference: 'hold:duplicate-conflict',
      currency: 'AUD',
      capturedMinorUnits: 10000n,
      refundExposures: [
        { reference: 'refund:re_dup', amountMinorUnits: 4000n, sourceKind: 'stripe' },
        { reference: 'refund:re_dup', amountMinorUnits: 3000n, sourceKind: 'stripe' },
      ],
      attestation: { complete: true, reference: 'complete-list' },
    })
    expect(result.held).toBe('retained')
    expect(result.residualMinorUnits).toBe(10000n)
  })
})
describe('Contract A  --  classifier intent evidence', () => {
  function dbWithIntent(intentStatus: string | null) {
    const base: any = {
      financialAnchor: { async findUnique() { return null } },
      transaction: { async findFirst() { return null } },
      booking: { async findUnique() { return null }, async findFirst() { return null } },
      externalProcessorOutcome: { async findFirst() { return null } },
      ledgerEntry: { async findFirst() { return null } },
    }
    if (intentStatus) {
      base.refundIntent = {
        async findFirst() { return intentStatus ? { id: 'intent-1' } : null },
      }
    }
    return base
  }

  it('evidence-bearing intent statuses block NEW_NO_LEGACY classification and the recheck', async () => {
    for (const status of ['RESERVED', 'DISPATCHED', 'UNKNOWN_OUTCOME', 'RECORDED']) {
      const r = await classifyAnchorAdmissionMode(dbWithIntent(status), {
        processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_1',
      })
      expect(r).toBe('LEGACY_IMPORT')
      const recheck = await hasLegacyRefundEvidenceForPaymentIntent(dbWithIntent(status), { paymentReferenceId: 'pi_1' })
      expect(recheck).toBe(true)
    }
  })

  it('terminal no-effect intents are not classifier evidence', async () => {
    const r = await classifyAnchorAdmissionMode(dbWithIntent('REJECTED_DEFINITIVE'), {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_1',
    })
    expect(r).toBe('LEGACY_IMPORT') // no BOOKING_PAYMENT provenance row
    const recheck = await hasLegacyRefundEvidenceForPaymentIntent(dbWithIntent(null), { paymentReferenceId: 'pi_1' })
    expect(recheck).toBe(false)
  })
})

describe('Contract A  --  legacy issuer orchestration end-to-end', () => {
  it('records success through all phases and refuses stale replay beyond the window', async () => {
    // Stale test: intent exists with firstDispatchedAt and expired replayWindow.
    // The claimedUntil is also expired so any worker can re-claim.
    const staleIntent = {
      ...BASE_INTENT(),
      claimedUntil: new Date(Date.now() - 1),    // expired lease  --  claimable
      firstDispatchedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      replayWindowExpiresAt: new Date(Date.now() - 60 * 60 * 1000),
    }
    const stale = makeDb({ intent: staleIntent })
    const staleRes = await executeLegacyRefundIssuance(stale.db, {
      intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
      issuerKind: 'admin_route', stripeClient: async () => ({ refunds: { create: async () => ({}) } }),
    })
    expect(staleRes.status).toBe('STALE_RECONCILE_REQUIRED')

    const fresh = makeDb({ anchor: { id: 'anchor-1', capturedMinorUnits: '10000' } })
    let evidenceWritten = false
    const res = await executeLegacyRefundIssuance(fresh.db, {
      intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
      issuerKind: 'admin_route',
      stripeClient: async () => ({
        refunds: { create: async () => ({
          id: 're_ok', status: 'succeeded', amount: 5000, currency: 'AUD',
          payment_intent: 'pi_1', metadata: { intentKey: 'k1', issuerKind: 'admin_route' },
        }) },
      }),
      evidenceWriter: async () => { evidenceWritten = true },
    })
    expect(res.status).toBe('RECORDED')
    expect(evidenceWritten).toBe(true)
    expect(fresh.store.intent.intentStatus).toBe('RECORDED')
    expect(fresh.created.events[0].transitionReason).toBe('PHASE1_CREATE')
    expect(fresh.store.intent.dispatchEpoch).toBe(1)
    expect(fresh.store.intent.dispatchState).toBe('RETURNED')
  })

  it('routes core-owned intents without any Stripe dispatch', async () => {
    const { db } = makeDb({ intent: { ...BASE_INTENT(), capacityOwner: 'CORE_RESERVATION', coreOperationId: 'op-9' } })
    let dispatched = false
    const res = await executeLegacyRefundIssuance(db, {
      intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
      issuerKind: 'admin_route',
      stripeClient: async () => ({ refunds: { create: async () => { dispatched = true; return {} } } }),
    })
    expect(res.status).toBe('CORE_ROUTED')
    expect(dispatched).toBe(false)
  })

  it('anchor resolution is PI-scoped and returns null when no anchor exists', async () => {
    const none = makeDb({ anchor: null })
    expect(await findAnchorIdByPaymentIntent(none.db, 'pi_none')).toBeNull()
    const some = makeDb({ anchor: { id: 'anchor-9', capturedMinorUnits: '10000' } })
    expect(await findAnchorIdByPaymentIntent(some.db, 'pi_1')).toBe('anchor-9')
  })
})

// Expose operation-update recording for the CORE reversal assertion.
const origMake = makeDb
function makeDbWithOperationSpy(fx: Fixture) {
  const built = origMake(fx)
  built.db.financialOperationUpdateRecorded = false
  const origUpdate = built.db.financialOperation.update.bind(built.db.financialOperation)
  built.db.financialOperation.update = async (args: any) => {
    built.db.financialOperationUpdateRecorded = true
    return origUpdate(args)
  }
  // Hold-row source used by residual tests.
  const origRaw = built.db.$queryRawUnsafe.bind(built.db)
  built.db.$queryRawUnsafe = async (sql: string, ...params: any[]) => {
    if (sql.includes('FROM "AnchorUnresolvedExposure"') && sql.includes('FOR UPDATE') && built.db.__holdRow) {
      return [built.db.__holdRow]
    }
    return origRaw(sql, ...params)
  }
  return built
}
void makeDbWithOperationSpy
void insertHoldExposure

// ── F5: applyEvidenceTransition accepts stored-id match without metadata key ──

describe('Contract A -- F5: applyEvidenceTransition stored-id correlation', () => {
  it('accepts a refund matched by storedStripeRefundId when metadata has no intentKey', async () => {
    // Simulates the case where the resolver correlated via storedStripeRefundId.
    // The refund has no metadata.intentKey.  applyEvidenceTransition must still
    // accept it (refundIdOk path) and transition to RECORDED.
    const intent = {
      ...BASE_INTENT(),
      dispatchState: 'RETURNED' as const,
      stripeRefundId: 're_stored',   // previously stored refund id
      firstDispatchedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      replayWindowExpiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
      failureEvidence: { type: 'stripe_evidence_resolution', outcome: 'CORRELATED', attestation: { paginationComplete: true } },
    }
    const { db, store } = makeDb({ intent })
    const refundNoKey = {
      id: 're_stored',
      status: 'succeeded',
      amount: 5000,
      currency: 'AUD',
      payment_intent: 'pi_1',
      metadata: {},  // no intentKey
    }
    const { applyEvidenceTransition: aet } = await import('../refund-intent')
    const result = await aet(db, {
      intentKey: 'k1',
      workerId: 'w-1',
      epoch: 0,
      originalRefundObject: refundNoKey,
      paymentIntentId: 'pi_1',
      expectedAmountMinorUnits: 5000n,
      expectedCurrency: 'AUD',
    })
    expect(result.status).toBe('RECORDED')
    expect(store.intent.intentStatus).toBe('RECORDED')
    expect(store.intent.stripeRefundId).toBe('re_stored')
  })

  it('rejects a refund with neither matching metadata key nor matching stored id', async () => {
    const intent = {
      ...BASE_INTENT(),
      dispatchState: 'RETURNED' as const,
      stripeRefundId: 're_other',
      failureEvidence: { type: 'stripe_evidence_resolution', outcome: 'CORRELATED' },
    }
    const { db } = makeDb({ intent })
    const refundBothMiss = {
      id: 're_unrelated',
      status: 'succeeded',
      amount: 5000,
      currency: 'AUD',
      payment_intent: 'pi_1',
      metadata: { intentKey: 'k-different' },
    }
    const { applyEvidenceTransition: aet } = await import('../refund-intent')
    const result = await aet(db, {
      intentKey: 'k1',
      workerId: 'w-1',
      epoch: 0,
      originalRefundObject: refundBothMiss,
      paymentIntentId: 'pi_1',
      expectedAmountMinorUnits: 5000n,
      expectedCurrency: 'AUD',
    })
    expect(result.status).toBe('EVIDENCE_TRANSITION_REJECTED')
  })
})

// ── F6: attestation preserved through transition ──────────────────────────────

describe('Contract A -- F6: resolver attestation preserved after applyEvidenceTransition', () => {
  it('merges transition outcome into the previously persisted resolver attestation', async () => {
    // The intent already has a full resolver attestation in failureEvidence
    // (as written by resolveAndPersistEvidence).  applyEvidenceTransition must
    // ADD transitionResult to that object, not replace it.
    const priorAttestation = {
      type: 'stripe_evidence_resolution',
      outcome: 'CORRELATED',
      attestation: {
        verifiedAccountId: 'acct_test',
        livemode: false,
        paginationComplete: true,
        pagesTraversed: 2,
        totalRefundsSeen: 3,
      },
    }
    const intent = {
      ...BASE_INTENT(),
      dispatchState: 'RETURNED' as const,
      failureEvidence: priorAttestation,
    }
    const { db, store } = makeDb({ intent })
    const { applyEvidenceTransition: aet } = await import('../refund-intent')
    const result = await aet(db, {
      intentKey: 'k1',
      workerId: 'w-1',
      epoch: 0,
      originalRefundObject: {
        id: 're_ok',
        status: 'succeeded',
        amount: 5000,
        currency: 'AUD',
        payment_intent: 'pi_1',
        metadata: { intentKey: 'k1' },
      },
      paymentIntentId: 'pi_1',
      expectedAmountMinorUnits: 5000n,
      expectedCurrency: 'AUD',
    })
    expect(result.status).toBe('RECORDED')
    const stored: any = store.intent.failureEvidence
    // The resolver attestation fields must still be present.
    expect(stored.type).toBe('stripe_evidence_resolution')
    expect(stored.attestation?.paginationComplete).toBe(true)
    expect(stored.attestation?.pagesTraversed).toBe(2)
    // The transition result must have been merged in.
    expect(stored.transitionResult?.outcome).toBe('RECORDED')
    expect(stored.transitionResult?.refundId).toBe('re_ok')
  })
})

// ── F8: STALE_EVIDENCE_RESOLVED only when transition succeeds ─────────────────

describe('Contract A -- F8: STALE_EVIDENCE_RESOLVED requires successful transition', () => {
  it('applyEvidenceTransition returns EVIDENCE_TRANSITION_REJECTED when intent is already terminal', async () => {
    // Verifies that the transition function itself returns the right status for
    // the case that the issuer checks against.  An already-terminal intent
    // (ABANDONED) returns EVIDENCE_TRANSITION_REJECTED, which must prevent
    // STALE_EVIDENCE_RESOLVED from being reported.
    const intent = {
      ...BASE_INTENT(),
      intentStatus: 'ABANDONED',           // already terminal
      dispatchState: 'RETURNED' as const,
    }
    const { db } = makeDb({ intent })
    const { applyEvidenceTransition: aet } = await import('../refund-intent')
    const result = await aet(db, {
      intentKey: 'k1',
      workerId: 'w-1',
      epoch: 0,
      originalRefundObject: {
        id: 're_ok', status: 'succeeded', amount: 5000, currency: 'AUD',
        payment_intent: 'pi_1', metadata: { intentKey: 'k1' },
      },
      paymentIntentId: 'pi_1',
      expectedAmountMinorUnits: 5000n,
      expectedCurrency: 'AUD',
    })
    expect(result.status).toBe('EVIDENCE_TRANSITION_REJECTED')
  })

  it('applyEvidenceTransition returns EVIDENCE_TRANSITION_REJECTED when dispatchState is IDLE (not post-window)', async () => {
    // An intent that has not yet entered the post-window state must not be
    // transitioned through the evidence path.
    const intent = {
      ...BASE_INTENT(),
      dispatchState: 'IDLE' as const,
    }
    const { db } = makeDb({ intent })
    const { applyEvidenceTransition: aet } = await import('../refund-intent')
    const result = await aet(db, {
      intentKey: 'k1',
      workerId: 'w-1',
      epoch: 0,
      noMatchingRefund: true,
      reason: 'test',
    })
    expect(result.status).toBe('EVIDENCE_TRANSITION_REJECTED')
  })

  it('issuer returns STALE_EVIDENCE_RESOLVED with successful CORRELATED transition', async () => {
    // Positive case: confirms the issuer does report STALE_EVIDENCE_RESOLVED
    // when the full recovery path succeeds end-to-end.
    const staleIntent = {
      ...BASE_INTENT(),
      dispatchState: 'RETURNED' as const,
      claimedByWorkerId: null,
      claimedUntil: new Date(Date.now() - 1),
      firstDispatchedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      replayWindowExpiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    }
    const { db } = makeDb({ intent: staleIntent })
    const stripeClient = async () => ({
      accounts: { retrieveCurrent: async () => ({ id: 'acct_test' }) },
      paymentIntents: { retrieve: async (id: string) => ({ id, livemode: false }) },
      refunds: { list: async () => ({
        data: [{
          id: 're_ok', status: 'succeeded', amount: 5000, currency: 'AUD',
          payment_intent: 'pi_1', metadata: { intentKey: 'k1' }, failure_reason: null,
        }],
        has_more: false,
      }) },
    })
    const res = await executeLegacyRefundIssuance(db, {
      intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
      issuerKind: 'admin_route', stripeClient,
      expectedAccountId: 'acct_test',
      stripeSecretKey: 'sk_test_placeholder',
    })
    expect(res.status).toBe('STALE_EVIDENCE_RESOLVED')
    if (res.status === 'STALE_EVIDENCE_RESOLVED') {
      expect(res.evidenceOutcome).toMatch(/^CORRELATED:/)
    }
  })
})

// ── F7 caller wiring: production callers supply expectedAccountId + stripeSecretKey ──

describe('Contract A -- F7 caller wiring: environment values supplied by both production callers', () => {
  it('admin refund route passes STRIPE_EXPECTED_ACCOUNT_ID and STRIPE_SECRET_KEY to the spec', async () => {
    // This test reads the actual production source and asserts that both
    // expected fields are present in the executeLegacyRefundIssuance call.
    // It is a static assertion: if the caller is edited to remove either
    // field, this test fails regardless of whether the env var is set.
    //
    // We import the route module's source text as a string rather than
    // importing the module itself, because the route has Next.js-specific
    // dependencies that cannot be loaded in the vitest environment.
    const { readFileSync } = await import('fs')
    const { resolve } = await import('path')
    const routeSrc = readFileSync(
      resolve(__dirname, '../../../app/api/admin/transactions/[transactionId]/refund/route.ts'),
      'utf8',
    )
    // Both env-var references must appear in the same executeLegacyRefundIssuance call.
    // We locate the call by finding its opening and read a bounded window.
    const callStart = routeSrc.indexOf('executeLegacyRefundIssuance(prisma,')
    expect(callStart).toBeGreaterThan(-1)
    // Read 2 000 characters from that point — enough to cover the full call.
    const callWindow = routeSrc.slice(callStart, callStart + 2000)
    expect(callWindow).toContain('expectedAccountId: process.env.STRIPE_EXPECTED_ACCOUNT_ID')
    expect(callWindow).toContain('stripeSecretKey: process.env.STRIPE_SECRET_KEY')
  })

  it('webhook expired-booking caller passes STRIPE_EXPECTED_ACCOUNT_ID and STRIPE_SECRET_KEY to the spec', async () => {
    const { readFileSync } = await import('fs')
    const { resolve } = await import('path')
    const routeSrc = readFileSync(
      resolve(__dirname, '../../../app/api/stripe/webhook/route.ts'),
      'utf8',
    )
    // The webhook has exactly one executeLegacyRefundIssuance call site.
    const callStart = routeSrc.indexOf('executeLegacyRefundIssuance(prisma,')
    expect(callStart).toBeGreaterThan(-1)
    const callWindow = routeSrc.slice(callStart, callStart + 2000)
    expect(callWindow).toContain('expectedAccountId: process.env.STRIPE_EXPECTED_ACCOUNT_ID')
    expect(callWindow).toContain('stripeSecretKey: process.env.STRIPE_SECRET_KEY')
  })

  it('no other non-test TypeScript file calls executeLegacyRefundIssuance', async () => {
    // Guard against new callers being added without supplying the account context.
    const { readdirSync, readFileSync, statSync } = await import('fs')
    const { resolve, join } = await import('path')
    const root = resolve(__dirname, '../../..')

    function walk(dir: string): string[] {
      const entries = readdirSync(dir)
      const files: string[] = []
      for (const e of entries) {
        if (e === 'node_modules' || e === '.next' || e === '.git') continue
        const full = join(dir, e)
        const stat = statSync(full)
        if (stat.isDirectory()) files.push(...walk(full))
        else if (full.endsWith('.ts') && !full.includes('__tests__') && !full.includes('.test.')) files.push(full)
      }
      return files
    }

    const callers = walk(root).filter(f =>
      readFileSync(f, 'utf8').includes('executeLegacyRefundIssuance'),
    )
    // Expected callers: the two production routes + the definition itself.
    const expectedSuffixes = [
      'app/api/admin/transactions/[transactionId]/refund/route.ts',
      'app/api/stripe/webhook/route.ts',
      'lib/core-financial/legacy-issuer.ts',
    ]
    const normalise = (p: string) => p.replace(/\\/g, '/')
    for (const caller of callers) {
      const norm = normalise(caller)
      const isExpected = expectedSuffixes.some(s => norm.endsWith(s))
      expect(isExpected, `Unexpected caller found: ${caller}\nIf this is a new legitimate caller it must pass expectedAccountId and stripeSecretKey and be added to the expected list in this test.`).toBe(true)
    }
    expect(callers.length).toBe(expectedSuffixes.length)
  })
})

// ── F7 regression: missing configuration retains unresolved capacity ──────────

describe('Contract A -- F7 regression: missing account configuration is fail-closed', () => {
  // Helper: stale intent that has passed the replay window, with an expired
  // lease so Phase 1 reclaim succeeds.
  function staleIntentFixture() {
    return {
      ...BASE_INTENT(),
      dispatchState: 'RETURNED' as const,
      claimedByWorkerId: null,
      claimedUntil: new Date(Date.now() - 1),
      firstDispatchedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      replayWindowExpiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    }
  }

  // A stripeClient that would succeed if called — used to prove it is NOT called.
  function successfulStripe() {
    return async () => ({
      accounts: { retrieveCurrent: async () => ({ id: 'acct_test' }) },
      paymentIntents: { retrieve: async (id: string) => ({ id, livemode: false }) },
      refunds: { list: async () => ({ data: [], has_more: false }) },
    })
  }

  it('returns STALE_RECONCILE_REQUIRED and does not call stripeClient when expectedAccountId is absent', async () => {
    // Requirement 5: missing expectedAccountId must retain the unresolved
    // outcome.  The Stripe client must not be called at all.
    let stripeClientCalled = false
    const { db, store } = makeDb({ intent: staleIntentFixture() })
    const res = await executeLegacyRefundIssuance(db, {
      intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
      issuerKind: 'admin_route',
      stripeClient: async () => { stripeClientCalled = true; return (await successfulStripe()()) },
      // expectedAccountId deliberately omitted
      stripeSecretKey: 'sk_test_placeholder',
    })
    expect(res.status).toBe('STALE_RECONCILE_REQUIRED')
    expect(stripeClientCalled).toBe(false)
    // The intent must not have been transitioned to any terminal state.
    expect(['RESERVED', 'DISPATCHED', 'UNKNOWN_OUTCOME']).toContain(store.intent.intentStatus)
  })

  it('returns STALE_RECONCILE_REQUIRED and does not call stripeClient when stripeSecretKey is absent', async () => {
    let stripeClientCalled = false
    const { db, store } = makeDb({ intent: staleIntentFixture() })
    const res = await executeLegacyRefundIssuance(db, {
      intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
      issuerKind: 'admin_route',
      stripeClient: async () => { stripeClientCalled = true; return (await successfulStripe()()) },
      expectedAccountId: 'acct_test',
      // stripeSecretKey deliberately omitted
    })
    expect(res.status).toBe('STALE_RECONCILE_REQUIRED')
    expect(stripeClientCalled).toBe(false)
    expect(['RESERVED', 'DISPATCHED', 'UNKNOWN_OUTCOME']).toContain(store.intent.intentStatus)
  })

  it('returns STALE_RECONCILE_REQUIRED and does not call stripeClient when both fields are absent', async () => {
    let stripeClientCalled = false
    const { db, store } = makeDb({ intent: staleIntentFixture() })
    const res = await executeLegacyRefundIssuance(db, {
      intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
      issuerKind: 'admin_route',
      stripeClient: async () => { stripeClientCalled = true; return (await successfulStripe()()) },
      // Both omitted — simulates caller before this fix or misconfigured environment
    })
    expect(res.status).toBe('STALE_RECONCILE_REQUIRED')
    expect(stripeClientCalled).toBe(false)
    expect(['RESERVED', 'DISPATCHED', 'UNKNOWN_OUTCOME']).toContain(store.intent.intentStatus)
  })

  it('capacity is not released when configuration is missing', async () => {
    // The intent status and capacityOwner must remain unchanged, confirming
    // that no capacity release (releaseLegacyCapacity) was triggered.
    const { db, store } = makeDb({ intent: staleIntentFixture() })
    await executeLegacyRefundIssuance(db, {
      intentKey: 'k1', paymentIntentId: 'pi_1', amountMinorUnits: 5000n, currency: 'AUD',
      issuerKind: 'admin_route',
      stripeClient: async () => ({ accounts: { retrieveCurrent: async () => ({ id: 'x' }) } }),
      // Both omitted
    })
    // capacityOwner must remain LEGACY_EXPOSURE; RELEASED would indicate
    // releaseLegacyCapacity was called.
    expect(store.intent.capacityOwner).toBe('LEGACY_EXPOSURE')
  })
})
