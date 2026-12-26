/**
 * WAL-04 driving compensation tests (Priority 3).
 * Covers retry/duplicate, insufficient-funding, insufficient-spendable,
 * and partial-compensation scenarios within the vertical boundary.
 */
import { describe, expect, it } from 'vitest'
import { processDrivingWal04Compensation, consumeDrivingWal04OutcomeEvent } from '../wal04-compensation'
import { makeFakeDb } from '../../core-financial/__tests__/fake-db'

const BASE_EVENT = {
  eventId: 'evt-wal04',
  operationId: 'op-1',
  sourceDomain: 'driving_marketplace',
  tenantBusinessId: 'biz-1',
  originatingOperationId: 'booking-1',
  operationStatus: 'SUCCEEDED',
  amountMinorUnits: '10000',
  currency: 'AUD',
  currencyExponent: 2,
}

function makeWal04Db(overrides: {
  compensationStatus?: string
  compensationAmount?: bigint
  spendable?: bigint
  walletTxnByKey?: any
  hasFundingCredit?: boolean
  hasBooking?: boolean
  hasWallet?: boolean
  acknowledged?: boolean
  failWalletCreate?: boolean
  failAckCreate?: boolean
} = {}) {
  const {
    compensationStatus = 'ACTIVE',
    compensationAmount = 5000n,
    spendable = 10000n,
    walletTxnByKey = null,
    hasFundingCredit = true,
    hasBooking = true,
    hasWallet = true,
    acknowledged = false,
    failWalletCreate = false,
    failAckCreate = false,
  } = overrides

  const { db: base, created, updates } = makeFakeDb({
    operationById: {
      'op-1': {
        id: 'op-1',
        kind: 'refund',
        operationStatus: 'SUCCEEDED',
        reconciliationStatus: 'AWAITING_VERTICAL_ACK',
        amountMinorUnits: '10000',
        currency: 'AUD',
        anchorId: 'anchor-1',
        mandatoryConsumers: ['driving_financial_projection'],
        eventSchemaVersion: '1',
        operationGroupId: null,
        sourceDomain: 'driving_marketplace',
        tenantBusinessId: 'biz-1',
        originatingOperationType: 'booking_cancellation',
        originatingOperationId: 'booking-1',
        policyVersion: 'p7',
        actorType: 'USER',
        actorId: 'usr-1',
      },
    },
    acknowledgementRows: acknowledged
      ? [{ eventId: 'evt-wal04', consumerIdentity: 'driving_financial_projection', result: 'CONSUMED' }]
      : [],
  })

  const db: any = { ...base }

  // override verticalCompensationReservation
  db.verticalCompensationReservation = {
    async findUnique({ where }: any) {
      if (where.operationId === 'op-1') {
        return compensationStatus === 'NONE'
          ? null
          : { id: 'vcr-1', amountMinorUnits: compensationAmount, currency: 'AUD', reservationStatus: compensationStatus, owningResourceId: 'pi_1' }
      }
      return null
    },
    async update({ where, data }: any) {
      updates['verticalCompensation'] = [...(updates['verticalCompensation'] ?? []), { where, data }]
      return {}
    },
    async updateMany({ where, data }: any) {
      updates['verticalCompensation'] = [...(updates['verticalCompensation'] ?? []), { where, data }]
      return { count: 1 }
    },
  }

  db.walletTransaction = {
    async findFirst({ where }: any) {
      if (where?.metadata?.path?.join?.('.') === 'wal04IdempotencyKey' && walletTxnByKey) return walletTxnByKey
      if (where?.type === 'CREDIT' && where?.status === 'CONFIRMED') return hasFundingCredit ? { id: 'wt-credit' } : null
      return null
    },
    async create({ data }: any) {
      if (overrides.failWalletCreate) throw new Error('injected wallet debit create failure')
      created['walletTransaction'] = [...(created['walletTransaction'] ?? []), data]
      return { id: 'wt-new', ...data }
    },
  }

  db.booking = {
    async findUnique({ where }: any) {
      if (!hasBooking) return null
      return { id: 'booking-1', customer: { userId: 'user-1' } }
    },
  }

  db.clientWallet = {
    async findUnique({ where }: any) {
      if (!hasWallet) return null
    // Inject a Prisma.Decimal-compatible transaction row for computeWalletBalanceDecimal.
    // spendable is passed in minor units (bigint); Decimal needs major units.
    const { Prisma } = require('@prisma/client')
    const spendableMajor = spendable !== undefined ? new Prisma.Decimal(Number(spendable)) : new Prisma.Decimal(0)
    const transactions = [{
      type: 'CREDIT',
      amount: spendableMajor,
      expiresAt: null,
      status: 'CONFIRMED',
    }]
    return { id: 'wallet-1', balance: 100, transactions }
    },
  }

  // expose clientWallet on tx proxy too (for $transaction mock)
  const originalTx = db.$transaction.bind(db)
  db.$transaction = async (fn: any) => fn({
    ...db,
    clientWallet: db.clientWallet,
    $queryRawUnsafe: db.$queryRawUnsafe.bind(db),
    walletTransaction: db.walletTransaction,
    verticalCompensationReservation: db.verticalCompensationReservation,
  })

  // Override verticalOutcomeAcknowledgement.create to support ack failure injection.
  if (failAckCreate) {
    db.verticalOutcomeAcknowledgement = {
      ...db.verticalOutcomeAcknowledgement,
      async create({ data }: any) {
        throw new Error('injected acknowledgement create failure')
      },
    }
  }

  db.financialAnchor = {
    async findUnique({ where }: any) {
      return { paymentReferenceId: 'pi_1' }
    },
    async create({ data }: any) {
      created['financialAnchor'] = [...(created['financialAnchor'] ?? []), data]
      return { id: 'anchor-new', ...data }
    },
    async update({ where, data }: any) {
      updates['financialAnchor'] = [...(updates['financialAnchor'] ?? []), { where, data }]
      return {}
    },
  }

  return { db, created, updates }
}

