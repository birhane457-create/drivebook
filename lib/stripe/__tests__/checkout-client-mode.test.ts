import Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'
import { createCheckoutSessionInExpectedMode } from '@/lib/stripe/checkout-client'

const createStripeClient = (create: ReturnType<typeof vi.fn>) => ({
  checkout: { sessions: { create } },
}) as unknown as Stripe

const params = { mode: 'payment', line_items: [] } as unknown as Stripe.Checkout.SessionCreateParams

describe('Book Later Checkout Session mode verification', () => {
  it('returns a successfully created Session when its mode matches the configured account', async () => {
    const session = {
      id: 'cs_test_valid',
      url: 'https://checkout.stripe.test/cs_test_valid',
      payment_intent: null,
      livemode: false,
    } as Stripe.Checkout.Session
    const create = vi.fn().mockResolvedValue(session)

    await expect(createCheckoutSessionInExpectedMode(
      createStripeClient(create), params, undefined, false,
    )).resolves.toBe(session)
    expect(create).toHaveBeenCalledOnce()
  })

  it('returns a live Session when the configured account is in live mode', async () => {
    const session = {
      id: 'cs_live_valid',
      url: 'https://checkout.stripe.test/cs_live_valid',
      payment_intent: null,
      livemode: true,
    } as Stripe.Checkout.Session
    const create = vi.fn().mockResolvedValue(session)

    await expect(createCheckoutSessionInExpectedMode(
      createStripeClient(create), params, undefined, true,
    )).resolves.toBe(session)
    expect(create).toHaveBeenCalledOnce()
  })

  it('rejects a successfully created Session whose mode does not match and returns no Session', async () => {
    const create = vi.fn().mockResolvedValue({
      id: 'cs_live_mismatch',
      url: 'https://checkout.stripe.test/cs_live_mismatch',
      payment_intent: null,
      livemode: true,
    })

    await expect(createCheckoutSessionInExpectedMode(
      createStripeClient(create), params, undefined, false,
    )).rejects.toMatchObject({ code: 'STRIPE_LIVEMODE_MISMATCH' })
    expect(create).toHaveBeenCalledOnce()
  })

  it('preserves the original Stripe creation failure for the route error handler', async () => {
    const stripeError = new Error('Stripe Checkout is unavailable')
    const create = vi.fn().mockRejectedValue(stripeError)

    await expect(createCheckoutSessionInExpectedMode(
      createStripeClient(create), params, undefined, false,
    )).rejects.toBe(stripeError)
    expect(create).toHaveBeenCalledOnce()
  })
})
