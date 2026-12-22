import { AccountType, buildAccount } from '@/lib/services/ledger'
import { readWalletCreditExpirySnapshot, type TopupMetadata } from '@/lib/services/wallet-topup-fee'

export type WalletTopupReplayResult =
  | { kind: 'NONE' }
  | { kind: 'PENDING'; walletTransactionId: string }
  | { kind: 'EXACT'; walletTransaction: any; feeTransaction: any | null }
  | { kind: 'MISMATCH'; code: string }

function cents(value: unknown): number | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return null
  if (typeof value === 'boolean' || typeof value === 'symbol' || typeof value === 'bigint') return null
  try {
    const number = Number(value)
    return Number.isFinite(number) ? Math.round(number * 100) : null
  } catch {
    return null
  }
}

function milliPercent(value: unknown): number | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return null
  if (typeof value === 'boolean' || typeof value === 'symbol' || typeof value === 'bigint') return null
  try {
    const number = Number(value)
    return Number.isFinite(number) ? Math.round(number * 1000) : null
  } catch {
    return null
  }
}

function timestamp(value: unknown): number | null {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null
  return value.getTime()
}

function creditMetadataMatches(metadata: any, paymentIntentId: string, expected: TopupMetadata) {
  return metadata?.type === 'wallet_topup' &&
    metadata?.verifiedAmount === true &&
    metadata?.stripePaymentIntentId === paymentIntentId &&
    cents(metadata?.topupAmount) === cents(expected.topupAmount) &&
    cents(metadata?.platformFee) === cents(expected.platformFee) &&
    cents(metadata?.chargeAmount) === cents(expected.chargeAmount) &&
    milliPercent(metadata?.feePercent) === milliPercent(expected.feePercent)
}

/**
 * Inspect every persisted effect before wallet-add acknowledges a replay.
 * A credit row alone is not sufficient evidence that the top-up completed.
 */
