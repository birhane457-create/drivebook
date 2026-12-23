import type Stripe from 'stripe'
import { AccountType, buildAccount } from '@/lib/services/ledger'
import { recordWalletCredit } from '@/lib/services/ledger-operations'
import { calculateWalletCreditExpiry, readWalletCreditExpirySnapshot } from '@/lib/services/wallet-topup-fee'
import { requireStripePaymentIntentId } from '@/lib/services/stripe-payment-intent'
import { assertStripeObjectLivemode } from '@/lib/services/stripe-account-scope'
import { completeWalletPaymentHoldInTx } from '@/lib/services/wallet-payment-reconciliation'

export class BookLaterPaymentMismatchError extends Error {
  constructor(public readonly code: string) {
    super(`Book Later payment requires reconciliation: ${code}`)
    this.name = 'BookLaterPaymentMismatchError'
  }
}

function cents(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number * 100) : null
}

function roundMoney(value: number) {
  return Number(value.toFixed(2))
}

export type BookLaterPaymentSnapshot = {
  session: Stripe.Checkout.Session
  paymentIntent: Stripe.PaymentIntent
  paymentSucceededAt: Date
  walletCreditValidityMonths: number
  expectedLivemode: boolean
  providerId?: string | null
}

export function deriveBookLaterPayment(input: BookLaterPaymentSnapshot) {
  const { session, paymentIntent } = input
  const metadata = session.metadata ?? {}
  assertStripeObjectLivemode(session.livemode, input.expectedLivemode, 'Checkout Session')
  assertStripeObjectLivemode(paymentIntent.livemode, input.expectedLivemode, 'PaymentIntent')
  const paymentIntentId = requireStripePaymentIntentId(paymentIntent.id)
  const userId = typeof metadata.userId === 'string' ? metadata.userId.trim() : ''
  const sessionPaymentIntentId = typeof session.payment_intent === 'string'
    ? session.payment_intent
    : session.payment_intent?.id
  const amountTotal = session.amount_total
  const amountPaid = amountTotal == null ? NaN : amountTotal / 100
  const expectedTotal = Number(metadata.expectedTotal)

  if (session.payment_status !== 'paid' || !Number.isSafeInteger(amountTotal) || amountTotal! <= 0) {
    throw new BookLaterPaymentMismatchError('CHECKOUT_NOT_PAID_OR_AMOUNT_INVALID')
  }
  if (String(session.currency ?? '').toLowerCase() !== 'aud') {
    throw new BookLaterPaymentMismatchError('CHECKOUT_CURRENCY_UNSUPPORTED')
  }
  if (!userId || metadata.type !== 'wallet_credit') {
    throw new BookLaterPaymentMismatchError('CHECKOUT_CUSTOMER_OR_TYPE_MISSING')
  }
  if (typeof session.id !== 'string' || !session.id.trim() || (sessionPaymentIntentId && sessionPaymentIntentId !== paymentIntentId)) {
    throw new BookLaterPaymentMismatchError('CHECKOUT_PAYMENT_INTENT_IDENTITY_MISMATCH')
  }
  const providerId = typeof input.providerId === 'string' && input.providerId.trim()
    ? input.providerId.trim()
    : typeof metadata.providerId === 'string' ? metadata.providerId.trim() : ''
  if (!providerId) throw new BookLaterPaymentMismatchError('CHECKOUT_PROVIDER_IDENTITY_MISSING')
  if (!Number.isFinite(expectedTotal) || expectedTotal <= 0 || cents(expectedTotal) !== amountTotal) {
    throw new BookLaterPaymentMismatchError('CHECKOUT_EXPECTED_TOTAL_MISMATCH')
  }
  if (
    paymentIntent.status !== 'succeeded' ||
    paymentIntent.amount_received !== amountTotal ||
    paymentIntent.currency.toLowerCase() !== String(session.currency ?? '').toLowerCase()
  ) {
    throw new BookLaterPaymentMismatchError('PAYMENT_INTENT_SETTLEMENT_MISMATCH')
  }
  if (paymentIntent.metadata?.userId && paymentIntent.metadata.userId !== userId) {
    throw new BookLaterPaymentMismatchError('PAYMENT_INTENT_USER_MISMATCH')
  }
  if (paymentIntent.metadata?.checkoutSessionId && paymentIntent.metadata.checkoutSessionId !== session.id) {
    throw new BookLaterPaymentMismatchError('PAYMENT_INTENT_CHECKOUT_SESSION_MISMATCH')
  }
  if (!Number.isInteger(input.walletCreditValidityMonths) || input.walletCreditValidityMonths < 1) {
    throw new BookLaterPaymentMismatchError('INVALID_WALLET_CREDIT_VALIDITY')
  }
  if (!Number.isFinite(input.paymentSucceededAt.getTime())) {
    throw new BookLaterPaymentMismatchError('INVALID_PAYMENT_SUCCESS_TIME')
  }

  const hours = Number(metadata.hours)
  const hourlyRate = Number(metadata.hourlyRate)
  const discountPct = Number(metadata.discountPct)
  const sealedFee = Number(metadata.packagePlatformFee)
  const packageType = typeof metadata.packageType === 'string' ? metadata.packageType.trim() : ''
  if (
    !Number.isSafeInteger(hours) || hours < 1 ||
    !Number.isFinite(hourlyRate) || hourlyRate <= 0 ||
    !Number.isFinite(discountPct) || discountPct < 0 || discountPct > 100 ||
    !Number.isFinite(sealedFee) || sealedFee < 0 || !packageType
  ) {
    throw new BookLaterPaymentMismatchError('INVALID_CHECKOUT_PACKAGE_SNAPSHOT')
  }
  const packageFaceValue = roundMoney(hours * hourlyRate)
  const drivebookPromotion = roundMoney(packageFaceValue - amountPaid)
  const packagePlatformFee = roundMoney(sealedFee)

  if (
    !Number.isFinite(packageFaceValue) || packageFaceValue <= 0 ||
    !Number.isFinite(drivebookPromotion) || drivebookPromotion < 0 ||
    !Number.isFinite(packagePlatformFee) || packagePlatformFee < 0 || packagePlatformFee > amountPaid
  ) {
    throw new BookLaterPaymentMismatchError('INVALID_PACKAGE_ECONOMICS')
  }

  return {
    sessionId: session.id,
    paymentIntentId: String(paymentIntentId),
    paymentIntentCurrency: paymentIntent.currency.toLowerCase(),
    userId,
    providerId,
    packageType,
    hours,
    hourlyRate,
    discountPct,
    amountPaid,
    packageFaceValue,
    drivebookPromotion,
    packagePlatformFee,
    paymentSucceededAt: input.paymentSucceededAt,
    walletCreditValidityMonths: input.walletCreditValidityMonths,
    expiresAt: calculateWalletCreditExpiry(input.paymentSucceededAt, input.walletCreditValidityMonths),
  }
}

