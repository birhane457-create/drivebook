/**
 * lib/services/wallet-topup-fee.ts
 *
 * Single authority for wallet top-up fee metadata interpretation and
 * confirmation.
 *
 * TWO-LAYER ARCHITECTURE
 * ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
 * confirmWalletTopupInTx(tx, ...)
 *   Inner layer. Accepts a Prisma TransactionClient.
 *   Contains all business logic: state transition, PI verification,
 *   PLATFORM_FEE idempotency.
 *   Called by both wallet-add (via confirmWalletTopup) and the webhook
 *   (directly, inside its own existing transaction).
 *
 * confirmWalletTopup(db, ...)
 *   Outer layer. Accepts a PrismaClient (root client only).
 *   Opens a SERIALIZABLE transaction, then calls confirmWalletTopupInTx.
 *   Used by wallet-add.
 *
 * This separation prevents nested transactions: the webhook already has
 * an open transaction and must call the inner layer directly. wallet-add
 * has no open transaction and uses the outer layer.
 *
 * Policy (2026-11-05): every wallet funding event attracts the platform
 * fee (platformFeePercentage from PlatformSettings). No fee is charged
 * when wallet credits are spent on a lesson booking.
 */

import { Prisma, PrismaClient } from '@prisma/client'
import { requireStripePaymentIntentId } from '@/lib/services/stripe-payment-intent'

// ΓöÇΓöÇ Metadata types ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

export interface TopupMetadata {
  topupAmount:  number
  platformFee:  number
  chargeAmount: number
  feePercent:   number
  hasFeeSplit:  boolean
}

export function parseTopupMetadata(
  meta: Record<string, string> | null | undefined,
  fallback: number,
): TopupMetadata {
  if (!meta) {
    return { topupAmount: fallback, platformFee: 0, chargeAmount: fallback, feePercent: 0, hasFeeSplit: false }
  }

  const rawTopup   = meta.topupAmount   != null ? parseFloat(meta.topupAmount)   : NaN
  const rawFee     = meta.platformFee   != null ? parseFloat(meta.platformFee)   : NaN
  const rawCharge  = meta.chargeAmount  != null ? parseFloat(meta.chargeAmount)  : NaN
  const rawPercent = meta.feePercent    != null ? parseFloat(meta.feePercent)    : NaN

  // ΓöÇΓöÇ Legacy fallback ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
  // Return the fallback ONLY when ALL four fee-split fields are absent.
  // If any field is present, we are in new-format territory and all must be valid.
  const anyPresent = meta.topupAmount != null || meta.platformFee != null
                  || meta.chargeAmount != null || meta.feePercent != null
  if (!anyPresent) {
    return { topupAmount: fallback, platformFee: 0, chargeAmount: fallback, feePercent: 0, hasFeeSplit: false }
  }

  // ΓöÇΓöÇ Fail-closed validation for new-format metadata ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
  // All four values must be present and finite.
  if (!Number.isFinite(rawTopup) || !Number.isFinite(rawFee)
      || !Number.isFinite(rawCharge) || !Number.isFinite(rawPercent)) {
    throw new TopupConfirmationError(
      'PaymentIntent metadata contains non-finite or missing fee split values',
      'PARTIAL_METADATA',
    )
  }

  // topupAmount must be positive (student is adding money to their wallet).
  if (rawTopup <= 0) {
    throw new TopupConfirmationError(
      `Invalid topupAmount: ${rawTopup} ΓÇö must be positive`,
      'INVALID_TOPUP_AMOUNT',
    )
  }

  // platformFee must be non-negative (zero is valid for fee-free promotions).
  if (rawFee < 0) {
    throw new TopupConfirmationError(
      `Invalid platformFee: ${rawFee} ΓÇö must be non-negative`,
      'INVALID_PLATFORM_FEE',
    )
  }

  // chargeAmount must be positive (student paid something to Stripe).
  if (rawCharge <= 0) {
    throw new TopupConfirmationError(
      `Invalid chargeAmount: ${rawCharge} ΓÇö must be positive`,
      'INVALID_CHARGE_AMOUNT',
    )
  }

  // feePercent must be present, finite (already checked above) and non-negative.
  // Do NOT silently replace a missing feePercent with zero.
  if (rawPercent < 0) {
    throw new TopupConfirmationError(
      `Invalid feePercent: ${rawPercent} ΓÇö must be non-negative`,
      'INVALID_FEE_PERCENT',
    )
  }

  // topupAmount + platformFee must equal chargeAmount to the cent.
  const sumCents = Math.round((rawTopup + rawFee) * 100)
  const chargeCents = Math.round(rawCharge * 100)
  if (sumCents !== chargeCents) {
    throw new TopupConfirmationError(
      `Fee split does not add up: topupAmount ${rawTopup} + platformFee ${rawFee} = ${sumCents / 100}, but chargeAmount = ${chargeCents / 100}`,
      'FEE_SPLIT_MISMATCH',
    )
  }

  // ΓöÇΓöÇ Fee percent validation: exact cent-level ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
  // The original platform fee calculation (wallet-topup-intent/route.ts) is:
  //   platformFee = parseFloat((topupAmount * feePercent / 100).toFixed(2))
  // This rounds to the nearest cent. We validate at the same cent precision
  // ΓÇö no tolerance. If the metadata fee and the calculated fee differ by even
  // one cent, the metadata is inconsistent and must be rejected.
  //
  // A zero feePercent is valid when platformFee is also zero (fee-free promotion).
  const expectedFeeCents = Math.round(rawTopup * rawPercent / 100 * 100)
  const actualFeeCents = Math.round(rawFee * 100)
  if (expectedFeeCents !== actualFeeCents) {
    throw new TopupConfirmationError(
      `platformFee ${rawFee} (${actualFeeCents}c) does not match feePercent ${rawPercent}% of topupAmount ${rawTopup} (expected ${expectedFeeCents}c)`,
      'FEE_PERCENT_MISMATCH',
    )
  }

  return {
    topupAmount:  rawTopup,
    platformFee:  rawFee,
    chargeAmount: rawCharge,
    feePercent:   rawPercent,
    hasFeeSplit:  true,
  }
}

