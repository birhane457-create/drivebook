import { Prisma, type PrismaClient } from '@prisma/client'
import {
  calculateWalletCreditExpiry,
  confirmWalletTopupInTx,
  parseTopupMetadata,
  type ConfirmTopupInput,
  type TopupConfirmResult,
} from '@/lib/services/wallet-topup-fee'
import { recordWalletCredit } from '@/lib/services/ledger-operations'
import { inspectWalletTopupReplay } from '@/lib/services/wallet-topup-replay'
import { appendLedgerEntry, incrementLedger } from '@/lib/services/ledger-service'
import { withSerializableRetry } from '@/lib/utils/transaction-retry'

export class WalletTopupReplayMismatchError extends Error {
  constructor(public readonly code: string) {
    super(`Wallet top-up financial records require reconciliation: ${code}`)
    this.name = 'WalletTopupReplayMismatchError'
  }
}

export type AtomicWalletTopupResult = TopupConfirmResult & {
  exactReplay: boolean
  replayWalletTransaction?: any
}

/** Run a wallet-top-up read or write callback in a retried serializable transaction. */
export async function withWalletTopupSerializableTransaction<T>(input: {
  db: PrismaClient
  operationName: string
  run: (tx: Prisma.TransactionClient) => Promise<T>
}): Promise<T> {
  return withSerializableRetry(
    () => input.db.$transaction(input.run, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 15000,
    }),
    { operationName: input.operationName },
  )
}

/**
 * Confirm the wallet credit, create its optional platform fee, and post the
 * matching financial ledger row using one caller-owned Prisma transaction.
 * Stripe verification must happen before calling this function.
 */
export async function confirmWalletTopupWithLedgerInTx(input: {
  tx: Prisma.TransactionClient
  confirmation: ConfirmTopupInput
  userId: string
  paymentIntentCurrency: string
  createdBy: string
}): Promise<AtomicWalletTopupResult> {
  // A transaction-scoped advisory lock serializes wallet-add and webhook
  // confirmation for the same PaymentIntent even before the forward partial
  // unique index is installed. It is released automatically on commit/rollback.
  await input.tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`drivebook-wallet-topup:${input.confirmation.paymentIntentId}`}, 0))`
  const validityMonths = await input.confirmation.getValidityMonths()
  // Validate the fixed success-observation time and policy before querying or
  // writing. The transaction callback receives the same timestamp on retries.
  calculateWalletCreditExpiry(input.confirmation.paymentSucceededAt, validityMonths)
  const metadata = input.confirmation.piMeta
  if (metadata?.userId && metadata.userId !== input.userId) {
    throw new WalletTopupReplayMismatchError('PAYMENT_INTENT_USER_MISMATCH')
  }
  if (metadata?.walletId && metadata.walletId !== input.confirmation.walletId) {
    throw new WalletTopupReplayMismatchError('PAYMENT_INTENT_WALLET_MISMATCH')
  }

  // This read is deliberately inside the retryable transaction callback. Every
  // serialization retry rechecks all persisted financial effects before writing.
  const replay = await inspectWalletTopupReplay({
    db: input.tx,
    walletId: input.confirmation.walletId,
    userId: input.userId,
    paymentIntentId: input.confirmation.paymentIntentId,
    paymentIntentCurrency: input.paymentIntentCurrency,
    transactionId: metadata?.transactionId ?? input.confirmation.pendingTxId,
    expected: parseTopupMetadata(metadata, input.confirmation.piAmountReceived),
  })

  if (replay.kind === 'EXACT') {
    return {
      walletTxId: replay.walletTransaction.id,
      creditAmount: Number(replay.walletTransaction.amount),
      feeTxId: replay.feeTransaction?.id ?? null,
      feeAmount: replay.feeTransaction ? Number(replay.feeTransaction.amount) : 0,
      wasAlreadyConfirmed: true,
      exactReplay: true,
      replayWalletTransaction: replay.walletTransaction,
    }
  }
  if (replay.kind === 'MISMATCH') throw new WalletTopupReplayMismatchError(replay.code)

  const confirmation = await confirmWalletTopupInTx(input.tx, {
    ...input.confirmation,
    // A pre-policy legacy PaymentIntent may not carry transactionId metadata.
    // If replay inspection found its single PI-linked pending credit, confirm
    // that exact row instead of falling through to legacy credit creation.
    pendingTxId: metadata?.transactionId ??
      (replay.kind === 'PENDING' ? replay.walletTransactionId : input.confirmation.pendingTxId),
    // Freeze the policy snapshot used to derive expiry for every retry.
    getValidityMonths: async () => validityMonths,
  })
  await recordWalletCredit({
    walletTransactionId: confirmation.walletTxId,
    userId: input.userId,
    amount: confirmation.creditAmount,
    stripePaymentIntentId: input.confirmation.paymentIntentId,
    createdBy: input.createdBy,
    txClient: input.tx,
  })
  // Keep the platform cash-collection view in the same atomic operation as
  // the credit, fee and double-entry wallet ledger. Both wallet-add and the
  // Stripe webhook use this helper, so whichever commits first establishes the
  // one authoritative collection entry and the competing path sees an exact
  // replay instead of incrementing the aggregate again.
  const collectedAmount = Number(input.confirmation.piAmountReceived)
  await appendLedgerEntry({
    type: 'PAYMENT_COLLECTED',
    amount: collectedAmount,
    referenceId: confirmation.walletTxId,
    referenceType: 'TRANSACTION',
    description: `Wallet top-up ${confirmation.walletTxId} payment captured (PI ${input.confirmation.paymentIntentId})`,
    metadata: { stripePaymentIntentId: input.confirmation.paymentIntentId, walletTransactionId: confirmation.walletTxId },
  }, input.tx)
  await incrementLedger({ totalCollected: collectedAmount }, input.tx)
  return { ...confirmation, exactReplay: false }
}
