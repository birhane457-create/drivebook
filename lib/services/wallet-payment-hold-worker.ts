import type Stripe from 'stripe'
import type { PrismaClient } from '@prisma/client'
import { deriveBookLaterPayment, applyBookLaterPaymentInTx, BookLaterPaymentMismatchError } from '@/lib/services/book-later-wallet-payment'
import {
  claimNextWalletPaymentHolds,
  closeWalletPaymentHoldNoPaymentInTx,
  deferWalletPaymentHold,
  canonicalizeWalletPaymentSnapshot,
  escalateExhaustedWalletPaymentHolds,
} from '@/lib/services/wallet-payment-reconciliation'
import { withSerializableRetry } from '@/lib/utils/transaction-retry'
import { getWalletCreditValidityMonths } from '@/lib/services/platform-pricing'
import {
  assertStripeObjectLivemode,
  verifyExpectedPlatformStripeAccount,
} from '@/lib/services/stripe-account-scope'

export type WalletPaymentHoldBatchResult = {
  claimed: number
  resolved: number
  manualReview: string[]
  retryWaiting: string[]
  staleLeases: string[]
}

function errorCode(error: unknown) {
  const candidate = error as { code?: unknown; name?: unknown }
  if (typeof candidate?.code === 'string' && /^[A-Z0-9_:-]{1,64}$/.test(candidate.code)) return candidate.code
  if (candidate?.name === 'BookLaterPaymentMismatchError') return 'PAYMENT_SNAPSHOT_MISMATCH'
  return 'RECONCILIATION_ATTEMPT_FAILED'
}

function isPermanent(error: unknown) {
  return error instanceof BookLaterPaymentMismatchError ||
    (error as { permanent?: unknown } | null)?.permanent === true
}

/**
 * Reconcile paid Checkout Sessions whose original webhook could not resolve a
 * PaymentIntent. External Stripe reads happen before the retryable DB tx. The
 * wallet effects and hold completion are committed together with a fenced lease.
 */