// ΓöÇΓöÇ Result and error types ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

export interface TopupConfirmResult {
  walletTxId:          string
  creditAmount:        number
  feeTxId:             string | null
  feeAmount:           number
  wasAlreadyConfirmed: boolean
}

export class TopupConfirmationError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message)
    this.name = 'TopupConfirmationError'
  }
}

function amountInCents(value: unknown): number | null {
  if (value == null || typeof value === 'boolean') return null
  const amount = Number(value)
  return Number.isFinite(amount) ? Math.round(amount * 100) : null
}

function percentInThousandths(value: unknown): number | null {
  if (value == null || typeof value === 'boolean') return null
  const percent = Number(value)
  return Number.isFinite(percent) ? Math.round(percent * 1000) : null
}

// ΓöÇΓöÇ Shared input type ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

export interface ConfirmTopupInput {
  walletId:         string
  paymentIntentId:  string
  piAmountReceived: number
  piMeta:           Record<string, string> | null | undefined
  pendingTxId:      string | null
  piCreatedAt:      number
  paymentSucceededAt: Date
  getValidityMonths: () => Promise<number>
}

/**
 * Derive wallet-credit expiry from the timestamp when DriveBook first verifies
 * that the PaymentIntent succeeded. The timestamp and policy are persisted on
 * the confirmed credit, so retries reuse the original expiry basis. UTC
 * calendar arithmetic keeps instances in different host timezones aligned.
 */
export function calculateWalletCreditExpiry(paymentSucceededAt: Date, validityMonths: number): Date {
  if (!(paymentSucceededAt instanceof Date) || !Number.isFinite(paymentSucceededAt.getTime()) ||
      !Number.isInteger(validityMonths) || validityMonths <= 0) {
    throw new TopupConfirmationError('Invalid wallet-credit expiry inputs', 'EXPIRY_INPUT_INVALID')
  }

  const expiresAt = new Date(paymentSucceededAt.getTime())
  const originalDay = expiresAt.getUTCDate()
  expiresAt.setUTCDate(1)
  expiresAt.setUTCMonth(expiresAt.getUTCMonth() + validityMonths)
  const lastTargetDay = new Date(Date.UTC(
    expiresAt.getUTCFullYear(),
    expiresAt.getUTCMonth() + 1,
    0,
  )).getUTCDate()
  expiresAt.setUTCDate(Math.min(originalDay, lastTargetDay))
  if (!Number.isFinite(expiresAt.getTime())) {
    throw new TopupConfirmationError('Wallet-credit expiry is outside the supported date range', 'EXPIRY_INPUT_INVALID')
  }
  return expiresAt
}

