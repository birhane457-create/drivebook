/**
 * syncRefundEvidence — extracted, testable core of handleChargeRefunded.
 *
 * Contains exactly the logic that must be transaction-scoped and
 * advisory-lock-protected for U-2 correctness:
 *   1. PI advisory lock (first statement — READ COMMITTED snapshot refreshes
 *      after the lock is granted).
 *   2. WebhookEvent idempotency claim.
 *   3. Deduplication ledger read.
 *   4. Incremental delta calculation.
 *   5. REFUND_SYNCED LedgerEntry write (via tx).
 *   6. PlatformLedger.totalRefunded increment (via tx).
 *
 * Everything else in handleChargeRefunded (booking status, Transaction status,
 * AuditLog, non-critical alert) remains in the caller and is intentionally
 * excluded from this function.
 *
 * The function is exported so integration tests can call it directly against
 * a real PostgreSQL database without going through the full Next.js webhook
 * route.
 */

import { appendLedgerEntry, incrementLedger } from '@/lib/services/ledger-service'
import { withSerializableRetry } from '@/lib/utils/transaction-retry'

/** Options accepted by syncRefundEvidence. */
export type RefundSyncInput = {
  /** The Stripe charge id — recorded in metadata but not used for dedup. */
  chargeId: string
  /** The PaymentIntent id — used as the advisory-lock key. */
  piId: string
  /** The booking id — used as the dedup and ledger referenceId. */
  bookingId: string
  /** charge.amount_refunded / 100 (cumulative, in major units e.g. AUD dollars). */
  refundedAmount: number
  /** charge.refunded — true when the charge is fully refunded. */
  isFullRefund: boolean
  /** The idempotency key for the WebhookEvent row. */
  idempotencyKey: string
  /** The optional providerId for the LedgerEntry row. */
  providerId?: string | null
}

export type RefundSyncResult =
  | { status: 'written'; refundDelta: number }
  | { status: 'duplicate_event' }
  | { status: 'already_recorded' }

/**
 * Execute the advisory-lock-protected deduplication and REFUND_SYNCED write
 * inside a READ COMMITTED transaction.
 *
 * @param db   A Prisma client (or Prisma-compatible adapter) that supports
 *             `$transaction`, `ledgerEntry.findMany`, `webhookEvent.create`,
 *             and `platformLedger.upsert`.
 * @param input  The refund event details.
 */
export async function syncRefundEvidence(
  db: any,
  input: RefundSyncInput,
): Promise<RefundSyncResult> {
  const READ_COMMITTED_TX = {
    isolationLevel: 'ReadCommitted' as const,
    maxWait: 5000,
    timeout: 10000,
  }

  let result: RefundSyncResult = { status: 'already_recorded' }

  await withSerializableRetry(async () => {
    await db.$transaction(async (tx: any) => {
      // Step 1: PI advisory lock — must be the first statement so that the
      // subsequent deduplication read gets a fresh READ COMMITTED snapshot
      // that includes any REFUND_SYNCED row committed by the prior lock holder.
      const { acquirePaymentIntentProvenanceLock } =
        await import('@/lib/core-financial/provenance-lock')
      await acquirePaymentIntentProvenanceLock(tx, input.piId)

      // Step 2: WebhookEvent idempotency claim.
      // The unique index on idempotencyKey prevents duplicate processing.
      try {
        await tx.webhookEvent.create({
          data: {
            idempotencyKey: input.idempotencyKey,
            eventType: 'charge.refunded',
            stripeEventId: input.chargeId,
            metadata: {
              piId: input.piId,
              bookingId: input.bookingId,
              refundedAmount: input.refundedAmount,
            },
            processedAt: new Date(),
          },
        })
      } catch (err: any) {
        if (err?.code === 'P2002' || err?.code === '23505') {
          result = { status: 'duplicate_event' }
          return
        }
        throw err
      }

      // Step 3: Deduplication read — cumulative accounting.
      // Because we hold the advisory lock and use READ COMMITTED, this query
      // sees all rows committed by the prior lock holder.
      const existingRefunds = await tx.ledgerEntry.findMany({
        where: {
          referenceId: input.bookingId,
          type: { in: ['REFUND_ISSUED', 'REFUND_SYNCED', 'DISPUTE_LOST'] },
        },
        select: { amount: true },
      })
      const alreadyRecorded = existingRefunds.reduce(
        (sum: number, entry: any) => sum + Math.abs(Number(entry.amount) || 0),
        0,
      )

      // Step 4: Incremental delta.
      const refundDelta = Math.max(0, input.refundedAmount - alreadyRecorded)
      if (refundDelta <= 0.000001) {
        result = { status: 'already_recorded' }
        return
      }

      // Step 5: REFUND_SYNCED write — through tx (transactional).
      await appendLedgerEntry(
        {
          type: 'REFUND_SYNCED',
          amount: -refundDelta,
          referenceId: input.bookingId,
          referenceType: 'BOOKING',
          ...(input.providerId ? { providerId: input.providerId } : {}),
          description:
            `Out-of-band refund from Stripe Dashboard — $${input.refundedAmount.toFixed(2)}` +
            ` on charge ${input.chargeId}`,
          metadata: {
            stripeChargeId: input.chargeId,
            piId: input.piId,
            refundedAmount: input.refundedAmount,
            refundDelta,
            isFullRefund: input.isFullRefund,
          },
        },
        tx,
      )

      // Step 6: PlatformLedger increment — through tx (transactional).
      await incrementLedger({ totalRefunded: refundDelta }, tx)

      result = { status: 'written', refundDelta }
    }, READ_COMMITTED_TX)
  }, { operationName: 'sync-refund-evidence' })

  return result
}