export type BookLaterReplayResult =
  | { kind: 'NONE' }
  | { kind: 'EXACT'; walletTransaction: any }
  | { kind: 'MISMATCH'; code: string }

/** Compare every Book Later financial effect before acknowledging a source replay. */
export async function inspectBookLaterPaymentReplay(tx: any, expected: ReturnType<typeof deriveBookLaterPayment>): Promise<BookLaterReplayResult> {
  const [wallet, creditsBySession, creditsByIntent, subsidiesBySession, subsidiesByIntent, feesBySession, feesByIntent, ledger] = await Promise.all([
    tx.clientWallet.findUnique({ where: { userId: expected.userId }, select: { id: true, userId: true } }),
    tx.walletTransaction.findMany({ where: { type: 'CREDIT', metadata: { path: ['stripeCheckoutSessionId'], equals: expected.sessionId } } }),
    tx.walletTransaction.findMany({ where: { type: 'CREDIT', metadata: { path: ['stripePaymentIntentId'], equals: expected.paymentIntentId } } }),
    tx.walletTransaction.findMany({ where: { type: 'PLATFORM_SUBSIDY', metadata: { path: ['stripeCheckoutSessionId'], equals: expected.sessionId } } }),
    tx.walletTransaction.findMany({ where: { type: 'PLATFORM_SUBSIDY', metadata: { path: ['stripePaymentIntentId'], equals: expected.paymentIntentId } } }),
    tx.transaction.findMany({ where: { type: 'PACKAGE_FEE', metadata: { path: ['stripeCheckoutSessionId'], equals: expected.sessionId } } }),
    tx.transaction.findMany({ where: { type: 'PACKAGE_FEE', stripePaymentIntentId: expected.paymentIntentId } }),
    tx.financialLedger.findUnique({ where: { idempotencyKey: `wallet-credit-${expected.paymentIntentId}` } }),
  ])

  if (creditsBySession.length === 0 && creditsByIntent.length === 0 && subsidiesBySession.length === 0 &&
      subsidiesByIntent.length === 0 && feesBySession.length === 0 && feesByIntent.length === 0 && !ledger) {
    return { kind: 'NONE' }
  }
  if (!wallet || wallet.userId !== expected.userId) return { kind: 'MISMATCH', code: 'WALLET_OWNER_MISMATCH' }
  if (creditsBySession.length !== 1 || creditsByIntent.length !== 1 || creditsBySession[0]?.id !== creditsByIntent[0]?.id) {
    return { kind: 'MISMATCH', code: 'CREDIT_SOURCE_OR_COUNT_MISMATCH' }
  }

  const credit = creditsBySession[0]
  const creditMeta = credit.metadata as any
  if (
    credit.type !== 'CREDIT' || credit.status !== 'CONFIRMED' || credit.walletId !== wallet.id ||
    cents(credit.amount) !== cents(expected.packageFaceValue) ||
    creditMeta?.stripePaymentIntentId !== expected.paymentIntentId ||
    creditMeta?.stripeCheckoutSessionId !== expected.sessionId ||
    creditMeta?.packageType !== expected.packageType ||
    cents(creditMeta?.amountPaid) !== cents(expected.amountPaid) ||
    cents(creditMeta?.packageFaceValue) !== cents(expected.packageFaceValue) ||
    cents(creditMeta?.discountAmount) !== cents(roundMoney(expected.packageFaceValue - expected.amountPaid + expected.packagePlatformFee)) ||
    cents(creditMeta?.drivebookPromotion) !== cents(expected.drivebookPromotion) ||
    cents(creditMeta?.packagePlatformFee) !== cents(expected.packagePlatformFee) ||
    typeof creditMeta?.hoursNum !== 'number' || !Number.isSafeInteger(creditMeta.hoursNum) ||
    creditMeta.hoursNum !== expected.hours ||
    typeof creditMeta?.hourlyRateNum !== 'number' || !Number.isFinite(creditMeta.hourlyRateNum) ||
    creditMeta.hourlyRateNum !== expected.hourlyRate ||
    typeof creditMeta?.discountPctNum !== 'number' || !Number.isFinite(creditMeta.discountPctNum) ||
    creditMeta.discountPctNum !== expected.discountPct
  ) {
    return { kind: 'MISMATCH', code: 'CREDIT_CONTENT_MISMATCH' }
  }
  const expiry = readWalletCreditExpirySnapshot(creditMeta)
  if (!expiry || credit.expiresAt?.getTime?.() !== expiry.expiresAt.getTime()) {
    return { kind: 'MISMATCH', code: 'CREDIT_EXPIRY_SNAPSHOT_MISMATCH' }
  }

  const expectsSubsidy = expected.drivebookPromotion > 0.001
  if (
    subsidiesBySession.length !== (expectsSubsidy ? 1 : 0) ||
    subsidiesByIntent.length !== (expectsSubsidy ? 1 : 0) ||
    (expectsSubsidy && subsidiesBySession[0]?.id !== subsidiesByIntent[0]?.id)
  ) return { kind: 'MISMATCH', code: 'SUBSIDY_COUNT_OR_SOURCE_MISMATCH' }
  if (expectsSubsidy) {
    const subsidy = subsidiesBySession[0]
    const metadata = subsidy.metadata as any
    if (
      subsidy.type !== 'PLATFORM_SUBSIDY' || subsidy.status !== 'CONFIRMED' || subsidy.walletId !== wallet.id ||
      cents(subsidy.amount) !== cents(expected.drivebookPromotion) ||
      metadata?.stripePaymentIntentId !== expected.paymentIntentId ||
      metadata?.stripeCheckoutSessionId !== expected.sessionId ||
      metadata?.subsidyType !== 'DRIVEBOOK_PROMOTION' ||
      cents(metadata?.packageFaceValue) !== cents(expected.packageFaceValue) ||
      cents(metadata?.amountPaid) !== cents(expected.amountPaid)
    ) return { kind: 'MISMATCH', code: 'SUBSIDY_CONTENT_MISMATCH' }
  }

  const expectsFee = expected.packagePlatformFee > 0
  if (
    feesBySession.length !== (expectsFee ? 1 : 0) ||
    feesByIntent.length !== (expectsFee ? 1 : 0) ||
    (expectsFee && feesBySession[0]?.id !== feesByIntent[0]?.id)
  ) return { kind: 'MISMATCH', code: 'PACKAGE_FEE_COUNT_OR_SOURCE_MISMATCH' }
  if (expectsFee) {
    const fee = feesBySession[0]
    const metadata = fee.metadata as any
    if (
      fee.type !== 'PACKAGE_FEE' || fee.status !== 'SETTLED' ||
      fee.stripePaymentIntentId !== expected.paymentIntentId ||
      fee.providerId !== expected.providerId ||
      cents(fee.amount) !== cents(expected.packagePlatformFee) ||
      cents(fee.platformFee) !== cents(expected.packagePlatformFee) ||
      Number(fee.providerPayout) !== 0 || Number(fee.commissionRate) !== 0 ||
      metadata?.stripeCheckoutSessionId !== expected.sessionId ||
      metadata?.idempotencyKey !== `pkg-fee-checkout-${expected.sessionId}` ||
      metadata?.createdBy !== 'STRIPE_WEBHOOK' ||
      cents(metadata?.packageFaceValue) !== cents(expected.packageFaceValue) ||
      cents(metadata?.amountPaid) !== cents(expected.amountPaid) ||
      cents(metadata?.discountAmount) !== cents(roundMoney(expected.packageFaceValue - expected.amountPaid + expected.packagePlatformFee)) ||
      cents(metadata?.drivebookPromotion) !== cents(expected.drivebookPromotion) ||
      Number(metadata?.discountPctNum) !== expected.discountPct ||
      Number(metadata?.hourlyRateNum) !== expected.hourlyRate ||
      Number(metadata?.hoursNum) !== expected.hours
    ) return { kind: 'MISMATCH', code: 'PACKAGE_FEE_CONTENT_MISMATCH' }
  }

  const ledgerMeta = ledger?.metadata as any
  if (
    !ledger || cents(ledger.amount) !== cents(expected.packageFaceValue) ||
    ledger.debitAccount !== buildAccount(AccountType.STRIPE_CLEARING) ||
    ledger.creditAccount !== buildAccount(AccountType.CLIENT_WALLET, expected.userId) ||
    ledger.transactionId !== credit.id || ledger.userId !== expected.userId ||
    ledger.status !== 'POSTED' || ledger.entryType !== 'GENERAL' ||
    String(ledger.currency).toLowerCase() !== expected.paymentIntentCurrency ||
    ledger.bookingId != null || ledger.pdaBookingId != null || ledger.pdaRefundId != null ||
    ledger.customerId != null || ledger.providerId != null || ledger.payoutId != null ||
    ledger.walletTransactionId != null || ledger.createdBy !== 'STRIPE_WEBHOOK' ||
    ledgerMeta?.type !== 'wallet_credit' || ledgerMeta?.stripePaymentIntentId !== expected.paymentIntentId
  ) return { kind: 'MISMATCH', code: 'FINANCIAL_LEDGER_MISMATCH' }

  return { kind: 'EXACT', walletTransaction: credit }
}

