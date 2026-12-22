import { describe, expect, it, vi } from 'vitest'
import { requireStripePaymentIntentId, StripePaymentIntentIdError } from '@/lib/services/stripe-payment-intent'
import {
  canTransitionWalletPaymentHold,
  canonicalizeWalletPaymentSnapshot,
  createOrGetWalletPaymentHold,
  escalateExhaustedWalletPaymentHolds,
  completeWalletPaymentHoldInTx,
  planWalletPaymentHoldFailure,
  WalletPaymentHoldConflictError,
  WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS,
  WALLET_PAYMENT_HOLD_RETRY_DELAYS_MS,
} from '@/lib/services/wallet-payment-reconciliation'
import { inspectWalletTopupReplay } from '@/lib/services/wallet-topup-replay'
import { calculateWalletCreditExpiry } from '@/lib/services/wallet-topup-fee'
import { AccountType, buildAccount } from '@/lib/services/ledger'

describe('wallet credit expiry calculation', () => {
  it('uses successful-payment confirmation time and clamps calendar months in UTC', () => {
    const january31 = new Date(Date.UTC(2025, 0, 31, 12, 30, 15, 250))
    const expected = new Date(Date.UTC(2025, 1, 28, 12, 30, 15, 250))
    expect(calculateWalletCreditExpiry(january31, 1)).toEqual(expected)
    expect(calculateWalletCreditExpiry(january31, 1)).toEqual(expected)

    const leapJanuary = new Date(Date.UTC(2024, 0, 31, 23, 59, 59, 999))
    expect(calculateWalletCreditExpiry(leapJanuary, 1)).toEqual(new Date(Date.UTC(2024, 1, 29, 23, 59, 59, 999)))

    const leapDay = new Date(Date.UTC(2024, 1, 29, 0, 0, 0))
    expect(calculateWalletCreditExpiry(leapDay, 12)).toEqual(new Date(Date.UTC(2025, 1, 28)))
    expect(() => calculateWalletCreditExpiry(january31, Number.MAX_SAFE_INTEGER)).toThrow()
  })
})

describe('Stripe PaymentIntent ID validation', () => {
  it('accepts a non-empty PI-shaped identifier from a verified Stripe object', () => {
    expect(requireStripePaymentIntentId('pi_test123')).toBe('pi_test123')
  })

  it.each([
    '',
    ' ',
    '\t',
    '\n',
    '\r',
    'pi_',
    'pi_test 123',
    'pi_test-123',
    'pi_test/123',
    'pi_é123',
    ' pi_test123',
    'pi_test123 ',
    'not_a_payment_intent',
    null,
    undefined,
    42,
    {},
  ])('rejects invalid value %j', (value) => {
    expect(() => requireStripePaymentIntentId(value)).toThrow(StripePaymentIntentIdError)
  })

  it('rejects overlong Stripe object identifiers', () => {
    expect(() => requireStripePaymentIntentId(`pi_${'a'.repeat(253)}`)).toThrow(StripePaymentIntentIdError)
  })
})

describe('wallet payment hold policy', () => {
  it('permits only the intended hold lifecycle transitions', () => {
    expect(canTransitionWalletPaymentHold('PENDING', 'PROCESSING')).toBe(true)
    expect(canTransitionWalletPaymentHold('PROCESSING', 'RETRY_WAIT')).toBe(true)
    expect(canTransitionWalletPaymentHold('PROCESSING', 'RESOLVED')).toBe(true)
    expect(canTransitionWalletPaymentHold('MANUAL_REVIEW', 'RETRY_WAIT')).toBe(true)
    expect(canTransitionWalletPaymentHold('RESOLVED', 'PROCESSING')).toBe(false)
    expect(canTransitionWalletPaymentHold('CLOSED_NO_PAYMENT', 'RESOLVED')).toBe(false)
  })

  it('uses the isolated eight-attempt backoff schedule', () => {
    const now = new Date('2026-12-18T00:00:00.000Z')
    const first = planWalletPaymentHoldFailure({ attemptCount: 1, permanent: false, now })
    expect(first.status).toBe('RETRY_WAIT')
    expect(first.nextAttemptAt?.getTime()).toBe(now.getTime() + WALLET_PAYMENT_HOLD_RETRY_DELAYS_MS[0])

    const exhausted = planWalletPaymentHoldFailure({
      attemptCount: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS,
      permanent: false,
      now,
    })
    expect(exhausted).toEqual({ status: 'MANUAL_REVIEW', nextAttemptAt: null })
  })

  it('escalates permanent failures immediately', () => {
    expect(planWalletPaymentHoldFailure({ attemptCount: 1, permanent: true })).toEqual({
      status: 'MANUAL_REVIEW',
      nextAttemptAt: null,
    })
  })

  it('escalates due exhausted leases exactly once for operator alerting', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    const db = {
      walletPaymentReconciliationHold: {
        findMany: vi.fn(async () => [{ id: 'hold-escalated' }, { id: 'hold-raced' }]),
        updateMany,
      },
    }

    await expect(escalateExhaustedWalletPaymentHolds(db)).resolves.toEqual(['hold-escalated'])
    expect(updateMany).toHaveBeenCalledTimes(2)
    expect(updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'hold-escalated', attemptCount: { gte: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS } },
      data: { status: 'MANUAL_REVIEW', lastErrorCode: 'AUTO_ATTEMPTS_EXHAUSTED' },
    })
  })

  it('escalates due exhausted leases exactly once for operator alerting', async () => {
    const updateMany = vi.fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    const db = {
      walletPaymentReconciliationHold: {
        findMany: vi.fn(async () => [{ id: 'hold-escalated' }, { id: 'hold-raced' }]),
        updateMany,
      },
    }

    await expect(escalateExhaustedWalletPaymentHolds(db)).resolves.toEqual(['hold-escalated'])
    expect(updateMany).toHaveBeenCalledTimes(2)
    expect(updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'hold-escalated', attemptCount: { gte: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS } },
      data: { status: 'MANUAL_REVIEW', lastErrorCode: 'AUTO_ATTEMPTS_EXHAUSTED' },
    })
  })
})

