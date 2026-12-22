import { describe, expect, it, vi } from 'vitest'
import {
  assertStripeObjectLivemode,
  resolvePlatformStripeContext,
  StripeAccountScopeError,
  verifyExpectedPlatformStripeAccount,
} from '@/lib/services/stripe-account-scope'

describe('platform Stripe account scope', () => {
  it('establishes default platform account and test/live mode from the configured key prefix', () => {
    expect(resolvePlatformStripeContext({ apiKey: 'sk_test_fixture' })).toEqual({
      accountScope: 'PLATFORM_DEFAULT', livemode: false,
    })
    expect(resolvePlatformStripeContext({ apiKey: 'rk_live_fixture' })).toEqual({
      accountScope: 'PLATFORM_DEFAULT', livemode: true,
    })
  })

  it('rejects connected-account events because connected-account refunds and wallet payments are out of scope', () => {
    expect(() => resolvePlatformStripeContext({
      apiKey: 'sk_live_fixture',
      eventAccountId: 'acct_connected',
    })).toThrowError(StripeAccountScopeError)
  })

  it('fails closed when key mode is unavailable or a Stripe object mode differs', () => {
    expect(() => resolvePlatformStripeContext({ apiKey: 'unknown' })).toThrowError(StripeAccountScopeError)
    expect(() => assertStripeObjectLivemode(false, true, 'PaymentIntent')).toThrowError(StripeAccountScopeError)
    expect(() => assertStripeObjectLivemode(undefined, false, 'Checkout Session')).toThrowError(StripeAccountScopeError)
  })

  it('verifies the current account returned by the installed Stripe client and keeps mode separate', async () => {
    const retrieveCurrent = vi.fn().mockResolvedValue({ id: 'acct_drivebook_test' })
    await expect(verifyExpectedPlatformStripeAccount({
      stripe: { accounts: { retrieveCurrent } },
      apiKey: 'sk_test_fixture',
      expectedAccountId: 'acct_drivebook_test',
    })).resolves.toEqual({
      accountScope: 'PLATFORM_DEFAULT',
      accountId: 'acct_drivebook_test',
      livemode: false,
    })
    expect(retrieveCurrent).toHaveBeenCalledTimes(1)
  })

  it('rejects an unexpected account returned for the configured key', async () => {
    await expect(verifyExpectedPlatformStripeAccount({
      stripe: { accounts: { retrieveCurrent: vi.fn().mockResolvedValue({ id: 'acct_other' }) } },
      apiKey: 'sk_live_fixture',
      expectedAccountId: 'acct_drivebook_live',
    })).rejects.toMatchObject({ code: 'STRIPE_ACCOUNT_ID_MISMATCH' })
  })

  it('rejects missing expected account configuration without calling Stripe', async () => {
    const retrieveCurrent = vi.fn()
    await expect(verifyExpectedPlatformStripeAccount({
      stripe: { accounts: { retrieveCurrent } },
      apiKey: 'sk_test_fixture',
      expectedAccountId: undefined,
    })).rejects.toMatchObject({ code: 'STRIPE_EXPECTED_ACCOUNT_ID_MISSING_OR_INVALID' })
    expect(retrieveCurrent).not.toHaveBeenCalled()
  })

  it('fails closed when the current-account endpoint is unavailable', async () => {
    await expect(verifyExpectedPlatformStripeAccount({
      stripe: { accounts: { retrieveCurrent: vi.fn().mockRejectedValue(new Error('network failure')) } },
      apiKey: 'sk_test_fixture',
      expectedAccountId: 'acct_drivebook_test',
    })).rejects.toMatchObject({ code: 'STRIPE_ACCOUNT_VERIFICATION_FAILED' })
  })
})