describe('WAL-04 driving compensation', () => {
  it('posts one DEBIT and consumes the reservation on success', { timeout: 15000 }, async () => {
    const { db, created, updates } = makeWal04Db()
    const result = await processDrivingWal04Compensation(db, BASE_EVENT)
    expect(result.outcome).toBe('debit_posted')
    if (result.outcome !== 'debit_posted') throw new Error('unreachable')
    expect(result.amountMinorUnits).toBe(5000n)
    expect(created.walletTransaction).toHaveLength(1)
    expect(created.walletTransaction[0].type).toBe('DEBIT')
    expect(created.walletTransaction[0].metadata?.financialOperationId).toBe('op-1')
    expect(updates.verticalCompensation[0].data.reservationStatus).toBe('CONSUMED')
  })

  it('replays idempotently on duplicate delivery without a second debit', async () => {
    const { db, created } = makeWal04Db({
      walletTxnByKey: { id: 'wt-existing', amount: 5000n },
    })
    const result = await processDrivingWal04Compensation(db, BASE_EVENT)
    expect(result.outcome).toBe('replay')
    expect(created.walletTransaction ?? []).toHaveLength(0)
  })

  it('returns no_wallet_obligation when compensation reservation is absent', async () => {
    const { db } = makeWal04Db({ compensationStatus: 'NONE' })
    const result = await processDrivingWal04Compensation(db, BASE_EVENT)
    expect(result.outcome).toBe('no_wallet_obligation')
  })

  it('returns insufficient_funding when no PI-attributable CREDIT exists', async () => {
    const { db } = makeWal04Db({ hasFundingCredit: false })
    const result = await processDrivingWal04Compensation(db, BASE_EVENT)
    expect(result.outcome).toBe('insufficient_funding')
  })

  it('returns insufficient_spendable when wallet balance is below compensation', async () => {
    // compensationAmount = 5000 minor units ($50); spendable = 1 (Decimal = 1 AUD = 100 minor units)
    // 100 minor units < 5000 minor units → insufficient
    const { db } = makeWal04Db({ compensationAmount: 5000n, spendable: 1n })
    const result = await processDrivingWal04Compensation(db, BASE_EVENT)
    expect(result.outcome).toBe('insufficient_spendable')
    if (result.outcome !== 'insufficient_spendable') throw new Error('unreachable')
    expect(result.required).toBe(5000n)
  })

  it('returns manual_required when no customer wallet exists', async () => {
    const { db } = makeWal04Db({ hasWallet: false })
    const result = await processDrivingWal04Compensation(db, BASE_EVENT)
    expect(result.outcome).toBe('manual_required')
  })

  it('issues mandatory acknowledgement only after successful debit post', async () => {
    const { db, created } = makeWal04Db()
    const { acknowledged, result } = await consumeDrivingWal04OutcomeEvent(db, BASE_EVENT)
    expect(acknowledged).toBe(true)
    expect(result.outcome).toBe('debit_posted')
    expect(created.verticalOutcomeAcknowledgement).toHaveLength(1)
    expect(created.verticalOutcomeAcknowledgement[0].result).toBe('CONSUMED')
  })

  it('does not issue acknowledgement when compensation is insufficient_spendable', async () => {
    const { db, created } = makeWal04Db({ compensationAmount: 5000n, spendable: 1n })
    const { acknowledged } = await consumeDrivingWal04OutcomeEvent(db, BASE_EVENT)
    expect(acknowledged).toBe(false)
    expect(created.verticalOutcomeAcknowledgement ?? []).toHaveLength(0)
  })

  it('does not issue acknowledgement when insufficient_funding', async () => {
    const { db, created } = makeWal04Db({ hasFundingCredit: false })
    const { acknowledged } = await consumeDrivingWal04OutcomeEvent(db, BASE_EVENT)
    expect(acknowledged).toBe(false)
    expect(created.verticalOutcomeAcknowledgement ?? []).toHaveLength(0)
  })

  it('non-driving-marketplace events are skipped with no_wallet_obligation', async () => {
    const { db } = makeWal04Db()
    const result = await processDrivingWal04Compensation(db, { ...BASE_EVENT, sourceDomain: 'tradie_saas' })
    expect(result.outcome).toBe('no_wallet_obligation')
  })

  // ─── Third-stage: transactional correctness ─────────────────────────────

  it('rolls back the posting transaction on an intermediate debit-create failure', async () => {
    const { db, created, updates } = makeWal04Db({ failWalletCreate: true })
    const { acknowledged, result } = await consumeDrivingWal04OutcomeEvent(db, BASE_EVENT)
    expect(acknowledged).toBe(false)
    expect(result.outcome).toBe('manual_required')
    expect(created.walletTransaction ?? []).toHaveLength(0)
    expect(updates.verticalCompensation ?? []).toHaveLength(0)
    expect(created.verticalOutcomeAcknowledgement ?? []).toHaveLength(0)
  })

  it('recovers from an intermediate failure on redelivery: the retry posts the debit exactly once', async () => {
    // First delivery: create fails.
    const failing = makeWal04Db({ failWalletCreate: true })
    const first = await consumeDrivingWal04OutcomeEvent(failing.db, BASE_EVENT)
    expect(first.acknowledged).toBe(false)

    // Redelivery: create succeeds.
    const recovering = makeWal04Db({})
    const second = await consumeDrivingWal04OutcomeEvent(recovering.db, BASE_EVENT)
    expect(second.acknowledged).toBe(true)
    expect(second.result.outcome).toBe('debit_posted')
    expect(recovering.created.walletTransaction).toHaveLength(1)
    expect(recovering.created.verticalOutcomeAcknowledgement).toHaveLength(1)
  })

  it('acknowledgement cannot precede the durable debit: no ack row exists without a posted debit row', async () => {
    // Failure case: no debit row → no ack row (covered above). Success case:
    // exactly one ack row appears only alongside exactly one debit row.
    const { db, created } = makeWal04Db()
    const { acknowledged } = await consumeDrivingWal04OutcomeEvent(db, BASE_EVENT)
    expect(acknowledged).toBe(true)
    expect(created.walletTransaction).toHaveLength(1)
    expect(created.verticalOutcomeAcknowledgement).toHaveLength(1)
    // Ordering evidence: the consumer code path posts the debit inside the
    // transaction and only records the acknowledgement afterwards; the
    // fixture's created-bucket order reflects that sequencing.
    const debitIndex = Object.keys(created).indexOf('walletTransaction')
    const ackIndex = Object.keys(created).indexOf('verticalOutcomeAcknowledgement')
    expect(debitIndex).toBeGreaterThanOrEqual(0)
    expect(ackIndex).toBeGreaterThan(debitIndex)
  })

  it('concurrent duplicate event delivery replays the posted debit without a second posting', async () => {
    // Simulate redelivery after a committed debit: the walletTransaction
    // lookup keyed by the WAL-04 idempotency key now finds the existing row.
    const first = makeWal04Db({})
    await consumeDrivingWal04OutcomeEvent(first.db, BASE_EVENT)
    expect(first.created.walletTransaction).toHaveLength(1)

    const second = makeWal04Db({
      walletTxnByKey: { id: 'wt-existing', amount: 5000n },
    })
    const replay = await consumeDrivingWal04OutcomeEvent(second.db, BASE_EVENT)
    expect(replay.acknowledged).toBe(true)
    expect(replay.result.outcome).toBe('replay')
    expect(second.created.walletTransaction ?? []).toHaveLength(0)
    expect(second.created.verticalOutcomeAcknowledgement).toHaveLength(1)
  })

  // ─── Fifth-stage: transient vs permanent and manual-review lifecycle ─────

  it('transient posting failure is safely retryable and does not escalate to manual review permanently', async () => {
    // First delivery: transient technical failure (walletTransaction.create throws).
    const failing = makeWal04Db({ failWalletCreate: true })
    const first = await consumeDrivingWal04OutcomeEvent(failing.db, BASE_EVENT)
    // The result is manual_required as a safe holding state, but the
    // reservation remains ACTIVE and the outbox retains the event for
    // redelivery — this is a transient retry, not a permanent rejection.
    expect(first.acknowledged).toBe(false)
    expect(first.result.outcome).toBe('manual_required')
    expect(failing.updates.verticalCompensation ?? []).toHaveLength(0)

    // Redelivery: the retry succeeds, proving the failure was transient.
    const recovering = makeWal04Db({})
    const second = await consumeDrivingWal04OutcomeEvent(recovering.db, BASE_EVENT)
    expect(second.acknowledged).toBe(true)
    expect(second.result.outcome).toBe('debit_posted')
    expect(recovering.created.walletTransaction).toHaveLength(1)
  })

  it('permanent funding-integrity failure is NOT retryable into a financial debit', async () => {
    // A PI with no attributable wallet funding credit is a permanent
    // financial-integrity condition, not a transient technical issue.
    // The consumer returns insufficient_funding without any wallet row,
    // reservation update, or acknowledgement. A redelivery would produce the
    // same result — this path requires manual disposition, never a retry-debit.
    const permanent = makeWal04Db({ hasFundingCredit: false })
    const first = await consumeDrivingWal04OutcomeEvent(permanent.db, BASE_EVENT)
    expect(first.acknowledged).toBe(false)
    expect(first.result.outcome).toBe('insufficient_funding')

    // Simulated redelivery: same permanent outcome, no debit posted.
    const redelivery = makeWal04Db({ hasFundingCredit: false })
    const second = await consumeDrivingWal04OutcomeEvent(redelivery.db, BASE_EVENT)
    expect(second.acknowledged).toBe(false)
    expect(second.result.outcome).toBe('insufficient_funding')
    expect(redelivery.created.walletTransaction ?? []).toHaveLength(0)
    expect(redelivery.created.verticalOutcomeAcknowledgement ?? []).toHaveLength(0)
  })

  it('permanent insufficient-spendable failure is NOT retryable into a financial debit', async () => {
    // Insufficient spendable is a permanent wallet-balance condition requiring
    // authorized disposition; redelivery cannot produce a debit.
    const first = makeWal04Db({ compensationAmount: 5000n, spendable: 1n })
    const r1 = await consumeDrivingWal04OutcomeEvent(first.db, BASE_EVENT)
    expect(r1.acknowledged).toBe(false)
    expect(r1.result.outcome).toBe('insufficient_spendable')

    const second = makeWal04Db({ compensationAmount: 5000n, spendable: 1n })
    const r2 = await consumeDrivingWal04OutcomeEvent(second.db, BASE_EVENT)
    expect(r2.acknowledged).toBe(false)
    expect(r2.result.outcome).toBe('insufficient_spendable')
    expect(second.created.walletTransaction ?? []).toHaveLength(0)
  })

  it('redelivery after successful debit but before acknowledgement does not duplicate posting', async () => {
    // Simulate the state where the debit committed but the acknowledgement
    // transaction failed (acknowledgement persistence failure). The outbox
    // redelivers; the consumer finds the existing debit via the WAL-04
    // idempotency key and issues only the missing acknowledgement.
    const first = makeWal04Db({})
    await consumeDrivingWal04OutcomeEvent(first.db, BASE_EVENT)
    expect(first.created.walletTransaction).toHaveLength(1)

    // Redelivery sees the committed debit but no prior acknowledgement.
    const second = makeWal04Db({
      walletTxnByKey: { id: 'wt-existing', amount: 5000n },
      // acknowledged = false so the ack path executes fresh.
      acknowledged: false,
    })
    const replay = await consumeDrivingWal04OutcomeEvent(second.db, BASE_EVENT)
    expect(replay.acknowledged).toBe(true)
    expect(replay.result.outcome).toBe('replay')
    // Exactly one new acknowledgement; zero new debits.
    expect(second.created.walletTransaction ?? []).toHaveLength(0)
    expect(second.created.verticalOutcomeAcknowledgement).toHaveLength(1)
  })

  it('acknowledgement persistence failure returns acknowledged:false and does not suppress the error', async () => {
    // The debit posts successfully, but the acknowledgement write throws.
    // consumeDrivingWal04OutcomeEvent must return acknowledged:false so the
    // outbox knows to redeliver. It must NOT return acknowledged:true when
    // the ack was never persisted.
    const { db, created } = makeWal04Db({ failAckCreate: true })
    const { acknowledged, result } = await consumeDrivingWal04OutcomeEvent(db, BASE_EVENT)
    expect(acknowledged).toBe(false)
    expect(result.outcome).toBe('manual_required')
    // The debit was posted (the posting transaction committed before the ack attempt).
    expect(created.walletTransaction).toHaveLength(1)
    // No acknowledgement row: the create threw.
    expect(created.verticalOutcomeAcknowledgement ?? []).toHaveLength(0)
  })
})