export async function inspectWalletTopupReplay(input: {
  db: any
  walletId: string
  userId: string
  paymentIntentId: string
  paymentIntentCurrency: string
  transactionId?: string | null
  expected: TopupMetadata
}): Promise<WalletTopupReplayResult> {
  const { db, walletId, userId, paymentIntentId, paymentIntentCurrency, transactionId, expected } = input
  const [wallet, credits, fees, ledger, collectionEntries] = await Promise.all([
    db.clientWallet.findUnique({ where: { id: walletId }, select: { userId: true } }),
    db.walletTransaction.findMany({
      where: {
        type: 'CREDIT',
        metadata: { path: ['stripePaymentIntentId'], equals: paymentIntentId },
      },
    }),
    db.walletTransaction.findMany({
      where: {
        type: 'PLATFORM_FEE',
        metadata: { path: ['platformFeeForPiId'], equals: paymentIntentId },
      },
    }),
    db.financialLedger.findUnique({
      where: { idempotencyKey: `wallet-credit-${paymentIntentId}` },
    }),
    db.ledgerEntry.findMany({
      where: {
        type: 'PAYMENT_COLLECTED',
        referenceType: 'TRANSACTION',
        metadata: { path: ['stripePaymentIntentId'], equals: paymentIntentId },
      },
    }),
  ])

  if (!wallet || wallet.userId !== userId) return { kind: 'MISMATCH', code: 'WALLET_OWNER_MISMATCH' }

  if (credits.length === 0) {
    if (fees.length > 0 || ledger || collectionEntries.length > 0) return { kind: 'MISMATCH', code: 'FINANCIAL_EFFECT_WITHOUT_CREDIT' }
    return { kind: 'NONE' }
  }
  if (credits.length !== 1) return { kind: 'MISMATCH', code: 'MULTIPLE_CREDITS_FOR_PAYMENT_INTENT' }

  const credit = credits[0]
  if (credit.type !== 'CREDIT' || credit.walletId !== walletId) {
    return { kind: 'MISMATCH', code: 'CREDIT_WALLET_OR_TYPE_MISMATCH' }
  }
  if (transactionId != null && credit.id !== transactionId) return { kind: 'MISMATCH', code: 'CREDIT_SOURCE_MISMATCH' }
  if (cents(credit.amount) !== cents(expected.topupAmount)) return { kind: 'MISMATCH', code: 'CREDIT_AMOUNT_MISMATCH' }

  const metadata = credit.metadata as any
  if (credit.status === 'PENDING') {
    const pendingMatches =
      metadata?.stripePaymentIntentId === paymentIntentId &&
      cents(metadata?.topupAmount) === cents(expected.topupAmount) &&
      cents(metadata?.platformFee) === cents(expected.platformFee) &&
      cents(metadata?.chargeAmount) === cents(expected.chargeAmount) &&
      milliPercent(metadata?.feePercent) === milliPercent(expected.feePercent)
    if (credit.expiresAt != null || metadata?.paymentSucceededAt != null ||
        metadata?.walletCreditValidityMonths != null || fees.length > 0 || ledger || collectionEntries.length > 0) {
      return { kind: 'MISMATCH', code: 'PENDING_CREDIT_HAS_POSTED_EFFECTS' }
    }
    return pendingMatches
      ? { kind: 'PENDING', walletTransactionId: credit.id }
      : { kind: 'MISMATCH', code: 'PENDING_TOPUP_METADATA_MISMATCH' }
  }

  if (credit.status !== 'CONFIRMED' || !creditMetadataMatches(metadata, paymentIntentId, expected)) {
    return { kind: 'MISMATCH', code: 'CONFIRMED_CREDIT_MISMATCH' }
  }
  const expirySnapshot = readWalletCreditExpirySnapshot(metadata)
  if (!expirySnapshot || timestamp(credit.expiresAt) !== expirySnapshot.expiresAt.getTime()) {
    return { kind: 'MISMATCH', code: 'CREDIT_EXPIRY_SNAPSHOT_MISMATCH' }
  }

  const feeExpected = expected.hasFeeSplit && expected.platformFee > 0
  if (!feeExpected && fees.length !== 0) return { kind: 'MISMATCH', code: 'UNEXPECTED_PLATFORM_FEE' }
  if (feeExpected) {
    if (fees.length !== 1) return { kind: 'MISMATCH', code: 'PLATFORM_FEE_COUNT_MISMATCH' }
    const fee = fees[0]
    const feeMetadata = fee.metadata as any
    if (
      fee.walletId !== walletId ||
      fee.type !== 'PLATFORM_FEE' ||
      fee.status !== 'CONFIRMED' ||
      cents(fee.amount) !== cents(expected.platformFee) ||
      feeMetadata?.platformFeeForPiId !== paymentIntentId ||
      feeMetadata?.type !== 'wallet_topup_fee' ||
      feeMetadata?.topupWalletTxId !== credit.id ||
      cents(feeMetadata?.creditAmount) !== cents(expected.topupAmount) ||
      cents(feeMetadata?.chargeAmount) !== cents(expected.chargeAmount) ||
      milliPercent(feeMetadata?.feePercent) !== milliPercent(expected.feePercent) ||
      feeMetadata?.nonRefundable !== true
    ) {
      return { kind: 'MISMATCH', code: 'PLATFORM_FEE_MISMATCH' }
    }
  }

  const ledgerMetadata = ledger?.metadata as any
  if (
    !ledger ||
    cents(ledger.amount) !== cents(expected.topupAmount) ||
    ledger.debitAccount !== buildAccount(AccountType.STRIPE_CLEARING) ||
    ledger.creditAccount !== buildAccount(AccountType.CLIENT_WALLET, userId) ||
    ledger.entryType !== 'GENERAL' ||
    ledger.transactionId !== credit.id ||
    ledger.walletTransactionId != null ||
    ledger.userId !== userId ||
    ledger.bookingId != null ||
    ledger.pdaBookingId != null ||
    ledger.pdaRefundId != null ||
    ledger.customerId != null ||
    ledger.providerId != null ||
    ledger.payoutId != null ||
    String(ledger.currency).toLowerCase() !== paymentIntentCurrency.toLowerCase() ||
    ledger.status !== 'POSTED' ||
    ledgerMetadata?.type !== 'wallet_credit' ||
    ledgerMetadata?.stripePaymentIntentId !== paymentIntentId
  ) {
    return { kind: 'MISMATCH', code: 'WALLET_CREDIT_LEDGER_MISMATCH' }
  }

  if (
    collectionEntries.length !== 1 ||
    collectionEntries[0].referenceId !== credit.id ||
    collectionEntries[0].referenceType !== 'TRANSACTION' ||
    collectionEntries[0].type !== 'PAYMENT_COLLECTED' ||
    cents(collectionEntries[0].amount) !== cents(expected.chargeAmount) ||
    (collectionEntries[0].metadata as any)?.stripePaymentIntentId !== paymentIntentId ||
    (collectionEntries[0].metadata as any)?.walletTransactionId !== credit.id
  ) {
    return { kind: 'MISMATCH', code: 'PLATFORM_COLLECTION_LEDGER_MISMATCH' }
  }

  return { kind: 'EXACT', walletTransaction: credit, feeTransaction: feeExpected ? fees[0] : null }
}