describe('wallet payment hold identity and JSON snapshots', () => {
  const baseInput = {
    sourceType: 'CHECKOUT_SESSION' as const,
    sourceId: 'cs_test123',
    checkoutSessionId: 'cs_test123',
    paymentIntentId: 'pi_test123',
    userId: 'user-1',
    walletId: 'wallet-1',
    amountMinor: BigInt(10500),
    currency: 'aud',
    reason: 'MISSING_TRANSACTION_ID',
    snapshot: { amount: 105, nested: { b: 2, a: 1 } },
  }

  it('canonicalizes key order while retaining JSON values', () => {
    const left = canonicalizeWalletPaymentSnapshot({ amount: 105, nested: { b: 2, a: 1 } })
    const right = canonicalizeWalletPaymentSnapshot({ nested: { a: 1, b: 2 }, amount: 105 })
    expect(left.canonical).toBe(right.canonical)
  })

  it.each([
    { nested: undefined },
    { nested: () => 'not json' },
    { nested: BigInt(1) },
    { nested: Number.NaN },
    { nested: Number.POSITIVE_INFINITY },
    { nested: Symbol('not json') },
    { nested: new Date() },
  ])('rejects non-JSON-safe snapshots before persistence', (snapshot) => {
    expect(() => canonicalizeWalletPaymentSnapshot(snapshot)).toThrow()
  })

  it('rejects cycles, sparse arrays, symbols, accessors and non-enumerable properties', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const sparse = new Array(2)
    const withHidden = {}
    Object.defineProperty(withHidden, 'secret', { value: 'hidden', enumerable: false })
    const withGetter = Object.defineProperty({}, 'value', { enumerable: true, get: () => 'unsafe' })
    const withSymbol = { [Symbol('hidden')]: 'unsafe' }

    for (const value of [cyclic, { sparse }, withHidden, withGetter, withSymbol]) {
      expect(() => canonicalizeWalletPaymentSnapshot(value)).toThrow()
    }
  })

  it('validates resolution metadata before attempting to persist it', async () => {
    const updateMany = vi.fn()
    await expect(completeWalletPaymentHoldInTx({
      id: 'hold-1',
      leaseToken: 'lease-1',
      resolution: { invalid: undefined },
    }, { walletPaymentReconciliationHold: { updateMany } })).rejects.toThrow(/non-JSON/)
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('requires the current lease token and a not-yet-expired lease to complete a hold', async () => {
    const updateMany = vi.fn(async () => ({ count: 0 }))
    const tx = { walletPaymentReconciliationHold: { updateMany } }

    await expect(completeWalletPaymentHoldInTx({
      id: 'hold-1', leaseToken: 'stale-lease-token',
    }, tx)).resolves.toBe(false)

    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'hold-1',
        status: 'PROCESSING',
        leaseToken: 'stale-lease-token',
        leaseExpiresAt: { gt: expect.any(Date) },
      }),
      data: expect.objectContaining({ status: 'RESOLVED' }),
    }))
  })

  it('requires Checkout Session source identity to be canonical', async () => {
    const createMany = vi.fn()
    const db = { walletPaymentReconciliationHold: { createMany } }
    await expect(createOrGetWalletPaymentHold({ ...baseInput, sourceId: 'different-source' }, db)).rejects.toThrow(
      /canonical source ID/,
    )
    await expect(createOrGetWalletPaymentHold({
      ...baseInput,
      sourceId: ' cs_test123',
      checkoutSessionId: ' cs_test123',
    }, db)).rejects.toThrow(/required/)
    expect(createMany).not.toHaveBeenCalled()
  })

  it('accepts an exact existing hold but rejects a changed reason or snapshot', async () => {
    const existing = { ...baseInput, id: 'hold-1', snapshot: { nested: { a: 1, b: 2 }, amount: 105 } }
    const db = {
      walletPaymentReconciliationHold: {
        createMany: vi.fn(async () => ({ count: 0 })),
        findUnique: vi.fn(async () => existing),
      },
    }

    await expect(createOrGetWalletPaymentHold({ ...baseInput, snapshot: { nested: { a: 1, b: 2 }, amount: 105 } }, db))
      .resolves.toMatchObject({ id: 'hold-1' })
    await expect(createOrGetWalletPaymentHold({ ...baseInput, reason: 'DIFFERENT_REASON' }, db))
      .rejects.toBeInstanceOf(WalletPaymentHoldConflictError)
    await expect(createOrGetWalletPaymentHold({ ...baseInput, snapshot: { ...baseInput.snapshot, amount: 106 } }, db))
      .rejects.toBeInstanceOf(WalletPaymentHoldConflictError)
  })
})