export function readWalletCreditExpirySnapshot(metadata: unknown): {
  paymentSucceededAt: Date
  validityMonths: number
  expiresAt: Date
} | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  const record = metadata as Record<string, unknown>
  if (typeof record.paymentSucceededAt !== 'string' ||
      typeof record.walletCreditValidityMonths !== 'number' ||
      !Number.isInteger(record.walletCreditValidityMonths) || record.walletCreditValidityMonths <= 0) return null

  const paymentSucceededAt = new Date(record.paymentSucceededAt)
  if (!Number.isFinite(paymentSucceededAt.getTime()) ||
      paymentSucceededAt.toISOString() !== record.paymentSucceededAt) return null

  const validityMonths = record.walletCreditValidityMonths
  let expiresAt: Date
  try {
    expiresAt = calculateWalletCreditExpiry(paymentSucceededAt, validityMonths)
  } catch {
    return null
  }
  return {
    paymentSucceededAt,
    validityMonths,
    expiresAt,
  }
}

// ΓöÇΓöÇ INNER LAYER: works inside an existing transaction ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

/**
 * confirmWalletTopupInTx ΓÇö the business logic layer.
 *
 * Accepts a Prisma TransactionClient. Does not open a new transaction.
 * Call this from inside an existing $transaction block (e.g. the webhook).
 *
 * @param tx    Prisma.TransactionClient from the caller's $transaction.
 * @param input Confirmation parameters.
 */
