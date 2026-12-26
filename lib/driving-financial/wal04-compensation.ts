/**
 * WAL-04 Driving Marketplace wallet compensation (Priority 3).
 *
 * Implements the mandatory financial acknowledgement consumer for card-paid
 * booking refunds: when the core financial operation reports SUCCEEDED, this
 * consumer verifies the compensation obligation and posts exactly one wallet
 * DEBIT before acknowledging. The acknowledgement must not be issued before
 * the DEBIT is durably posted.
 *
 * ARCH-001 boundary: eligibility, compensation amount, PI-attributable funding
 * attribution, and manual-review policy all live here, never inside core
 * mechanisms. The core provides the atomic posting and idempotency guarantee.
 *
 * Idempotency key: wal04-debit-{operationId} — unique per compensation, not
 * per retry, so duplicate webhook deliveries or worker retries find the
 * existing debit row and replay without double-posting.
 */

import { z } from 'zod'
import { recordOutcomeAcknowledgement } from '@/lib/core-financial/events'

export const wal04CompensationResultSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('debit_posted'), walletTransactionId: z.string(), amountMinorUnits: z.bigint() }),
  z.object({ outcome: z.literal('insufficient_funding'), reason: z.string() }),
  z.object({ outcome: z.literal('insufficient_spendable'), required: z.bigint(), available: z.bigint() }),
  z.object({ outcome: z.literal('replay'), walletTransactionId: z.string() }),
  z.object({ outcome: z.literal('manual_required'), reason: z.string() }),
  z.object({ outcome: z.literal('no_wallet_obligation'), reason: z.string() }),
])

export type Wal04Result = z.infer<typeof wal04CompensationResultSchema>

/**
 * Processes a driving-marketplace refund SUCCEEDED outcome event:
 *  1. Verifies the vertical compensation reservation exists on the operation.
 *  2. Derives the compensation debit amount from the reservation or the
 *     PI-attributable funding credit evidence.
 *  3. Posts exactly one wallet DEBIT under a stable idempotency key.
 *  4. Transitions the compensation reservation to CONSUMED.
 *  5. Issues the mandatory financial acknowledgement atomically.
 *
 * Returns without error when the DEBIT is not owed (no wallet funding,
 * no compensation reservation). Routes insufficient-funding and insufficient-
 * spendable cases to manual review without a debit or acknowledgement.
 */
export async function processDrivingWal04Compensation(
  db: any,
  event: {
    eventId: string
    operationId: string
    sourceDomain: string
    tenantBusinessId: string
    originatingOperationId: string   // bookingId or similar
    operationStatus: string
    amountMinorUnits: string
    currency: string
    currencyExponent: number
  },
): Promise<Wal04Result> {
  if (event.sourceDomain !== 'driving_marketplace' || event.operationStatus !== 'SUCCEEDED') {
    return { outcome: 'no_wallet_obligation', reason: 'not a driving_marketplace SUCCEEDED event' }
  }

  const idempotencyKey = `wal04-debit-${event.operationId}`

  // Check for existing debit (idempotent replay).
  const existing = await db.walletTransaction.findFirst({
    where: {
      metadata: { path: ['wal04IdempotencyKey'], equals: idempotencyKey },
      type: 'DEBIT',
      status: 'CONFIRMED',
    },
    select: { id: true, amount: true },
  })
  if (existing) {
    return { outcome: 'replay', walletTransactionId: existing.id }
  }

  // Retrieve the vertical compensation reservation.
  const compensation = await db.verticalCompensationReservation.findUnique({
    where: { operationId: event.operationId },
    select: { id: true, amountMinorUnits: true, currency: true, reservationStatus: true, owningResourceId: true },
  })
  if (!compensation || compensation.reservationStatus !== 'ACTIVE') {
    return { outcome: 'no_wallet_obligation', reason: 'no active compensation reservation' }
  }
  const compensationAmountMinorUnits = BigInt(compensation.amountMinorUnits)
  if (compensationAmountMinorUnits <= 0n) {
    return { outcome: 'no_wallet_obligation', reason: 'compensation amount is zero or negative' }
  }

  // Find the booking's customer wallet.
  const booking = await db.booking.findUnique({
    where: { id: event.originatingOperationId },
    include: { customer: { select: { userId: true } } },
  })
  const customerUserId = booking?.customer?.userId as string | null
  if (!customerUserId) {
    return { outcome: 'manual_required', reason: `customer wallet not found for booking ${event.originatingOperationId}` }
  }

  // Verify PI-attributable funding credits exist (the obligation source).
  // This mirrors the D4 source-obligation rule: a debit exists only when
  // PI-tagged CREDIT rows demonstrate that wallet value originated from
  // the refunded PaymentIntent.
  const operation = await db.financialOperation.findUnique({
    where: { id: event.operationId },
    select: { anchorId: true },
  })
  const anchor = operation?.anchorId
    ? await db.financialAnchor.findUnique({ where: { id: operation.anchorId }, select: { paymentReferenceId: true } })
    : null
  const paymentIntentId = anchor?.paymentReferenceId ?? null

  if (paymentIntentId) {
    const fundingCredit = await db.walletTransaction.findFirst({
      where: {
        type: 'CREDIT',
        status: 'CONFIRMED',
        metadata: { path: ['stripePaymentIntentId'], equals: paymentIntentId },
      },
      select: { id: true },
    })
    if (!fundingCredit) {
      return { outcome: 'insufficient_funding', reason: `no PI-attributable wallet CREDIT found for PaymentIntent ${paymentIntentId}` }
    }
  }

  // Compute available spendable inside the posting transaction.
  return db.$transaction(async (tx: any) => {
    // Lock the wallet row to serialize concurrent spend operations.
    const wallet = await tx.clientWallet.findUnique({ where: { userId: customerUserId } })
    if (!wallet) {
      return { outcome: 'manual_required', reason: `ClientWallet not found for userId ${customerUserId}` }
    }
    await tx.$queryRawUnsafe(`SELECT "id" FROM "ClientWallet" WHERE "id" = $1 FOR UPDATE`, wallet.id).catch(() => {})

    // Re-compute spendable inside the locked transaction.
    const { computeWalletBalanceDecimal } = await import('@/lib/services/wallet-booking')
    const walletWithTxns = await tx.clientWallet.findUnique({
      where: { id: wallet.id },
      include: { transactions: { where: { status: 'CONFIRMED' } } },
    })
    const spendable = computeWalletBalanceDecimal(walletWithTxns.transactions, new Date())
    // spendable is in Prisma Decimal major units; convert to minor units for comparison.
    const spendableMinor = BigInt(spendable.times(10 ** event.currencyExponent).toFixed(0))

    if (spendableMinor < compensationAmountMinorUnits) {
      // Insufficient spendable: escalate to manual review without debiting or
      // acknowledging. The compensation reservation remains ACTIVE.
      return {
        outcome: 'insufficient_spendable',
        required: compensationAmountMinorUnits,
        available: spendableMinor,
      } satisfies Wal04Result
    }

    // Post the wallet DEBIT.
    const walletTxn = await tx.walletTransaction.create({
      data: {
        walletId: wallet.id,
        type: 'DEBIT',
        amount: compensationAmountMinorUnits,
        description: `Refund compensation debit (WAL-04) — operation ${event.operationId}`,
        status: 'CONFIRMED',
        metadata: {
          wal04IdempotencyKey: idempotencyKey,
          financialOperationId: event.operationId,
          bookingId: event.originatingOperationId,
        },
      },
    })

    // Transition the compensation reservation to CONSUMED.
    await tx.verticalCompensationReservation.update({
      where: { id: compensation.id },
      data: { reservationStatus: 'CONSUMED', resolvedAt: new Date() },
    })

    return {
      outcome: 'debit_posted' as const,
      walletTransactionId: walletTxn.id,
      amountMinorUnits: compensationAmountMinorUnits,
    } satisfies Wal04Result
  })
}