describe('wallet top-up duplicate inspection', () => {
  const paymentIntentId = 'pi_topup123'
  const creditId = 'wallet-credit-row'
  const expected = { topupAmount: 100, platformFee: 5, chargeAmount: 105, feePercent: 5, hasFeeSplit: true }
  const credit = {
    id: creditId,
    walletId: 'wallet-1',
    amount: 100,
    type: 'CREDIT',
    status: 'CONFIRMED',
    expiresAt: calculateWalletCreditExpiry(new Date(1_800_000_000_000), 12),
    metadata: {
      type: 'wallet_topup', verifiedAmount: true, stripePaymentIntentId: paymentIntentId,
      topupAmount: 100, platformFee: 5, chargeAmount: 105, feePercent: 5,
      paymentSucceededAt: new Date(1_800_000_000_000).toISOString(), walletCreditValidityMonths: 12,
    },
  }
  const fee = {
    id: 'wallet-fee-row', walletId: 'wallet-1', amount: 5, type: 'PLATFORM_FEE', status: 'CONFIRMED',
    metadata: {
      platformFeeForPiId: paymentIntentId, type: 'wallet_topup_fee', topupWalletTxId: creditId, creditAmount: 100,
      chargeAmount: 105, feePercent: 5, nonRefundable: true,
    },
  }
  const ledger = {
    amount: 100,
    entryType: 'GENERAL',
    debitAccount: buildAccount(AccountType.STRIPE_CLEARING),
    creditAccount: buildAccount(AccountType.CLIENT_WALLET, 'user-1'),
    transactionId: creditId,
    walletTransactionId: null,
    bookingId: null,
    pdaBookingId: null,
    pdaRefundId: null,
    customerId: null,
    providerId: null,
    payoutId: null,
    userId: 'user-1',
    currency: 'aud',
    status: 'POSTED',
    metadata: { type: 'wallet_credit', stripePaymentIntentId: paymentIntentId },
  }

  const collectionEntry = {
    type: 'PAYMENT_COLLECTED',
    amount: 105,
    referenceId: creditId,
    referenceType: 'TRANSACTION',
    metadata: { stripePaymentIntentId: paymentIntentId, walletTransactionId: creditId },
  }

  function fakeDb(rows = [credit], fees = [fee], ledgerRow: any = ledger, collectedEntries = [collectionEntry]) {
    return {
      clientWallet: {
        findUnique: vi.fn(async () => ({ userId: 'user-1' })),
      },
      walletTransaction: {
        findMany: vi.fn(async ({ where }: any) => where.type === 'CREDIT' ? rows : fees),
      },
      financialLedger: { findUnique: vi.fn(async () => ledgerRow) },
      ledgerEntry: { findMany: vi.fn(async () => collectedEntries) },
    }
  }

  const replayInput = {
    walletId: 'wallet-1', userId: 'user-1', paymentIntentId,
    paymentIntentCurrency: 'aud', transactionId: creditId, expected,
  }

  it('acknowledges only a complete exact credit, fee and ledger replay', async () => {
    await expect(inspectWalletTopupReplay({ db: fakeDb(), ...replayInput })).resolves.toMatchObject({ kind: 'EXACT' })
  })

  it('rejects a confirmed credit when any expected financial effect is missing or mismatched', async () => {
    await expect(inspectWalletTopupReplay({ db: fakeDb([credit], [fee], null), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'WALLET_CREDIT_LEDGER_MISMATCH' })
    await expect(inspectWalletTopupReplay({ db: fakeDb([credit], [], ledger), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'PLATFORM_FEE_COUNT_MISMATCH' })
    await expect(inspectWalletTopupReplay({ db: fakeDb([credit], [fee], ledger, []), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'PLATFORM_COLLECTION_LEDGER_MISMATCH' })
    await expect(inspectWalletTopupReplay({ db: fakeDb([{ ...credit, walletId: 'wallet-2' }], [fee], ledger), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'CREDIT_WALLET_OR_TYPE_MISMATCH' })
  })

  it('rejects wrong credit amount and expiry even when other replay effects match', async () => {
    await expect(inspectWalletTopupReplay({
      db: fakeDb([{ ...credit, amount: 99 }], [fee], ledger), ...replayInput,
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'CREDIT_AMOUNT_MISMATCH' })
    await expect(inspectWalletTopupReplay({
      db: fakeDb([{ ...credit, expiresAt: new Date(credit.expiresAt.getTime() + 1000) }], [fee], ledger), ...replayInput,
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'CREDIT_EXPIRY_SNAPSHOT_MISMATCH' })
  })

  it('rejects a fee with the right source key but incorrect amount or financial data', async () => {
    await expect(inspectWalletTopupReplay({
      db: fakeDb([credit], [{ ...fee, amount: 4.99 }], ledger), ...replayInput,
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'PLATFORM_FEE_MISMATCH' })
    await expect(inspectWalletTopupReplay({
      db: fakeDb([credit], [{ ...fee, metadata: { ...fee.metadata, topupWalletTxId: 'other-credit' } }], ledger), ...replayInput,
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'PLATFORM_FEE_MISMATCH' })
  })

  it('rejects a ledger row with the right idempotency key but wrong type, direction or reference', async () => {
    await expect(inspectWalletTopupReplay({
      db: fakeDb([credit], [fee], { ...ledger, entryType: 'REFUND' }), ...replayInput,
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'WALLET_CREDIT_LEDGER_MISMATCH' })
    await expect(inspectWalletTopupReplay({
      db: fakeDb([credit], [fee], { ...ledger, debitAccount: 'OTHER' }), ...replayInput,
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'WALLET_CREDIT_LEDGER_MISMATCH' })
    await expect(inspectWalletTopupReplay({
      db: fakeDb([credit], [fee], { ...ledger, transactionId: 'other-credit' }), ...replayInput,
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'WALLET_CREDIT_LEDGER_MISMATCH' })
  })

  it('rejects an otherwise exact replay when the wallet is owned by another user', async () => {
    const db = fakeDb()
    db.clientWallet.findUnique = vi.fn(async () => ({ userId: 'user-2' }))
    await expect(inspectWalletTopupReplay({ db, ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'WALLET_OWNER_MISMATCH' })
  })

  it('does not treat an orphan fee or ledger row as a new top-up', async () => {
    await expect(inspectWalletTopupReplay({ db: fakeDb([], [fee], null), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'FINANCIAL_EFFECT_WITHOUT_CREDIT' })
    await expect(inspectWalletTopupReplay({ db: fakeDb([], [], ledger), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'FINANCIAL_EFFECT_WITHOUT_CREDIT' })
  })

  it('rejects a pending credit that already has posted financial effects', async () => {
    const pending = { ...credit, status: 'PENDING', metadata: { ...credit.metadata } }
    await expect(inspectWalletTopupReplay({ db: fakeDb([pending], [], ledger), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'PENDING_CREDIT_HAS_POSTED_EFFECTS' })
    await expect(inspectWalletTopupReplay({ db: fakeDb([pending], [fee], null, []), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'PENDING_CREDIT_HAS_POSTED_EFFECTS' })
    await expect(inspectWalletTopupReplay({ db: fakeDb([pending], [], null, [collectionEntry]), ...replayInput }))
      .resolves.toMatchObject({ kind: 'MISMATCH', code: 'PENDING_CREDIT_HAS_POSTED_EFFECTS' })
  })

  it('does not accept an exact-looking pending credit when the collection entry is already present', async () => {
    const pending = { ...credit, status: 'PENDING', metadata: { ...credit.metadata } }
    const db = fakeDb([pending], [], null, [collectionEntry])
    await expect(inspectWalletTopupReplay({ db, ...replayInput })).resolves.toMatchObject({
      kind: 'MISMATCH', code: 'PENDING_CREDIT_HAS_POSTED_EFFECTS',
    })
  })
})
