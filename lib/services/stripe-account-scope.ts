export const PLATFORM_STRIPE_ACCOUNT_SCOPE = 'PLATFORM_DEFAULT' as const

export type PlatformStripeContext = {
  accountScope: typeof PLATFORM_STRIPE_ACCOUNT_SCOPE
  livemode: boolean
}

export type VerifiedPlatformStripeContext = PlatformStripeContext & {
  accountId: string
}

type StripeAccountIdentityClient = {
  accounts: {
    retrieveCurrent(): Promise<{ id?: unknown }>
  }
}

export class StripeAccountScopeError extends Error {
  readonly permanent = true
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'StripeAccountScopeError'
    this.code = code
  }
}

/**
 * M3 currently supports only the account that owns STRIPE_SECRET_KEY. Connect
 * account events and objects require a separately approved implementation.
 * The API-key prefix establishes test/live mode without exposing the key.
 */
export function resolvePlatformStripeContext(input: {
  apiKey?: string | null
  eventAccountId?: string | null
}): PlatformStripeContext {
  if (input.eventAccountId != null) {
    throw new StripeAccountScopeError(
      'UNSUPPORTED_STRIPE_ACCOUNT_SCOPE',
      'Connected-account Stripe events are not supported by wallet payment processing',
    )
  }

  const match = typeof input.apiKey === 'string'
    ? /^(?:sk|rk)_(test|live)_/.exec(input.apiKey)
    : null
  if (!match) {
    throw new StripeAccountScopeError(
      'STRIPE_MODE_UNVERIFIABLE',
      'Stripe API key mode cannot be established',
    )
  }

  return {
    accountScope: PLATFORM_STRIPE_ACCOUNT_SCOPE,
    livemode: match[1] === 'live',
  }
}

/**
 * Verify that STRIPE_SECRET_KEY authenticates as the explicitly configured
 * platform account. Account identity is checked through Stripe's current
 * account endpoint; key-prefix mode validation remains an independent check.
 */
export async function verifyExpectedPlatformStripeAccount(input: {
  stripe: StripeAccountIdentityClient
  apiKey?: string | null
  expectedAccountId?: string | null
}): Promise<VerifiedPlatformStripeContext> {
  const context = resolvePlatformStripeContext({ apiKey: input.apiKey })
  const expectedAccountId = input.expectedAccountId?.trim()
  if (!expectedAccountId || !/^acct_[A-Za-z0-9_]+$/.test(expectedAccountId)) {
    throw new StripeAccountScopeError(
      'STRIPE_EXPECTED_ACCOUNT_ID_MISSING_OR_INVALID',
      'STRIPE_EXPECTED_ACCOUNT_ID is required and must be a Stripe account ID',
    )
  }

  let account: { id?: unknown }
  try {
    account = await input.stripe.accounts.retrieveCurrent()
  } catch {
    throw new StripeAccountScopeError(
      'STRIPE_ACCOUNT_VERIFICATION_FAILED',
      'Stripe platform account identity could not be verified',
    )
  }

  if (account?.id !== expectedAccountId) {
    throw new StripeAccountScopeError(
      'STRIPE_ACCOUNT_ID_MISMATCH',
      'Configured Stripe API key does not belong to the expected platform account',
    )
  }

  return { ...context, accountId: expectedAccountId }
}

export function assertStripeObjectLivemode(
  actualLivemode: unknown,
  expectedLivemode: boolean,
  objectName: string,
) {
  if (typeof actualLivemode !== 'boolean' || actualLivemode !== expectedLivemode) {
    throw new StripeAccountScopeError(
      'STRIPE_LIVEMODE_MISMATCH',
      `${objectName} Stripe mode does not match the configured platform account`,
    )
  }
}