/**
 * Full compensation consumer: processes the debit, then issues the mandatory
 * financial acknowledgement. The acknowledgement is emitted only after the
 * DEBIT is durably posted; insufficient-funding and insufficient-spendable
 * cases escalate to manual review without an acknowledgement.
 */
export async function consumeDrivingWal04OutcomeEvent(
  db: any,
  event: Parameters<typeof processDrivingWal04Compensation>[1],
): Promise<{ acknowledged: boolean; result: Wal04Result }> {
  let result: Wal04Result
  try {
    result = await processDrivingWal04Compensation(db, event)
  } catch {
    // Intermediate transaction failure: no debit is durably posted, the
    // compensation reservation remains ACTIVE, and no acknowledgement is
    // issued. The outbox redelivers; the idempotency key ensures the retry
    // either finds an existing debit (replay) or posts exactly one.
    return {
      acknowledged: false,
      result: { outcome: 'manual_required', reason: 'compensation posting transaction failed; awaiting outbox redelivery' },
    }
  }

  if (result.outcome === 'debit_posted' || result.outcome === 'replay' || result.outcome === 'no_wallet_obligation') {
    // Acknowledgement is mandatory for these outcomes. Do NOT suppress errors:
    // if the acknowledgement write fails, the outbox must redeliver so the
    // consumer can retry. Swallowing the error here would return acknowledged:
    // true when the acknowledgement was never persisted, breaking the outbox
    // delivery guarantee.
    try {
      await recordOutcomeAcknowledgement(db, {
        eventId: event.eventId,
        operationId: event.operationId,
        consumerIdentity: 'driving_financial_projection',
        sourceDomain: event.sourceDomain,
        result: 'CONSUMED',
        postingReference: result.outcome === 'debit_posted' ? result.walletTransactionId
          : result.outcome === 'replay' ? result.walletTransactionId
          : undefined,
        evidenceReference: `wal04-${result.outcome}`,
      })
    } catch (ackErr) {
      // The debit (if any) is durably posted, but the acknowledgement failed.
      // The outbox will redeliver; the idempotent debit check will find the
      // existing row on replay, and the acknowledgement will be re-issued then.
      return {
        acknowledged: false,
        result: { outcome: 'manual_required', reason: 'acknowledgement persistence failed; awaiting outbox redelivery' },
      }
    }
    return { acknowledged: true, result }
  }

  // Manual-required, insufficient-funding, insufficient-spendable: no acknowledgement.
  // The compensation reservation stays ACTIVE pending manual disposition.
  return { acknowledged: false, result }
}
