import Stripe from 'stripe'
import { assertStripeObjectLivemode } from '@/lib/services/stripe-account-scope'

type MockCheckoutSession = Pick<Stripe.Checkout.Session, 'id' | 'url' | 'payment_intent' | 'livemode'>

const mockSessions = new Map<string, MockCheckoutSession>()
let nextMockSessionId = 1

/**
 * Create the Stripe client used by the bulk-booking Checkout path.
 *
 * HTTP integration tests can opt into a deterministic in-process mock. HTTP
 * test mode fails closed unless that mock is enabled, and the mock is rejected
 * in production. This prevents a misconfigured local test server from falling
 * back to the real Stripe API.
 */
export function createCheckoutStripeClient(apiKey?: string): Stripe {
  const httpTestMode = process.env.DRIVEBOOK_HTTP_TEST_MODE === '1'
  const mockEnabled = process.env.DRIVEBOOK_TEST_STRIPE_MOCK === '1'

  if (mockEnabled && process.env.NODE_ENV === 'production') {
    throw new Error('The local Stripe mock is forbidden in production')
  }

  if (httpTestMode && !mockEnabled) {
    throw new Error('HTTP test mode requires the local Stripe mock; refusing outbound Stripe access')
  }

  if (mockEnabled) {
    return {
      checkout: {
        sessions: {
          create: async (_params: Stripe.Checkout.SessionCreateParams, options?: Stripe.RequestOptions) => {
            const idempotencyKey = options?.idempotencyKey
            const key = idempotencyKey ?? `unkeyed-${nextMockSessionId}`
            let session = mockSessions.get(key)
            if (!session) {
              const id = `cs_test_local_${nextMockSessionId++}`
              session = {
                id,
                url: `https://checkout.stripe.test/${id}`,
                payment_intent: null,
                livemode: false,
              }
              mockSessions.set(key, session)
            }
            return session
          },
        },
      },
    } as unknown as Stripe
  }

  if (!apiKey) throw new Error('STRIPE_SECRET_KEY is required for Checkout')
  return new Stripe(apiKey, { apiVersion: '2026-02-25.clover' })
}

/** Create a Checkout Session and reject it before any caller can use it if its mode differs. */
export async function createCheckoutSessionInExpectedMode(
  stripe: Stripe,
  params: Stripe.Checkout.SessionCreateParams,
  options: Stripe.RequestOptions | undefined,
  expectedLivemode: boolean,
): Promise<Stripe.Checkout.Session> {
  const session = await stripe.checkout.sessions.create(params, options)
  assertStripeObjectLivemode(session.livemode, expectedLivemode, 'Checkout Session')
  return session
}
