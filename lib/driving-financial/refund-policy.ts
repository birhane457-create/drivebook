/**
 * Driving Marketplace vertical refund policy (ARCH-001 boundary).
 *
 * The core persists and concurrency-protects the compensation reservation; it
 * never decides compensation eligibility or amount. This module is the vertical
 * authorization source for driving refunds: the compensation spec is the
 * wallet-side obligation owed when a card refund returns value that the
 * learner wallet still holds from the same PaymentIntent's funding credits.
 */

export const DRIVING_REFUND_POLICY_VERSION = 'driving-refund-policy-1'

export type DrivingCompensationSpec = {
  owningResourceType: 'driving_wallet_funding'
  owningResourceId: string
  amountMinorUnits: bigint
  verticalPolicyVersion: string
} | null

export function computeDrivingCompensationSpec(input: {
  paymentIntentId: string
  refundMinorUnits: bigint
  walletFundingAvailableMinorUnits: bigint | null
}): DrivingCompensationSpec {
  if (input.walletFundingAvailableMinorUnits === null) return null
  const capped = input.refundMinorUnits < input.walletFundingAvailableMinorUnits
    ? input.refundMinorUnits
    : input.walletFundingAvailableMinorUnits
  if (capped <= 0n) return null
  return {
    owningResourceType: 'driving_wallet_funding',
    owningResourceId: input.paymentIntentId,
    amountMinorUnits: capped,
    verticalPolicyVersion: DRIVING_REFUND_POLICY_VERSION,
  }
}

export function buildStripeProcessorScope(input: {
  platformAccount?: string | null
  connectedAccount?: string | null
  environment?: string | null
}): {
  processorScopeKey: string
  processor: string
  platformAccount: string
  connectedAccount: string | null
  environment: 'TEST' | 'LIVE'
  adapterId: string
  adapterVersion: string
} {
  const processor = 'stripe'
  const platformAccount = input.platformAccount ?? process.env.STRIPE_PLATFORM_ACCOUNT_ID ?? 'platform'
  const connectedAccount = input.connectedAccount ?? null
  const environment = (input.environment ?? process.env.STRIPE_MODE ?? 'LIVE') === 'TEST' ? 'TEST' : 'LIVE'
  return {
    processorScopeKey: [processor, platformAccount, connectedAccount ?? 'platform', environment, 'stripe-adapter', '2026-02-25.clover'].join('|'),
    processor,
    platformAccount,
    connectedAccount,
    environment,
    adapterId: 'stripe-adapter',
    adapterVersion: '2026-02-25.clover',
  }
}
