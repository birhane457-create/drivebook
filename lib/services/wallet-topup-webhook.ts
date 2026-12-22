import { requireStripePaymentIntentId } from '@/lib/services/stripe-payment-intent'
import { confirmWalletTopupWithLedgerInTx } from '@/lib/services/wallet-topup-atomic'

export class WalletTopupWebhookSourceMismatchError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WalletTopupWebhookSourceMismatchError'
  }
}

/**
 * Verify the PaymentIntent's immutable wallet source against the stored credit,
 * then use the same atomic confirmation boundary as browser wallet-add. This
 * also lets a webhook arriving after wallet-add converge on its exact replay.
 */
export async function confirmWalletTopupPaymentIntentInTx(input: {
  tx: any
  paymentIntent: {
    id: string
    status: string
    amount_received: number
    currency: string
    created: number
    metadata?: Record<string, string>
  }
  paymentSucceededAt: Date
  walletCreditValidityMonths: number
}) {
  const paymentIntentId = String(requireStripePaymentIntentId(input.paymentIntent.id))
  const metadata = input.paymentIntent.metadata ?? {}
  const transactionIdValue = metadata.transactionId
  const transactionId = typeof transactionIdValue === 'string' && transactionIdValue.trim()
    ? transactionIdValue
    : null
  const walletId = metadata.walletId
  const userId = metadata.userId

  if (input.paymentIntent.status !== 'succeeded') {
    throw new WalletTopupWebhookSourceMismatchError('PaymentIntent is not succeeded')
  }
  if (!Number.isSafeInteger(input.paymentIntent.amount_received) || input.paymentIntent.amount_received <= 0) {
    throw new WalletTopupWebhookSourceMismatchError('PaymentIntent has an invalid received amount')
  }
  if (typeof input.paymentIntent.currency !== 'string' || !input.paymentIntent.currency.trim()) {
    throw new WalletTopupWebhookSourceMismatchError('PaymentIntent currency is missing')
  }
  if (input.paymentIntent.currency.toLowerCase() !== 'aud') {
    throw new WalletTopupWebhookSourceMismatchError('Wallet PaymentIntent currency is unsupported')
  }
  if (
    typeof walletId !== 'string' || !walletId.trim() ||
    typeof userId !== 'string' || !userId.trim()
  ) {
    throw new WalletTopupWebhookSourceMismatchError('PaymentIntent wallet source metadata is incomplete')
  }
  if (transactionIdValue != null && transactionId === null) {
    throw new WalletTopupWebhookSourceMismatchError('PaymentIntent transaction source metadata is malformed')
  }
  const hasFeeSplitMetadata = ['topupAmount', 'platformFee', 'chargeAmount', 'feePercent']
    .some((key) => metadata[key] != null)
  // Historical no-transactionId fallback is safe only for pre-policy, genuine
  // legacy PaymentIntents. New-format source identity is mandatory.
  if (!transactionId && (hasFeeSplitMetadata || input.paymentIntent.created >= 1_793_836_800)) {
    throw new WalletTopupWebhookSourceMismatchError('New-format wallet PaymentIntent has no transaction source identity')
  }

  const [sourceCredit, wallet] = await Promise.all([
    transactionId ? input.tx.walletTransaction.findUnique({ where: { id: transactionId } }) : null,
    input.tx.clientWallet.findUnique({ where: { id: walletId }, select: { id: true, userId: true } }),
  ])
  if (transactionId && (
    !sourceCredit || sourceCredit.walletId !== walletId || sourceCredit.type !== 'CREDIT' ||
    (sourceCredit.metadata as any)?.stripePaymentIntentId !== paymentIntentId ||
    !['PENDING', 'CONFIRMED'].includes(sourceCredit.status)
  )) {
    throw new WalletTopupWebhookSourceMismatchError('PaymentIntent does not match its stored wallet credit')
  }
  if (!wallet || wallet.userId !== userId) {
    throw new WalletTopupWebhookSourceMismatchError('PaymentIntent wallet owner does not match its source metadata')
  }

  const confirmation = await confirmWalletTopupWithLedgerInTx({
    tx: input.tx,
    confirmation: {
      walletId,
      paymentIntentId,
      piAmountReceived: input.paymentIntent.amount_received / 100,
      piMeta: metadata as any,
      pendingTxId: transactionId,
      piCreatedAt: input.paymentIntent.created,
      paymentSucceededAt: input.paymentSucceededAt,
      getValidityMonths: async () => input.walletCreditValidityMonths,
    },
    userId,
    paymentIntentCurrency: input.paymentIntent.currency,
    createdBy: 'STRIPE_WEBHOOK',
  })
  const confirmedTransaction = await input.tx.walletTransaction.findUnique({
    where: { id: confirmation.walletTxId },
  })
  if (!confirmedTransaction || confirmedTransaction.status !== 'CONFIRMED') {
    throw new WalletTopupWebhookSourceMismatchError('Confirmed wallet credit is missing after atomic confirmation')
  }
  const user = await input.tx.user.findUnique({ where: { id: userId }, select: { email: true } })
  return { confirmation, confirmedTransaction, userEmail: user?.email ?? null }
}