export async function applyBookLaterPaymentInTx(input: {
  tx: any
  payment: ReturnType<typeof deriveBookLaterPayment>
  holdLease?: { id: string; leaseToken: string }
  allowCreate?: boolean
}) {
  const { tx, payment } = input
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`drivebook-checkout:${payment.sessionId}`}, 0))`
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`drivebook-payment-intent:${payment.paymentIntentId}`}, 0))`
  const replay = await inspectBookLaterPaymentReplay(tx, payment)
  if (replay.kind === 'MISMATCH') throw new BookLaterPaymentMismatchError(replay.code)
  if (replay.kind === 'EXACT') {
    if (input.holdLease) {
      const completed = await completeWalletPaymentHoldInTx({ ...input.holdLease, resolution: { paymentIntentId: payment.paymentIntentId } }, tx)
      if (!completed) throw new Error('Wallet payment hold lease was lost before completion')
    }
    return { exactReplay: true, walletTransaction: replay.walletTransaction }
  }
  if (input.allowCreate === false) {
    throw new BookLaterPaymentMismatchError('RESOLVED_HOLD_WITHOUT_FINANCIAL_EFFECTS')
  }

  let wallet = await tx.clientWallet.findUnique({ where: { userId: payment.userId } })
  if (!wallet) wallet = await tx.clientWallet.create({ data: { userId: payment.userId } })

  const walletTransaction = await tx.walletTransaction.create({
    data: {
      walletId: wallet.id,
      type: 'CREDIT',
      amount: payment.packageFaceValue,
      description: `Package purchase ΓÇö ${payment.hours || '?'} hours via Stripe Checkout ΓÇö face value credit`,
      status: 'CONFIRMED',
      expiresAt: payment.expiresAt,
      metadata: {
        stripePaymentIntentId: payment.paymentIntentId,
        stripeCheckoutSessionId: payment.sessionId,
        packageType: payment.packageType,
        hoursNum: payment.hours,
        hourlyRateNum: payment.hourlyRate,
        discountPctNum: payment.discountPct,
        amountPaid: payment.amountPaid,
        packageFaceValue: payment.packageFaceValue,
        discountAmount: roundMoney(payment.packageFaceValue - payment.amountPaid + payment.packagePlatformFee),
        drivebookPromotion: payment.drivebookPromotion,
        packagePlatformFee: payment.packagePlatformFee,
        paymentSucceededAt: payment.paymentSucceededAt.toISOString(),
        walletCreditValidityMonths: payment.walletCreditValidityMonths,
      },
    },
  })

  if (payment.drivebookPromotion > 0.001) {
    await tx.walletTransaction.create({
      data: {
        walletId: wallet.id,
        type: 'PLATFORM_SUBSIDY',
        amount: payment.drivebookPromotion,
        description: 'DriveBook promotional subsidy ΓÇö package discount residual (non-spendable audit record)',
        status: 'CONFIRMED',
        metadata: {
          stripePaymentIntentId: payment.paymentIntentId,
          stripeCheckoutSessionId: payment.sessionId,
          subsidyType: 'DRIVEBOOK_PROMOTION',
          packageFaceValue: payment.packageFaceValue,
          amountPaid: payment.amountPaid,
        },
      },
    })
  }

  if (payment.packagePlatformFee > 0) {
    await tx.transaction.create({
      data: {
        type: 'PACKAGE_FEE',
        amount: payment.packagePlatformFee,
        platformFee: payment.packagePlatformFee,
        providerPayout: 0,
        commissionRate: 0,
        status: 'SETTLED',
        stripePaymentIntentId: payment.paymentIntentId,
        providerId: payment.providerId,
        metadata: {
          packageFaceValue: payment.packageFaceValue,
          amountPaid: payment.amountPaid,
          discountAmount: roundMoney(payment.packageFaceValue - payment.amountPaid + payment.packagePlatformFee),
          drivebookPromotion: payment.drivebookPromotion,
          discountPctNum: payment.discountPct,
          hourlyRateNum: payment.hourlyRate,
          hoursNum: payment.hours,
          stripeCheckoutSessionId: payment.sessionId,
          idempotencyKey: `pkg-fee-checkout-${payment.sessionId}`,
          createdBy: 'STRIPE_WEBHOOK',
        },
      },
    })
  }

  await recordWalletCredit({
    walletTransactionId: walletTransaction.id,
    userId: payment.userId,
    amount: payment.packageFaceValue,
    stripePaymentIntentId: payment.paymentIntentId,
    createdBy: 'STRIPE_WEBHOOK',
    txClient: tx,
  })

  if (input.holdLease) {
    const completed = await completeWalletPaymentHoldInTx({ ...input.holdLease, resolution: { paymentIntentId: payment.paymentIntentId } }, tx)
    if (!completed) throw new Error('Wallet payment hold lease was lost before completion')
  }
  return { exactReplay: false, walletTransaction }
}