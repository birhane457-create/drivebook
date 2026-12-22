import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  claimNext: vi.fn(),
  escalate: vi.fn(),
  defer: vi.fn(),
  canonicalize: vi.fn(),
  derive: vi.fn(),
  apply: vi.fn(),
  getValidity: vi.fn(),
}))

vi.mock('@/lib/services/wallet-payment-reconciliation', () => ({
  claimNextWalletPaymentHolds: mocks.claimNext,
  escalateExhaustedWalletPaymentHolds: mocks.escalate,
  deferWalletPaymentHold: mocks.defer,
  canonicalizeWalletPaymentSnapshot: mocks.canonicalize,
  closeWalletPaymentHoldNoPaymentInTx: vi.fn(),
}))
vi.mock('@/lib/services/book-later-wallet-payment', () => ({
  BookLaterPaymentMismatchError: class BookLaterPaymentMismatchError extends Error {
    constructor(public code: string) { super(code); this.name = 'BookLaterPaymentMismatchError' }
  },
  deriveBookLaterPayment: mocks.derive,
  applyBookLaterPaymentInTx: mocks.apply,
}))
vi.mock('@/lib/services/platform-pricing', () => ({ getWalletCreditValidityMonths: mocks.getValidity }))

import { processWalletPaymentHoldBatch } from '@/lib/services/wallet-payment-hold-worker'

