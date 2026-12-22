import { AccountType, buildAccount } from '@/lib/services/ledger'
import { readWalletCreditExpirySnapshot } from '@/lib/services/wallet-topup-fee'

function cents(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) ? Math.round(number * 100) : null
}

function matchesLedgerEntry(row: any, expected: {
  key: string; debit: string; credit: string; amount: number; userId: string; providerId: string; bookingId: string;
}) {
  return row && row.idempotencyKey === expected.key &&
    row.debitAccount === expected.debit && row.creditAccount === expected.credit &&
    cents(row.amount) === cents(expected.amount) && row.bookingId === expected.bookingId &&
    row.userId === expected.userId && row.providerId === expected.providerId &&
    row.status === 'POSTED' && row.entryType === 'GENERAL' &&
    String(row.currency).toLowerCase() === 'aud' &&
    row.transactionId == null && row.walletTransactionId == null && row.pdaBookingId == null &&
    row.pdaRefundId == null && row.customerId == null && row.payoutId == null
}

/**
 * A confirmed booking is a duplicate only when its complete source-specific
 * financial effects match this PaymentIntent. It never repairs partial rows.
 */
export async function inspectBookNowPaymentReplay(input: {
  tx: any
  booking: any
  paymentIntentId: string
  userId: string
}) {
  const { tx, booking, paymentIntentId, userId } = input
  const bookingId = booking.id
  const price = Number(booking.price ?? 0)
  const packageTotalPaid = Number(booking.packageTotalPaid ?? 0)
  const packageHours = Number(booking.packageHours ?? 0)
  const lockedHourlyRate = Number(booking.lockedHourlyRate ?? booking.provider?.hourlyRate ?? 0)
  const lockedDiscountPct = Number(booking.lockedDiscountPct ?? 0)
  const isPackagePurchase = Boolean(booking.isPackageBooking) && packageTotalPaid > 0
  const hasPackageWallet = isPackagePurchase && packageHours > 1 && lockedHourlyRate > 0
  const collectedAmount = isPackagePurchase ? packageTotalPaid : price
  const rate = Number(booking.commissionRate ?? 0) > 0 ? Number(booking.commissionRate) : 0.15
  const payout = isPackagePurchase
    ? Number((collectedAmount * (1 - rate)).toFixed(2))
    : (Number(booking.providerPayout ?? 0) > 0
      ? Number(booking.providerPayout)
      : Number((price * (1 - rate)).toFixed(2)))
  const fee = Number((collectedAmount - payout).toFixed(2))
  const faceValue = hasPackageWallet ? Number((packageHours * lockedHourlyRate).toFixed(2)) : 0
  const discountedBase = hasPackageWallet ? Number((faceValue * (1 - lockedDiscountPct / 100)).toFixed(2)) : 0
  const promotion = hasPackageWallet ? Number((faceValue - packageTotalPaid).toFixed(2)) : 0
  const packageFee = hasPackageWallet ? Number((packageTotalPaid - discountedBase).toFixed(2)) : 0

  const [transactions, collectedRows, financialRows, wallet, credits, debits, subsidies, walletLedger] = await Promise.all([
    tx.transaction.findMany({ where: { bookingId, stripePaymentIntentId: paymentIntentId } }),
    tx.ledgerEntry.findMany({ where: { referenceId: bookingId, referenceType: 'BOOKING', type: 'PAYMENT_COLLECTED' } }),
    tx.financialLedger.findMany({ where: { idempotencyKey: { in: [
      `booking-${bookingId}-payment`,
      `booking-${bookingId}-commission`,
      `booking-${bookingId}-instructor-payout`,
    ] } } }),
    userId ? tx.clientWallet.findUnique({ where: { userId }, select: { id: true, userId: true } }) : null,
    tx.walletTransaction.findMany({ where: { type: 'CREDIT', metadata: { path: ['stripePaymentIntentId'], equals: paymentIntentId } } }),
    tx.walletTransaction.findMany({ where: { type: 'DEBIT', metadata: { path: ['sourceBookingId'], equals: bookingId } } }),
    tx.walletTransaction.findMany({ where: { type: 'PLATFORM_SUBSIDY', metadata: { path: ['stripePaymentIntentId'], equals: paymentIntentId } } }),
    tx.financialLedger.findUnique({ where: { idempotencyKey: `wallet-credit-${paymentIntentId}` } }),
  ])

  if (
    transactions.length === 0 && collectedRows.length === 0 && financialRows.length === 0 &&
    credits.length === 0 && debits.length === 0 && subsidies.length === 0 && !walletLedger
  ) return { kind: 'NONE' as const }

  const bookingPaymentRows = transactions.filter((row: any) => row.type === 'BOOKING_PAYMENT')
  const packageFeeRows = transactions.filter((row: any) => row.type === 'PACKAGE_FEE')
  if (transactions.length !== bookingPaymentRows.length + packageFeeRows.length) {
    return { kind: 'MISMATCH', code: 'UNEXPECTED_BOOKING_TRANSACTION_TYPE' as const }
  }
  if (hasPackageWallet ? packageFeeRows.length !== 1 || bookingPaymentRows.length > 1 : packageFeeRows.length !== 0 || bookingPaymentRows.length !== 1) {
    return { kind: 'MISMATCH', code: 'BOOKING_TRANSACTION_COUNT_MISMATCH' as const }
  }
  const transaction = hasPackageWallet ? packageFeeRows[0] : bookingPaymentRows[0]
  if (
    transaction.status !== 'SETTLED' || transaction.stripePaymentIntentId !== paymentIntentId ||
    cents(transaction.amount) !== cents(hasPackageWallet ? packageFee : price) ||
    cents(transaction.platformFee) !== cents(hasPackageWallet ? packageFee : fee) ||
    cents(transaction.providerPayout) !== cents(hasPackageWallet ? 0 : payout) ||
    transaction.bookingId !== bookingId || transaction.providerId !== booking.providerId
  ) return { kind: 'MISMATCH', code: 'BOOKING_TRANSACTION_CONTENT_MISMATCH' as const }
  if (hasPackageWallet) {
    const metadata = transaction.metadata as any
    if (
      metadata?.idempotencyKey !== `pkg-fee-${bookingId}` || metadata?.createdBy !== 'STRIPE_WEBHOOK' ||
      cents(metadata?.packageFaceValue) !== cents(faceValue) ||
      cents(metadata?.discountedBase) !== cents(discountedBase) ||
      cents(metadata?.packageTotalPaid) !== cents(packageTotalPaid) ||
      cents(metadata?.discountAmount) !== cents(faceValue - discountedBase) ||
      cents(metadata?.drivebookPromotion) !== cents(promotion) ||
      Number(metadata?.lockedDiscountPct) !== lockedDiscountPct ||
      Number(metadata?.lockedHourlyRate) !== lockedHourlyRate ||
      Number(metadata?.packageHours) !== packageHours
    ) return { kind: 'MISMATCH', code: 'BOOKING_PACKAGE_FEE_METADATA_MISMATCH' as const }
  }
  if (hasPackageWallet && bookingPaymentRows.length === 1) {
    const legacyPaymentRow = bookingPaymentRows[0]
    if (
      legacyPaymentRow.status !== 'SETTLED' || legacyPaymentRow.stripePaymentIntentId !== paymentIntentId ||
      cents(legacyPaymentRow.amount) !== cents(price) || legacyPaymentRow.bookingId !== bookingId ||
      legacyPaymentRow.providerId !== booking.providerId
    ) return { kind: 'MISMATCH', code: 'BOOKING_PAYMENT_ROW_MISMATCH' as const }
  }

  if (
    collectedRows.length !== 1 || collectedRows[0].referenceId !== bookingId ||
    collectedRows[0].referenceType !== 'BOOKING' || collectedRows[0].type !== 'PAYMENT_COLLECTED' ||
    cents(collectedRows[0].amount) !== cents(collectedAmount)
  ) return { kind: 'MISMATCH', code: 'BOOKING_COLLECTION_LEDGER_MISMATCH' as const }

  if (financialRows.length !== 3) return { kind: 'MISMATCH', code: 'BOOKING_FINANCIAL_LEDGER_COUNT_MISMATCH' as const }
  const financialByKey = new Map(financialRows.map((row: any) => [row.idempotencyKey, row]))
  const entriesMatch =
    matchesLedgerEntry(financialByKey.get(`booking-${bookingId}-payment`), {
      key: `booking-${bookingId}-payment`, debit: buildAccount(AccountType.CLIENT_WALLET, userId),
      credit: buildAccount(AccountType.PLATFORM_ESCROW), amount: collectedAmount, userId, providerId: booking.providerId, bookingId,
    }) &&
    matchesLedgerEntry(financialByKey.get(`booking-${bookingId}-commission`), {
      key: `booking-${bookingId}-commission`, debit: buildAccount(AccountType.PLATFORM_ESCROW),
      credit: buildAccount(AccountType.PLATFORM_REVENUE), amount: fee, userId, providerId: booking.providerId, bookingId,
    }) &&
    matchesLedgerEntry(financialByKey.get(`booking-${bookingId}-instructor-payout`), {
      key: `booking-${bookingId}-instructor-payout`, debit: buildAccount(AccountType.PLATFORM_ESCROW),
      credit: buildAccount(AccountType.INSTRUCTOR_PAYABLE, booking.providerId), amount: payout, userId, providerId: booking.providerId, bookingId,
    })
  if (!entriesMatch) return { kind: 'MISMATCH', code: 'BOOKING_FINANCIAL_LEDGER_CONTENT_MISMATCH' as const }

  if (hasPackageWallet) {
    if (!wallet || wallet.userId !== userId) return { kind: 'MISMATCH', code: 'BOOKING_WALLET_OWNER_MISMATCH' as const }
    if (credits.length !== 1 || debits.length !== 1 || subsidies.length !== (promotion > 0.001 ? 1 : 0)) {
      return { kind: 'MISMATCH', code: 'BOOKING_PACKAGE_WALLET_EFFECT_COUNT_MISMATCH' as const }
    }
    const credit = credits[0]
    const creditMetadata = credit.metadata as any
    const expirySnapshot = readWalletCreditExpirySnapshot(creditMetadata)
    if (
      credit.type !== 'CREDIT' || credit.status !== 'CONFIRMED' || credit.walletId !== wallet.id ||
      cents(credit.amount) !== cents(faceValue) || creditMetadata?.bookingId !== bookingId ||
      creditMetadata?.stripePaymentIntentId !== paymentIntentId ||
      cents(creditMetadata?.packageTotalPaid) !== cents(packageTotalPaid) ||
      cents(creditMetadata?.packageFaceValue) !== cents(faceValue) ||
      cents(creditMetadata?.drivebookPromotion) !== cents(promotion) ||
      cents(creditMetadata?.packagePlatformFee) !== cents(packageFee) ||
      cents(creditMetadata?.discountAmount) !== cents(faceValue - discountedBase) ||
      Number(creditMetadata?.hoursNum) !== packageHours ||
      Number(creditMetadata?.hourlyRateNum) !== lockedHourlyRate ||
      Number(creditMetadata?.discountPctNum) !== lockedDiscountPct ||
      !expirySnapshot || credit.expiresAt?.getTime?.() !== expirySnapshot.expiresAt.getTime()
    ) return { kind: 'MISMATCH', code: 'BOOKING_PACKAGE_CREDIT_MISMATCH' as const }

    const debit = debits[0]
    const debitMetadata = debit.metadata as any
    if (
      debit.type !== 'DEBIT' || debit.status !== 'CONFIRMED' || debit.walletId !== wallet.id ||
      cents(debit.amount) !== cents(price) || debitMetadata?.sourceBookingId !== bookingId ||
      debitMetadata?.stripePaymentIntentId !== paymentIntentId || debitMetadata?.type !== 'BOOKING_PACKAGE_FIRST_LESSON'
    ) return { kind: 'MISMATCH', code: 'BOOKING_PACKAGE_DEBIT_MISMATCH' as const }

    if (promotion > 0.001) {
      const subsidy = subsidies[0]
      const subsidyMetadata = subsidy.metadata as any
      if (
        subsidy.type !== 'PLATFORM_SUBSIDY' || subsidy.status !== 'CONFIRMED' || subsidy.walletId !== wallet.id ||
        cents(subsidy.amount) !== cents(promotion) || subsidyMetadata?.bookingId !== bookingId ||
        subsidyMetadata?.stripePaymentIntentId !== paymentIntentId || subsidyMetadata?.subsidyType !== 'DRIVEBOOK_PROMOTION' ||
        cents(subsidyMetadata?.packageFaceValue) !== cents(faceValue) ||
        cents(subsidyMetadata?.packageTotalPaid) !== cents(packageTotalPaid) ||
        cents(subsidyMetadata?.discountedBase) !== cents(discountedBase)
      ) return { kind: 'MISMATCH', code: 'BOOKING_PACKAGE_SUBSIDY_MISMATCH' as const }
    }

    const walletLedgerMetadata = walletLedger?.metadata as any
    if (
      !walletLedger || cents(walletLedger.amount) !== cents(faceValue) ||
      walletLedger.transactionId !== credit.id || walletLedger.userId !== userId ||
      walletLedger.debitAccount !== buildAccount(AccountType.STRIPE_CLEARING) ||
      walletLedger.creditAccount !== buildAccount(AccountType.CLIENT_WALLET, userId) ||
      walletLedger.status !== 'POSTED' || walletLedger.entryType !== 'GENERAL' ||
      String(walletLedger.currency).toLowerCase() !== 'aud' ||
      walletLedgerMetadata?.type !== 'wallet_credit' || walletLedgerMetadata?.stripePaymentIntentId !== paymentIntentId
    ) return { kind: 'MISMATCH', code: 'BOOKING_PACKAGE_WALLET_LEDGER_MISMATCH' as const }
  } else if (credits.length > 0 || debits.length > 0 || subsidies.length > 0 || walletLedger) {
    return { kind: 'MISMATCH', code: 'UNEXPECTED_BOOKING_WALLET_EFFECT' as const }
  }

  return { kind: 'EXACT', transaction }
}