export async function confirmWalletTopupInTx(
  tx: Prisma.TransactionClient,
  input: ConfirmTopupInput,
): Promise<TopupConfirmResult> {
  const { walletId, paymentIntentId: rawPaymentIntentId, piAmountReceived, piMeta, pendingTxId, piCreatedAt, paymentSucceededAt, getValidityMonths } = input
  let paymentIntentId: string
  try {
    paymentIntentId = requireStripePaymentIntentId(rawPaymentIntentId)
  } catch {
    throw new TopupConfirmationError('A valid PaymentIntent ID is required for Stripe-funded wallet confirmation', 'PI_ID_INVALID')
  }
  if (!Number.isSafeInteger(piCreatedAt) ||
      !(paymentSucceededAt instanceof Date) ||
      !Number.isFinite(paymentSucceededAt.getTime()) ||
      paymentSucceededAt.getTime() < piCreatedAt * 1000) {
    throw new TopupConfirmationError('Payment success verification time is invalid or precedes PaymentIntent creation', 'PAYMENT_SUCCESS_TIME_INVALID')
  }

  const topupMeta = parseTopupMetadata(piMeta, piAmountReceived)

  // Validate: Stripe received chargeAmount (topupAmount + platformFee).
  const expectedCents = Math.round(topupMeta.chargeAmount * 100)
  const receivedCents = Math.round(piAmountReceived * 100)
  if (receivedCents !== expectedCents) {
    throw new TopupConfirmationError(
      `Amount mismatch: expected ${expectedCents} cents, received ${receivedCents} cents`,
      'AMOUNT_MISMATCH',
    )
  }

  const { topupAmount: creditAmount, platformFee: feeAmount, feePercent, hasFeeSplit } = topupMeta

  const months = await getValidityMonths()
  const expiresAt = calculateWalletCreditExpiry(paymentSucceededAt, months)

  let walletTx: any
  let wasAlreadyConfirmed = false

  if (pendingTxId) {
    // PRIMARY PATH: load the pending row FIRST to establish format from DB evidence.
    // The DB row was written by wallet-topup-intent and is the authoritative record
    // of what was intended ΓÇö independent of any PI metadata that may have been lost.
    const pendingRow = await (tx as any).walletTransaction.findUnique({ where: { id: pendingTxId } })

    if (!pendingRow) {
      throw new TopupConfirmationError(`Wallet transaction ${pendingTxId} not found`, 'TX_NOT_FOUND')
    }

    // Classify the pending row's format from its own metadata.
    // THREE STATES, not two:
    //   1. Valid new-format: all five fields present and valid
    //   2. Genuine legacy: all five new-format fields absent
    //   3. Incomplete/malformed: some present, some absent ΓåÆ REJECT (data corruption)
    const dbMeta = pendingRow.metadata as Record<string, unknown> | null ?? {}
    const dbTopupAmount  = dbMeta.topupAmount  != null ? Number(dbMeta.topupAmount)  : NaN
    const dbPlatformFee  = dbMeta.platformFee  != null ? Number(dbMeta.platformFee)  : NaN
    const dbFeePercent   = dbMeta.feePercent   != null ? Number(dbMeta.feePercent)   : NaN
    const dbChargeAmount = dbMeta.chargeAmount != null ? Number(dbMeta.chargeAmount) : NaN
    const dbPiId         = (dbMeta as any).stripePaymentIntentId as string | undefined

    // Check which fields are present (regardless of validity)
    const dbHasTopupAmount  = dbMeta.topupAmount  != null
    const dbHasPlatformFee  = dbMeta.platformFee  != null
    const dbHasFeePercent   = dbMeta.feePercent   != null
    const dbHasChargeAmount = dbMeta.chargeAmount != null
    const dbHasPiId         = dbPiId != null

    // Count how many new-format fields are present
    const dbNewFormatFieldCount = [dbHasTopupAmount, dbHasPlatformFee, dbHasFeePercent, dbHasChargeAmount, dbHasPiId]
      .filter(Boolean).length

    // Three-way classification:
    const dbIsNewFormat = dbNewFormatFieldCount === 5
                       && Number.isFinite(dbTopupAmount) && dbTopupAmount > 0
                       && Number.isFinite(dbPlatformFee) && dbPlatformFee >= 0
                       && Number.isFinite(dbFeePercent)  && dbFeePercent >= 0
                       && Number.isFinite(dbChargeAmount) && dbChargeAmount > 0
                       && dbPiId != null

    const dbIsLegacy = dbNewFormatFieldCount === 0  // ALL five absent

    // Partial/incomplete metadata ΓåÆ data corruption, reject
    if (!dbIsNewFormat && !dbIsLegacy) {
      throw new TopupConfirmationError(
        `Pending transaction ${pendingTxId} has incomplete DB metadata ` +
        `(${dbNewFormatFieldCount}/5 new-format fields present). ` +
        `Cannot determine if this is new-format or legacy. Manual reconciliation required.`,
        'DB_METADATA_INCOMPLETE',
      )
    }

    // Cross-check: if the DB row says new-format, the PI metadata must also be new-format.
    // If PI metadata has been stripped (hasFeeSplit=false) but the DB row is new-format,
    // reject ΓÇö this is the metadata-loss attack surface the reviewer identified.
    if (dbIsNewFormat && !topupMeta.hasFeeSplit) {
      throw new TopupConfirmationError(
        `Pending transaction ${pendingTxId} has new-format DB metadata (topupAmount=${dbTopupAmount}, ` +
        `feePercent=${dbFeePercent}%) but the PaymentIntent ${paymentIntentId} carries no fee-split metadata. ` +
        `This indicates PI metadata loss. Manual reconciliation required.`,
        'PI_METADATA_STRIPPED',
      )
    }

    // Cross-check: if the DB row is legacy, the PI must also be legacy AND pre-policy.
    // Reject if:
    //   - PI has new-format fee metadata (inconsistent with legacy DB row)
    //   - PI was created on/after policy date (should have been new-format)
    if (dbIsLegacy) {
      if (topupMeta.hasFeeSplit) {
        throw new TopupConfirmationError(
          `Pending transaction ${pendingTxId} has legacy DB metadata (no fee fields) ` +
          `but PaymentIntent ${paymentIntentId} contains valid new-format fee metadata. ` +
          `This is inconsistent. Manual reconciliation required.`,
          'DB_LEGACY_PI_NEW_FORMAT',
        )
      }
      // Policy-date cutoff: legacy rows can only be confirmed for pre-policy PIs
      const POLICY_START_UNIX = 1793836800
      if (piCreatedAt >= POLICY_START_UNIX) {
        throw new TopupConfirmationError(
          `Pending transaction ${pendingTxId} has legacy DB metadata but PaymentIntent ${paymentIntentId} ` +
          `was created after policy date (2026-11-05). Manual reconciliation required.`,
          'DB_LEGACY_POST_POLICY_PI',
        )
      }
    }

    // Cross-check: PI metadata amounts must agree with the DB row amounts.
    // The DB row is the sealed record ΓÇö it cannot have been tampered with by the caller.
    // Compare all five fields in integer cents. NO SKIPPING ΓÇö if a field is absent, fail.
    if (dbIsNewFormat && topupMeta.hasFeeSplit) {
      const checks: Array<[string, number, number]> = [
        ['topupAmount',      Math.round(dbTopupAmount  * 100),  Math.round(topupMeta.topupAmount  * 100)],
        ['platformFee',      Math.round(dbPlatformFee  * 100),  Math.round(topupMeta.platformFee  * 100)],
        ['feePercent',       Math.round(dbFeePercent   * 1000), Math.round(topupMeta.feePercent   * 1000)],
        ['chargeAmount',     Math.round(dbChargeAmount * 100),  Math.round(topupMeta.chargeAmount * 100)],
        ['pendingRowAmount', Math.round(Number(pendingRow.amount) * 100), Math.round(topupMeta.topupAmount * 100)],
      ]

      for (const [field, dbCents, piCents] of checks) {
        // Fail-closed: if either value is invalid, reject immediately (data corruption)
        if (!Number.isFinite(dbCents)) {
          throw new TopupConfirmationError(
            `DB row ${field} is not finite for transaction ${pendingTxId}`,
            'DB_FIELD_INVALID',
          )
        }
        if (!Number.isFinite(piCents)) {
          throw new TopupConfirmationError(
            `PI metadata ${field} is not finite for transaction ${pendingTxId}`,
            'PI_FIELD_INVALID',
          )
        }
        if (dbCents !== piCents) {
          throw new TopupConfirmationError(
            `DB row ${field} (${dbCents}c) does not match PI metadata ${field} (${piCents}c) ` +
            `for transaction ${pendingTxId}`,
            'AMOUNT_DB_PI_MISMATCH',
          )
        }
      }

      // Verify the pending row's stored PaymentIntent ID matches the one being confirmed.
      // wallet-topup-intent seals this after PI creation; mismatch means wrong PI.
      // For new-format rows, dbPiId is guaranteed present by the check above.
      if (dbPiId !== paymentIntentId) {
        throw new TopupConfirmationError(
          `Pending transaction ${pendingTxId} was created for PaymentIntent ${dbPiId} ` +
          `but is being confirmed with PaymentIntent ${paymentIntentId}`,
          'PI_ID_DB_MISMATCH',
        )
      }
    }

    // Atomically transition the PENDING row.
    const updated = await (tx as any).walletTransaction.updateMany({
      where: {
        id:       pendingTxId,
        walletId,           // ownership guard
        type:     'CREDIT', // type guard
        status:   'PENDING',// state guard ΓÇö only transition from PENDING
      },
      data: {
        status:   'CONFIRMED',
        expiresAt,
        metadata: {
          topupAmount:           creditAmount,
          chargeAmount:          topupMeta.chargeAmount,
          platformFee:           feeAmount,
          feePercent,
          stripePaymentIntentId: paymentIntentId,
          type:                  'wallet_topup',
          verifiedAmount:        true,
          paymentSucceededAt:    paymentSucceededAt.toISOString(),
          walletCreditValidityMonths: months,
        },
      },
    })

    walletTx = await (tx as any).walletTransaction.findUnique({ where: { id: pendingTxId } })

    if (!walletTx) {
      throw new TopupConfirmationError(`Wallet transaction ${pendingTxId} not found after update`, 'TX_NOT_FOUND')
    }

    if (updated.count === 0) {
      // Another path already confirmed this row. Verify its integrity before
      // treating this as a valid idempotent replay.
      wasAlreadyConfirmed = true

      if (walletTx.walletId !== walletId) {
        throw new TopupConfirmationError(
          `Transaction ${pendingTxId} belongs to a different wallet`,
          'WALLET_MISMATCH',
        )
      }
      if (walletTx.type !== 'CREDIT') {
        throw new TopupConfirmationError(
          `Transaction ${pendingTxId} is not a CREDIT row (type: ${walletTx.type})`,
          'WRONG_TYPE',
        )
      }
      if (walletTx.status !== 'CONFIRMED') {
        throw new TopupConfirmationError(
          `Transaction ${pendingTxId} is in unexpected state: ${walletTx.status}`,
          'WRONG_STATUS',
        )
      }

      const confirmedMetadata = walletTx.metadata as Record<string, unknown> | null ?? {}
      const expirySnapshot = readWalletCreditExpirySnapshot(walletTx.metadata)
      const actualExpiry = walletTx.expiresAt instanceof Date ? walletTx.expiresAt.getTime() : null
      if (
        amountInCents(walletTx.amount) !== amountInCents(creditAmount) ||
        !expirySnapshot ||
        actualExpiry !== expirySnapshot.expiresAt.getTime() ||
        confirmedMetadata.type !== 'wallet_topup' ||
        confirmedMetadata.verifiedAmount !== true ||
        confirmedMetadata.stripePaymentIntentId !== paymentIntentId ||
        amountInCents(confirmedMetadata.topupAmount) !== amountInCents(creditAmount) ||
        amountInCents(confirmedMetadata.platformFee) !== amountInCents(feeAmount) ||
        amountInCents(confirmedMetadata.chargeAmount) !== amountInCents(topupMeta.chargeAmount) ||
        percentInThousandths(confirmedMetadata.feePercent) !== percentInThousandths(feePercent) ||
        confirmedMetadata.paymentSucceededAt !== expirySnapshot?.paymentSucceededAt.toISOString() ||
        confirmedMetadata.walletCreditValidityMonths !== expirySnapshot?.validityMonths
      ) {
        throw new TopupConfirmationError(
          `Confirmed wallet transaction ${pendingTxId} does not match the expected credit, expiry snapshot, or source metadata. Manual reconciliation required.`,
          'CONFIRMED_CREDIT_MISMATCH',
        )
      }

      const storedPiId = (walletTx.metadata as any)?.stripePaymentIntentId
      if (hasFeeSplit) {
        // New-format: PI id must be present and must match.
        if (!storedPiId) {
          throw new TopupConfirmationError(
            `Confirmed new-format transaction ${pendingTxId} has no stored PaymentIntent ID`,
            'PI_MISSING',
          )
        }
        if (storedPiId !== paymentIntentId) {
          throw new TopupConfirmationError(
            `Transaction ${pendingTxId} was confirmed for a different PaymentIntent`,
            'PI_MISMATCH',
          )
        }
      } else {
        // Legacy: PI id may or may not be stored; if present, it must match.
        if (storedPiId && storedPiId !== paymentIntentId) {
          throw new TopupConfirmationError(
            `Legacy transaction ${pendingTxId} was confirmed for a different PaymentIntent`,
            'PI_MISMATCH',
          )
        }
      }
    }
  } else {
    // LEGACY FALLBACK: PI has no transactionId metadata.
    //
    // Allowed ONLY for genuinely legacy PaymentIntents:
    //   - Pre-policy (created before 2026-11-05)
    //   - hasFeeSplit = false (no fee metadata in PI)
    //
    // A new-format PaymentIntent (hasFeeSplit=true) must always carry transactionId.
    if (topupMeta.hasFeeSplit) {
      throw new TopupConfirmationError(
        `New-format PaymentIntent ${paymentIntentId} has valid fee-split metadata but no transactionId. ` +
        `This indicates metadata loss between PI creation and webhook delivery. ` +
        `Manual reconciliation required.`,
        'NEW_FORMAT_MISSING_TX_ID',
      )
    }

    // Policy-date cutoff: only allow legacy fallback for PIs created before policy start.
    // Policy start: 2026-11-05 00:00:00 UTC (1793836800).
    // PIs created on or after this date must be new-format.
    const POLICY_START_UNIX = 1793836800
    if (piCreatedAt >= POLICY_START_UNIX) {
      throw new TopupConfirmationError(
        `PaymentIntent ${paymentIntentId} was created after policy date (2026-11-05) ` +
        `but has no fee metadata and no matching pending transaction. ` +
        `Manual reconciliation required.`,
        'POST_POLICY_MISSING_METADATA',
      )
    }

    // Genuine legacy PI: create a new CREDIT row.
    walletTx = await (tx as any).walletTransaction.create({
      data: {
        walletId,
        type:        'CREDIT',
        amount:      creditAmount,
        status:      'CONFIRMED',
        description: `Wallet top-up $${creditAmount.toFixed(2)} (legacy)`,
        expiresAt,
        metadata: {
          stripePaymentIntentId: paymentIntentId,
          type:          'wallet_topup',
          verifiedAmount: true,
          topupAmount:   creditAmount,
          chargeAmount:  topupMeta.chargeAmount,
          platformFee:   feeAmount,
          feePercent,
          paymentSucceededAt: paymentSucceededAt.toISOString(),
          walletCreditValidityMonths: months,
        },
      },
    })
  }

  // Validate the full fee record. A matching source key alone is not evidence
  // that a prior fee has the expected financial effect.
  let feeTxId: string | null = null
  const feeRows = await (tx as any).walletTransaction.findMany({
    where: {
      walletId,
      type: 'PLATFORM_FEE',
      metadata: { path: ['platformFeeForPiId'], equals: paymentIntentId },
    },
    take: 2,
  })
  const feeExpected = hasFeeSplit && feeAmount > 0

  if (feeRows.length > 1) {
    throw new TopupConfirmationError('Multiple platform-fee rows exist for this PaymentIntent. Manual reconciliation required.', 'PLATFORM_FEE_DUPLICATE')
  }
  if (!feeExpected && feeRows.length > 0) {
    throw new TopupConfirmationError('An unexpected platform-fee row exists for this PaymentIntent. Manual reconciliation required.', 'UNEXPECTED_PLATFORM_FEE')
  }

  if (feeExpected && feeRows.length === 0 && wasAlreadyConfirmed) {
    throw new TopupConfirmationError('A confirmed credit is missing its expected platform-fee row. Manual reconciliation required.', 'PLATFORM_FEE_MISSING')
  }

  if (feeExpected && feeRows.length === 0) {
    const feeTx = await (tx as any).walletTransaction.create({
      data: {
        walletId,
        type:        'PLATFORM_FEE',
        amount:      feeAmount,
        status:      'CONFIRMED',
        description: `DriveBook platform fee ΓÇö ${feePercent}% on $${creditAmount.toFixed(2)} top-up`,
        metadata: {
          platformFeeForPiId: paymentIntentId,
          type:               'wallet_topup_fee',
          topupWalletTxId:    walletTx.id,
          creditAmount,
          chargeAmount:       topupMeta.chargeAmount,
          feePercent,
          nonRefundable:      true,
        },
      },
    })
    feeTxId = feeTx.id
  } else if (feeExpected) {
    const fee = feeRows[0]
    const feeMetadata = fee.metadata as Record<string, unknown> | null ?? {}
    if (
      fee.walletId !== walletId ||
      fee.type !== 'PLATFORM_FEE' ||
      fee.status !== 'CONFIRMED' ||
      amountInCents(fee.amount) !== amountInCents(feeAmount) ||
      feeMetadata.platformFeeForPiId !== paymentIntentId ||
      feeMetadata.type !== 'wallet_topup_fee' ||
      feeMetadata.topupWalletTxId !== walletTx.id ||
      amountInCents(feeMetadata.creditAmount) !== amountInCents(creditAmount) ||
      amountInCents(feeMetadata.chargeAmount) !== amountInCents(topupMeta.chargeAmount) ||
      percentInThousandths(feeMetadata.feePercent) !== percentInThousandths(feePercent) ||
      feeMetadata.nonRefundable !== true
    ) {
      throw new TopupConfirmationError('Existing platform-fee row does not match the expected financial effect. Manual reconciliation required.', 'PLATFORM_FEE_MISMATCH')
    }
    feeTxId = fee.id
  }

  return {
    walletTxId:          walletTx.id,
    creditAmount,
    feeTxId,
    feeAmount:           hasFeeSplit ? feeAmount : 0,
    wasAlreadyConfirmed,
  } satisfies TopupConfirmResult
}

// ΓöÇΓöÇ OUTER LAYER: opens its own transaction ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

/**
 * confirmWalletTopup ΓÇö the transaction-opening layer.
 *
 * Accepts a PrismaClient (root client). Opens a SERIALIZABLE transaction,
 * then calls confirmWalletTopupInTx.
 *
 * Used by wallet-add, which has no open transaction.
 * Do NOT call this from inside an existing $transaction block.
 *
 * @param db    PrismaClient root client (not a transaction client).
 * @param input Confirmation parameters.
 */
export async function confirmWalletTopup(
  db: PrismaClient,
  input: ConfirmTopupInput,
): Promise<TopupConfirmResult> {
  return db.$transaction(
    tx => confirmWalletTopupInTx(tx, input),
    { isolationLevel: 'Serializable', timeout: 15000 },
  )
}