/**
 * Validation for PaymentIntent identifiers used as financial idempotency keys.
 * Callers must pass an ID obtained from a verified Stripe webhook object or a
 * successful Stripe SDK response; this function validates shape, not origin.
 */

export class StripePaymentIntentIdError extends Error {
  readonly code = 'INVALID_PAYMENT_INTENT_ID'

  constructor() {
    super('A valid Stripe PaymentIntent ID is required')
    this.name = 'StripePaymentIntentIdError'
  }
}

export type StripePaymentIntentId = string & { readonly __stripePaymentIntentId: unique symbol }

export function requireStripePaymentIntentId(value: unknown): StripePaymentIntentId {
  if (
    typeof value !== 'string' ||
    !/^pi_[A-Za-z0-9]+$/.test(value) ||
    value.length > 255
  ) {
    throw new StripePaymentIntentIdError()
  }

  return value as StripePaymentIntentId
}