describe('wallet payment reconciliation worker', () => {
  const metadata = {
    type: 'wallet_credit', userId: 'user-1', providerId: 'provider-1',
    expectedTotal: '100', hours: '3', hourlyRate: '40', discountPct: '20',
    packagePlatformFee: '4', packageType: 'hours',
  }
  const session = {
    id: 'cs_test123', payment_status: 'paid', amount_total: 10000, currency: 'aud', livemode: false,
    customer: 'cus_test123', metadata, payment_intent: 'pi_test123',
  } as any
  const paymentIntent = {
    id: 'pi_test123', status: 'succeeded', amount_received: 10000, currency: 'aud', livemode: false,
    metadata: { userId: 'user-1' },
  } as any
  const hold = {
    id: 'hold-1', sourceType: 'CHECKOUT_SESSION', checkoutSessionId: 'cs_test123',
    paymentIntentId: null, userId: 'user-1', walletId: 'wallet-1', amountMinor: BigInt(10000),
    currency: 'aud', leaseToken: 'lease-1', snapshot: {
      stripeAccountScope: 'PLATFORM_DEFAULT', stripeAccountId: 'acct_platform_fixture', livemode: false,
      checkoutSessionId: 'cs_test123', paymentStatus: 'paid', amountTotal: 10000,
      currency: 'aud', customerId: 'cus_test123', metadata,
    },
  }

  beforeEach(() => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fixture')
    vi.stubEnv('STRIPE_EXPECTED_ACCOUNT_ID', 'acct_platform_fixture')
    mocks.claimNext.mockReset().mockResolvedValue([hold])
    mocks.escalate.mockReset().mockResolvedValue([])
    mocks.defer.mockReset().mockResolvedValue({ status: 'RETRY_WAIT' })
    mocks.canonicalize.mockReset().mockImplementation((value) => ({ normalized: value, canonical: JSON.stringify(value) }))
    mocks.derive.mockReset().mockReturnValue({ paymentIntentId: 'pi_test123' })
    mocks.apply.mockReset().mockResolvedValue({ exactReplay: false })
    mocks.getValidity.mockReset().mockResolvedValue(12)
  })

  afterEach(() => { vi.unstubAllEnvs() })

  function dependencies(sessionObject: any = session, intentObject: any = paymentIntent) {
    const tx = {}
    return {
      db: { $transaction: vi.fn(async (callback: (providedTx: any) => Promise<unknown>) => callback(tx)) },
      stripe: {
        accounts: { retrieveCurrent: vi.fn(async () => ({ id: 'acct_platform_fixture' })) },
        checkout: { sessions: { retrieve: vi.fn(async () => sessionObject) } },
        paymentIntents: { retrieve: vi.fn(async () => intentObject) },
      },
    }
  }

  it('resolves a held paid Checkout Session and commits financial effects with the fenced lease', async () => {
    const deps = dependencies()
    const result = await processWalletPaymentHoldBatch({ db: deps.db as any, stripe: deps.stripe as any })

    expect(result).toMatchObject({ claimed: 1, resolved: 1, retryWaiting: [], manualReview: [], staleLeases: [] })
    expect(mocks.apply).toHaveBeenCalledWith(expect.objectContaining({
      tx: expect.any(Object),
      holdLease: { id: 'hold-1', leaseToken: 'lease-1' },
    }))
    expect(deps.stripe.checkout.sessions.retrieve).toHaveBeenCalledWith('cs_test123', { expand: ['payment_intent'] })
  })

  it('keeps an unavailable PaymentIntent retryable and posts no wallet effects', async () => {
    const unpaidReferenceSession = { ...session, payment_intent: null }
    const deps = dependencies(unpaidReferenceSession)
    const result = await processWalletPaymentHoldBatch({ db: deps.db as any, stripe: deps.stripe as any })

    expect(result.retryWaiting).toEqual(['hold-1'])
    expect(mocks.defer).toHaveBeenCalledWith(expect.objectContaining({
      id: 'hold-1', leaseToken: 'lease-1', errorCode: 'PAYMENT_INTENT_UNAVAILABLE', permanent: false,
    }), deps.db)
    expect(mocks.apply).not.toHaveBeenCalled()
  })

  it('reports a stale lease when fenced deferral loses ownership', async () => {
    mocks.apply.mockRejectedValue(new Error('lease lost'))
    mocks.defer.mockResolvedValue(null)
    const deps = dependencies()
    const result = await processWalletPaymentHoldBatch({ db: deps.db as any, stripe: deps.stripe as any })

    expect(result.staleLeases).toEqual(['hold-1'])
    expect(result.retryWaiting).toEqual([])
  })

  it('escalates Stripe mode mismatches without posting wallet effects', async () => {
    mocks.defer.mockResolvedValue({ status: 'MANUAL_REVIEW', nextAttemptAt: null })
    const wrongModeIntent = { ...paymentIntent, livemode: true }
    const deps = dependencies(session, wrongModeIntent)
    const result = await processWalletPaymentHoldBatch({ db: deps.db as any, stripe: deps.stripe as any })

    expect(result.manualReview).toEqual(['hold-1'])
    expect(mocks.defer).toHaveBeenCalledWith(expect.objectContaining({
      id: 'hold-1', leaseToken: 'lease-1', errorCode: 'STRIPE_LIVEMODE_MISMATCH', permanent: true,
    }), deps.db)
    expect(mocks.apply).not.toHaveBeenCalled()
  })

  it('escalates holds recorded under a different account scope before retrieving Stripe objects', async () => {
    mocks.defer.mockResolvedValue({ status: 'MANUAL_REVIEW', nextAttemptAt: null })
    const wrongScopeHold = {
      ...hold,
      snapshot: { ...hold.snapshot, stripeAccountScope: 'CONNECTED_ACCOUNT' },
    }
    mocks.claimNext.mockResolvedValue([wrongScopeHold])
    const deps = dependencies()
    const result = await processWalletPaymentHoldBatch({ db: deps.db as any, stripe: deps.stripe as any })

    expect(result.manualReview).toEqual(['hold-1'])
    expect(deps.stripe.checkout.sessions.retrieve).not.toHaveBeenCalled()
    expect(mocks.apply).not.toHaveBeenCalled()
  })

  it('fails closed before claiming holds when the configured key belongs to another account', async () => {
    const deps = dependencies()
    deps.stripe.accounts.retrieveCurrent = vi.fn(async () => ({ id: 'acct_unexpected' }))

    await expect(processWalletPaymentHoldBatch({ db: deps.db as any, stripe: deps.stripe as any }))
      .rejects.toMatchObject({ code: 'STRIPE_ACCOUNT_ID_MISMATCH' })
    expect(mocks.escalate).not.toHaveBeenCalled()
    expect(mocks.claimNext).not.toHaveBeenCalled()
    expect(mocks.apply).not.toHaveBeenCalled()
  })

  it('surfaces newly exhausted holds for Finance/Admin alerting without retrying them', async () => {
    mocks.escalate.mockResolvedValue(['hold-exhausted'])
    mocks.claimNext.mockResolvedValue([])
    const deps = dependencies()
    const result = await processWalletPaymentHoldBatch({ db: deps.db as any, stripe: deps.stripe as any })

    expect(result).toMatchObject({ claimed: 0, manualReview: ['hold-exhausted'] })
    expect(mocks.claimNext).toHaveBeenCalledWith(deps.db, 20)
    expect(deps.stripe.checkout.sessions.retrieve).not.toHaveBeenCalled()
  })
})