export async function processWalletPaymentHoldBatch(input: {
  db: PrismaClient | any
  stripe: Stripe | any
  limit?: number
  now?: () => Date
}): Promise<WalletPaymentHoldBatchResult> {
  const stripeContext = await verifyExpectedPlatformStripeAccount({
    stripe: input.stripe,
    apiKey: process.env.STRIPE_SECRET_KEY,
    expectedAccountId: process.env.STRIPE_EXPECTED_ACCOUNT_ID,
  })
  const exhaustedReviewIds = await escalateExhaustedWalletPaymentHolds(input.db)
  const holds = await claimNextWalletPaymentHolds(input.db, input.limit ?? 20)
  const result: WalletPaymentHoldBatchResult = {
    claimed: holds.length,
    resolved: 0,
    manualReview: exhaustedReviewIds,
    retryWaiting: [],
    staleLeases: [],
  }

  for (const hold of holds) {
    try {
      if (!hold.checkoutSessionId || hold.sourceType !== 'CHECKOUT_SESSION') {
        const error = Object.assign(new Error('Unsupported hold source'), { code: 'UNSUPPORTED_HOLD_SOURCE', permanent: true })
        throw error
      }

      const originalSnapshot = hold.snapshot as any
      if (
        originalSnapshot?.stripeAccountScope !== stripeContext.accountScope ||
        originalSnapshot?.stripeAccountId !== stripeContext.accountId ||
        originalSnapshot?.livemode !== stripeContext.livemode
      ) {
        throw Object.assign(new Error('Persisted hold Stripe account or mode does not match the configured platform account'), {
          code: 'STRIPE_ACCOUNT_OR_MODE_MISMATCH', permanent: true,
        })
      }

      let session: Stripe.Checkout.Session
      try {
        session = await input.stripe.checkout.sessions.retrieve(hold.checkoutSessionId, { expand: ['payment_intent'] })
      } catch (error) {
        throw Object.assign(new Error('Checkout Session retrieval failed'), { code: 'CHECKOUT_SESSION_UNAVAILABLE', cause: error })
      }

      if (session.id !== hold.checkoutSessionId || session.metadata?.type !== 'wallet_credit') {
        throw Object.assign(new Error('Checkout Session identity/type mismatch'), { code: 'CHECKOUT_SESSION_IDENTITY_MISMATCH', permanent: true })
      }
      assertStripeObjectLivemode(session.livemode, stripeContext.livemode, 'Checkout Session')
      const originalSessionIdentity = {
        stripeAccountScope: originalSnapshot?.stripeAccountScope,
        stripeAccountId: originalSnapshot?.stripeAccountId,
        livemode: originalSnapshot?.livemode,
        checkoutSessionId: originalSnapshot?.checkoutSessionId,
        paymentStatus: originalSnapshot?.paymentStatus,
        amountTotal: originalSnapshot?.amountTotal,
        currency: originalSnapshot?.currency,
        customerId: originalSnapshot?.customerId ?? null,
        metadata: originalSnapshot?.metadata ?? {},
      }
      const currentSessionIdentity = {
        stripeAccountScope: stripeContext.accountScope,
        stripeAccountId: stripeContext.accountId,
        livemode: session.livemode,
        checkoutSessionId: session.id,
        paymentStatus: session.payment_status,
        amountTotal: session.amount_total,
        currency: session.currency ?? null,
        customerId: typeof session.customer === 'string' ? session.customer : session.customer?.id ?? null,
        metadata: { ...(session.metadata ?? {}) },
      }
      if (canonicalizeWalletPaymentSnapshot(originalSessionIdentity).canonical !== canonicalizeWalletPaymentSnapshot(currentSessionIdentity).canonical) {
        throw Object.assign(new Error('Retrieved Checkout Session differs from the persisted immutable snapshot'), { code: 'CHECKOUT_SNAPSHOT_MISMATCH', permanent: true })
      }
      if (session.payment_status !== 'paid') {
        throw Object.assign(new Error('Previously held Checkout Session is no longer reported paid'), { code: 'CHECKOUT_PAYMENT_STATUS_MISMATCH', permanent: true })
      }
      if (session.metadata?.require_3ds_validation === 'true') {
        throw Object.assign(new Error('Delayed 3DS-required wallet checkout needs manual review'), { code: 'DELAYED_3DS_REQUIRES_REVIEW', permanent: true })
      }

      const metadataUserId = session.metadata?.userId
      if (!metadataUserId || (hold.userId && metadataUserId !== hold.userId)) {
        throw Object.assign(new Error('Checkout customer ownership metadata mismatch'), { code: 'CHECKOUT_USER_MISMATCH', permanent: true })
      }
      if (hold.amountMinor != null && BigInt(session.amount_total ?? -1) !== BigInt(hold.amountMinor)) {
        throw Object.assign(new Error('Checkout amount differs from the immutable hold'), { code: 'CHECKOUT_AMOUNT_MISMATCH', permanent: true })
      }
      if (hold.currency && String(session.currency ?? '').toLowerCase() !== String(hold.currency).toLowerCase()) {
        throw Object.assign(new Error('Checkout currency differs from the immutable hold'), { code: 'CHECKOUT_CURRENCY_MISMATCH', permanent: true })
      }

      let paymentIntent: Stripe.PaymentIntent | null = null
      if (session.payment_intent && typeof session.payment_intent === 'object') {
        paymentIntent = session.payment_intent as Stripe.PaymentIntent
      } else if (typeof session.payment_intent === 'string') {
        try {
          paymentIntent = await input.stripe.paymentIntents.retrieve(session.payment_intent)
        } catch (error) {
          throw Object.assign(new Error('PaymentIntent retrieval failed'), { code: 'PAYMENT_INTENT_UNAVAILABLE', cause: error })
        }
      }
      if (!paymentIntent) {
        throw Object.assign(new Error('Paid Checkout Session has no retrievable PaymentIntent'), { code: 'PAYMENT_INTENT_UNAVAILABLE' })
      }
      assertStripeObjectLivemode(paymentIntent.livemode, stripeContext.livemode, 'PaymentIntent')
      if (hold.paymentIntentId && hold.paymentIntentId !== paymentIntent.id) {
        throw Object.assign(new Error('PaymentIntent differs from the immutable hold'), { code: 'PAYMENT_INTENT_ID_MISMATCH', permanent: true })
      }

      const paymentSucceededAt = (input.now ?? (() => new Date()))()
      const walletCreditValidityMonths = await getWalletCreditValidityMonths()
      const payment = deriveBookLaterPayment({
        session,
        paymentIntent,
        paymentSucceededAt,
        walletCreditValidityMonths,
        expectedLivemode: stripeContext.livemode,
        providerId: session.metadata?.providerId,
      })

      await withSerializableRetry(
        () => input.db.$transaction((tx: any) => applyBookLaterPaymentInTx({
          tx,
          payment,
          holdLease: { id: hold.id, leaseToken: hold.leaseToken },
        }), {
          isolationLevel: 'Serializable',
          maxWait: 5000,
          timeout: 15000,
        }),
        { operationName: 'wallet-payment-hold-resolution' },
      )
      result.resolved += 1
    } catch (error) {
      const decision = await deferWalletPaymentHold({
        id: hold.id,
        leaseToken: hold.leaseToken,
        errorCode: errorCode(error),
        permanent: isPermanent(error),
      }, input.db)
      if (!decision) {
        result.staleLeases.push(hold.id)
      } else if (decision.status === 'MANUAL_REVIEW') {
        result.manualReview.push(hold.id)
      } else {
        result.retryWaiting.push(hold.id)
      }
    }
  }

  return result
}

/** Close a hold only through an owned lease when an operator confirms no payment. */
export async function closeHeldCheckoutWithoutPayment(input: {
  db: PrismaClient | any
  id: string
  leaseToken: string
  session: Stripe.Checkout.Session
}) {
  if (input.session.payment_status === 'paid') return false
  return input.db.$transaction((tx: any) => closeWalletPaymentHoldNoPaymentInTx({
    id: input.id,
    leaseToken: input.leaseToken,
    resolution: { checkoutSessionId: input.session.id, paymentStatus: input.session.payment_status },
  }, tx), { isolationLevel: 'Serializable' })
}
