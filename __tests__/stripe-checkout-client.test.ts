import http from 'node:http'
import https from 'node:https'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCheckoutStripeClient } from '@/lib/stripe/checkout-client'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('createCheckoutStripeClient', () => {
  it('returns the same local checkout session for an idempotent retry without making network requests', async () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('DRIVEBOOK_HTTP_TEST_MODE', '1')
    vi.stubEnv('DRIVEBOOK_TEST_STRIPE_MOCK', '1')

    const httpRequest = vi.spyOn(http, 'request')
    const httpsRequest = vi.spyOn(https, 'request')
    const fetch = vi.spyOn(globalThis, 'fetch')
    const stripe = createCheckoutStripeClient()

    const options = { idempotencyKey: 'book-later-test-retry' }
    const first = await stripe.checkout.sessions.create({ mode: 'payment' }, options)
    const retry = await stripe.checkout.sessions.create({ mode: 'payment' }, options)

    expect(first.id).toBe(retry.id)
    expect(first.url).toBe(retry.url)
    expect(first.url).toMatch(/^https:\/\/checkout\.stripe\.test\//)
    expect(httpRequest).not.toHaveBeenCalled()
    expect(httpsRequest).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fails closed in HTTP test mode when the mock is not enabled', () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('DRIVEBOOK_HTTP_TEST_MODE', '1')
    vi.stubEnv('DRIVEBOOK_TEST_STRIPE_MOCK', '0')

    expect(() => createCheckoutStripeClient('sk_test_dummy')).toThrow(/refusing outbound Stripe access/)
  })

  it('forbids enabling the local mock in production', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('DRIVEBOOK_HTTP_TEST_MODE', '1')
    vi.stubEnv('DRIVEBOOK_TEST_STRIPE_MOCK', '1')

    expect(() => createCheckoutStripeClient('sk_test_dummy')).toThrow(/forbidden in production/)
  })
})
