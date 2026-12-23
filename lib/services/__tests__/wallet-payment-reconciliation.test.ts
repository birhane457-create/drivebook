import { describe, expect, it, vi } from 'vitest'
import {
  WalletPaymentHoldConflictError,
  canonicalizeWalletPaymentSnapshot,
  claimWalletPaymentHold,
  completeWalletPaymentHoldInTx,
  createOrGetWalletPaymentHold,
  deferWalletPaymentHold,
  planWalletPaymentHoldFailure,
} from '../wallet-payment-reconciliation'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

const input = {
  sourceType: 'CHECKOUT_SESSION' as const,
  sourceId: 'cs_test_123', checkoutSessionId: 'cs_test_123', paymentIntentId: 'pi_test123',
  userId: 'customer-1', amountMinor: 8500n, currency: 'aud', reason: 'webhook_reconciliation',
  snapshot: { livemode: false, metadata: { userId: 'customer-1', type: 'wallet_credit' } },
}

function holdModel(overrides: Record<string, unknown> = {}) {
  return {
    createMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), ...overrides,
  }
}

describe('wallet payment reconciliation', () => {
  it('canonicalizes object key order and rejects non-JSON snapshot values', () => {
    const first = canonicalizeWalletPaymentSnapshot({ b: 2, a: { y: 2, x: 1 } })
    const second = canonicalizeWalletPaymentSnapshot({ a: { x: 1, y: 2 }, b: 2 })
    expect(first.canonical).toBe(second.canonical)
    expect(() => canonicalizeWalletPaymentSnapshot({ amount: Number.NaN })).toThrow('finite')
  })

  it('returns one newly created immutable hold', async () => {
    const record = { id: 'hold-1', ...input }
    const model = holdModel({
      createMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn().mockResolvedValue(record),
    })
    await expect(createOrGetWalletPaymentHold(input, { walletPaymentReconciliationHold: model })).resolves.toEqual(record)
    expect(model.createMany.mock.calls[0][0].skipDuplicates).toBe(true)
    expect(model.createMany.mock.calls[0][0].data[0].status).toBe('PENDING')
  })

  it('accepts an exact duplicate source and rejects changed immutable payment details', async () => {
    const record = { id: 'hold-existing', ...input }
    const model = holdModel({
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
      findUnique: vi.fn().mockResolvedValue(record),
    })
    const db = { walletPaymentReconciliationHold: model }
    await expect(createOrGetWalletPaymentHold(input, db)).resolves.toEqual(record)
    await expect(createOrGetWalletPaymentHold({ ...input, snapshot: { ...input.snapshot, amount: 9000 } }, db))
      .rejects.toBeInstanceOf(WalletPaymentHoldConflictError)
  })

  it('claims a fenced processing lease with a fresh token', async () => {
    const record: Record<string, unknown> = { id: 'hold-1', status: 'PENDING', attemptCount: 1 }
    const model = holdModel({
      updateMany: vi.fn().mockImplementation(async (query: any) => {
        if (query.data.status === 'PROCESSING') {
          record.status = 'PROCESSING'
          record.leaseToken = query.data.leaseToken
        }
        return { count: 1 }
      }),
      findUnique: vi.fn().mockImplementation(async () => record),
    })
    const claimed = await claimWalletPaymentHold('hold-1', { walletPaymentReconciliationHold: model })
    expect(claimed?.status).toBe('PROCESSING')
    expect(claimed?.leaseToken).toEqual(expect.any(String))
    expect(model.updateMany).toHaveBeenCalledTimes(2)
  })

  it('only resolves a hold when the current unexpired lease token matches', async () => {
    const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    const tx = { walletPaymentReconciliationHold: { updateMany } }
    const lease = { id: 'hold-1', leaseToken: 'lease-current', resolution: { paymentIntentId: 'pi_test123' } }
    await expect(completeWalletPaymentHoldInTx(lease, tx)).resolves.toBe(true)
    await expect(completeWalletPaymentHoldInTx({ ...lease, leaseToken: 'lease-stale' }, tx)).resolves.toBe(false)
    expect(updateMany.mock.calls[0][0].where).toMatchObject({
      id: 'hold-1', status: 'PROCESSING', leaseToken: 'lease-current',
    })
  })

  it('moves transient failures to retry and permanent/exhausted failures to manual review', () => {
    const now = new Date('2026-12-23T00:00:00.000Z')
    expect(planWalletPaymentHoldFailure({ attemptCount: 1, permanent: false, now })).toEqual({
      status: 'RETRY_WAIT', nextAttemptAt: new Date(now.getTime() + 5 * 60_000),
    })
    expect(planWalletPaymentHoldFailure({ attemptCount: 8, permanent: false, now })).toEqual({ status: 'MANUAL_REVIEW', nextAttemptAt: null })
    expect(planWalletPaymentHoldFailure({ attemptCount: 1, permanent: true, now }).status).toBe('MANUAL_REVIEW')
  })

  it('defers only while the worker still owns an unexpired lease', async () => {
    const model = holdModel({
      findFirst: vi.fn().mockResolvedValue({ attemptCount: 1 }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    })
    const result = await deferWalletPaymentHold({
      id: 'hold-1', leaseToken: 'stale-token', errorCode: 'STRIPE_UNAVAILABLE',
    }, { walletPaymentReconciliationHold: model })
    expect(result).toBeNull()
    expect(model.updateMany).toHaveBeenCalledOnce()
  })
})
