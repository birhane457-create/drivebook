/**
 * syncRefundEvidence — extracted, testable core of handleChargeRefunded.
 *
 * Contains the complete transaction-scoped, advisory-lock-protected refund
 * sync for U-2 correctness, in ONE database transaction:
 *   1. PI advisory lock (first statement — READ COMMITTED snapshot refreshes
 *      after the lock is granted).
 *   2. WebhookEvent idempotency claim.
 *   3. Deduplication ledger read.
 *   4. Incremental delta calculation.
 *   5. REFUND_SYNCED LedgerEntry write (via tx).
 *   6. PlatformLedger.totalRefunded increment (via tx).
 *   7. Booking status update and Transaction status update (via tx) —
 *      atomic with the financial writes so a status-update failure rolls
 *      back the ledger entry, the PlatformLedger increment AND the
 *      WebhookEvent idempotency claim, allowing Stripe retry to reprocess.
 *
 * After the transaction commits, the AuditLog insertion runs best-effort
 * OUTSIDE the transaction: an AuditLog failure is logged with context and
 * never rolls back or prevents the committed financial/status updates.
 *
 * Only the non-critical alert remains in the webhook handler, outside this
 * function.
 *
 * The function is exported so integration tests call the exact production
 * implementation used by the webhook handler.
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
  /**
   * When true, the Booking status update and Transaction status update run
   * inside the SAME transaction as the financial writes (steps 7 above).
   * The webhook handler always passes true; direct dedup-only callers (and
   * dedup-focused tests) may omit it.
   */
  applyStatusUpdates?: boolean
  /**
   * The Booking.status value observed before this transaction began
   * (prisma.booking.findUnique in the caller).  The CANCELLED transition is
   * applied only for CONFIRMED/PENDING_PAYMENT, matching the original guard.
   */
  bookingCurrentStatus?: string | null
}

export type RefundSyncResult =
  | { status: 'written'; refundDelta: number }
  | { status: 'duplicate_event' }
  | { status: 'already_recorded' }

/**
 * Execute the advisory-lock-protected deduplication, REFUND_SYNCED write,
 * PlatformLedger increment and Booking/Transaction status updates inside a
 * single READ COMMITTED transaction.
 *
 * A failure in any step — including the status updates — rolls back every
 * prior write in this transaction, including the WebhookEvent idempotency
 * claim, so a Stripe redelivery reprocesses the event from scratch.
 *
 * @param db   A Prisma client (or Prisma-compatible adapter) that supports
 *             `$transaction`, `$queryRawUnsafe`, `webhookEvent.create`,
 *             `ledgerEntry.findMany/create`, `platformLedger.upsert`,
 *             `booking.update`, `transaction.updateMany`, and
 *             `auditLog.create`.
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

      // Step 7: Booking/Transaction status updates — SAME transaction.
      // A failure here rolls back the ledger write, the PlatformLedger
      // increment and the WebhookEvent claim, so a Stripe retry reprocesses.
      if (input.applyStatusUpdates) {
        if (
          input.isFullRefund &&
          ['CONFIRMED', 'PENDING_PAYMENT'].includes(String(input.bookingCurrentStatus ?? ''))
        ) {
          await tx.booking.update({
            where: { id: input.bookingId },
            data: { status: 'CANCELLED' },
          })
        }
        await tx.transaction.updateMany({
          where: { bookingId: input.bookingId, status: 'SETTLED' },
          data: { status: 'REFUNDED', processedAt: new Date() },
        })
      }

      result = { status: 'written', refundDelta }
    }, READ_COMMITTED_TX)
  }, { operationName: 'sync-refund-evidence' })

  // Step 8: AuditLog — best-effort, AFTER the successful commit and outside
  // the transaction.  An AuditLog failure must never roll back or prevent
  // the committed financial and status updates; it is only logged with
  // context so operations can investigate the missing audit trail.
  if (result.status === 'written') {
    try {
      await db.auditLog.create({
        data: {
          action: 'REFUND_SYNCED',
          actorId: 'STRIPE',
          actorRole: 'SYSTEM',
          targetType: 'BOOKING',
          targetId: input.bookingId,
          success: true,
          metadata: {
            stripeChargeId: input.chargeId,
            piId: input.piId,
            refundedAmount: input.refundedAmount,
            refundDelta: result.refundDelta,
            isFullRefund: input.isFullRefund,
          },
        },
      })
    } catch (auditErr: any) {
      try {
        const { logger } = await import('@/lib/logger')
        logger.error('[REFUND SYNC] Audit log failed after committed refund sync', {
          bookingId: input.bookingId,
          piId: input.piId,
          stripeChargeId: input.chargeId,
          idempotencyKey: input.idempotencyKey,
          refundDelta: result.refundDelta,
          error: auditErr instanceof Error ? auditErr.message : String(auditErr),
        })
      } catch {
        // Logging itself failed — nothing further can be done best-effort.
      }
    }
  }

  return result
}
