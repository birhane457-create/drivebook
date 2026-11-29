/**
 * P0-D: Stripe Transfer Reversal Handler
 * 
 * Handles transfer.reversed webhook events from Stripe Connect.
 * 
 * CRITICAL DISTINCTION: Reversal ≠ Failure
 * 
 * - transfer.failed: Transfer CREATION failed — money never left platform
 *   → Mark payout FAILED, re-credit totalReserved (money still owed)
 * 
 * - transfer.reversed: Transfer WAS successful, then CLAWED BACK by Stripe
 *   → Immutable reversal record, adjust ledger, alert admin, NO auto-retry
 *   → Money already left platform ledger, then returned — different accounting
 * 
 * Why reversal happens:
 * - Insufficient funds in recipient account (reverse debit attempt)
 * - Stripe-initiated reversal due to ToS violation
 * - Balance correction after dispute/chargeback
 * - Connected account closed/frozen
 * 
 * Recovery approach:
 * 1. Record reversal immutably (StripeTransferReversal)
 * 2. Adjust platform ledger atomically (money returned to platform)
 * 3. Keep original Payout record intact with original stripeTransferId
 * 4. Flag for admin review — do NOT auto-mark ELIGIBLE or create new payout
 * 5. Admin investigates why reversal happened before deciding recovery action
 * 6. Recovery is deliberate: admin creates new payout after resolving root cause
 */

import { prisma } from '@/lib/prisma';
import { appendLedgerEntry, incrementLedger } from './ledger-service';
import { logger } from '@/lib/logger';
import { withSerializableRetry } from '@/lib/utils/transaction-retry';
import Stripe from 'stripe';

// Serializable transaction config (matches webhook route pattern)
const SERIALIZABLE_TX = {
  isolationLevel: 'Serializable' as const,
  timeout: 10000,
};

/**
 * Record webhook event idempotently (inline implementation)
 * Re-uses pattern from webhook/route.ts
 */
async function recordWebhookEvent(
  tx: any,
  idempotencyKey: string,
  eventType: string,
  stripeEventId: string,
  metadata: any
) {
  await tx.webhookEvent.create({
    data: {
      idempotencyKey,
      eventType,
      stripeEventId,
      metadata,
      processedAt: new Date(),
    },
  });
}

interface TransferReversalMetadata {
  reversalId: string;
  transferId: string;
  amount: number;
  reversalType?: string;
  reason?: string;
  payoutId?: string;
  providerId?: string;
}

/**
 * Handle transfer.reversed webhook event
 * 
 * Records the reversal immutably and adjusts ledger atomically.
 * Does NOT modify the original Payout record or auto-create replacement payout.
 * 
 * @param reversal - Stripe TransferReversal object
 * @param idempotencyKey - Webhook event idempotency key
 */
export async function handleTransferReversed(
  reversal: Stripe.TransferReversal,
  idempotencyKey: string,
): Promise<void> {
  const reversalId = reversal.id; // trr_...
  const transferId = reversal.transfer as string; // tr_...
  const amount = reversal.amount / 100; // Convert cents to dollars
  const currency = reversal.currency.toUpperCase();

  logger.info(`[TRANSFER REVERSAL] Processing reversal ${reversalId} for transfer ${transferId} — $${amount.toFixed(2)}`);

  // Try to get metadata from the reversal event itself
  // Note: Stripe may not include full transfer object in reversal events
  let providerId: string | null = null;
  let payoutId: string | null = null;

  // Check if we can find the payout in our database using the transfer ID
  const existingPayout = await prisma.payout.findFirst({
    where: { stripeTransferId: transferId },
    select: { providerId: true, id: true },
  });

  if (existingPayout) {
    providerId = existingPayout.providerId;
    payoutId = existingPayout.id;
  }

  const metadata: TransferReversalMetadata = {
    reversalId,
    transferId,
    amount,
    reversalType: (reversal as any).type,
    reason: (reversal as any).reason,
    payoutId: payoutId ?? undefined,
    providerId: providerId ?? undefined,
  };

  await withSerializableRetry(async () => {
    await prisma.$transaction(async (tx) => {
      // 1. Record webhook event idempotently
      await recordWebhookEvent(tx, idempotencyKey, 'transfer.reversed', reversalId, metadata);

      // 2. Check if reversal already recorded (idempotency at reversal level)
      const existing = await tx.stripeTransferReversal.findUnique({
        where: { stripeReversalId: reversalId },
      });

      if (existing) {
        logger.info(`[TRANSFER REVERSAL] Reversal ${reversalId} already recorded — skipping duplicate`);
        return;
      }

      // 3. Record the reversal immutably
      await tx.stripeTransferReversal.create({
        data: {
          stripeReversalId: reversalId,
          stripeTransferId: transferId,
          stripeAccountId: null, // Not available without fetching full transfer from Stripe
          amount: reversal.amount, // Store in cents
          currency,
          reversalType: (reversal as any).type ?? null,
          reason: (reversal as any).reason ?? null,
          description: `Transfer reversal: ${(reversal as any).reason ?? 'unknown'}`,
          reversedAt: new Date(reversal.created * 1000),
          balanceTransactionId: reversal.balance_transaction as string | undefined,
          sourceTransactionId: reversal.source_refund as string | undefined,
          payoutId: payoutId ?? undefined,
          ledgerAdjustmentApplied: true, // Will be applied atomically below
          adminReviewed: false, // Requires admin investigation
          metadata: {
            stripeReversalId: reversalId,
            stripeTransferId: transferId,
            payoutId,
            providerId,
            // Store key reversal details as plain JSON (Stripe objects aren't directly serializable)
            reversalDetails: {
              amount: reversal.amount,
              currency: reversal.currency,
              created: reversal.created,
              id: reversal.id,
              transfer: typeof reversal.transfer === 'string' ? reversal.transfer : reversal.transfer?.id,
            },
          },
        },
      });

      // 4. Adjust platform ledger atomically
      // Money was debited from totalPaidOut when transfer was PAID
      // Now it's returned — credit back to totalReserved (still owed to instructor)
      await appendLedgerEntry({
        type: 'ADJUSTMENT',
        amount: amount, // Positive = crediting platform
        referenceId: reversalId,
        referenceType: 'ADJUSTMENT',
        providerId: providerId ?? undefined,
        description: `Transfer reversal ${reversalId} — $${amount.toFixed(2)} returned to platform, payout ${payoutId ?? 'unknown'} affected`,
        metadata: {
          stripeReversalId: reversalId,
          stripeTransferId: transferId,
          payoutId,
          providerId,
          reversalType: (reversal as any).type,
          reason: (reversal as any).reason,
        },
      });

      await incrementLedger({
        totalPaidOut: -amount, // Reverse the original payout debit
        totalReserved: amount, // Money still owed — now back in reserved pool
      });

      logger.info(
        `[TRANSFER REVERSAL] Recorded reversal ${reversalId} — ` +
        `$${amount.toFixed(2)} returned to platform ledger. ` +
        `Payout ${payoutId ?? 'unknown'} affected. Admin review required.`
      );

      // 5. Alert admin for review (non-blocking)
      // TODO: Implement admin notification system
      // - Email/Slack alert with reversal details
      // - Link to admin panel to review and decide recovery action
      // - Do NOT auto-create replacement payout — deliberate recovery only
    }, SERIALIZABLE_TX);
  }, { operationName: 'webhook-transfer-reversed' });

  // 6. Audit log (outside transaction — best-effort)
  try {
    await prisma.auditLog.create({
      data: {
        action: 'TRANSFER_REVERSED',
        actorId: 'STRIPE',
        actorRole: 'SYSTEM',
        targetType: 'PAYOUT',
        targetId: payoutId ?? 'unknown',
        metadata: {
          ...metadata,
          description: `Stripe reversed transfer ${transferId} (reversal ${reversalId}) — $${amount.toFixed(2)}. Admin review required.`,
        } as any,
      },
    });
  } catch (err) {
    logger.error(`[TRANSFER REVERSAL] Failed to create audit log for ${reversalId}:`, {
      error: err instanceof Error ? err.message : String(err),
      reversalId,
    });
  }

  logger.info(`[TRANSFER REVERSAL] Processing complete for ${reversalId}`);
}

/**
 * Handle multiple reversals on the same transfer (edge case)
 * 
 * Stripe can issue multiple partial reversals (trr_1, trr_2, ...) for the same transfer.
 * Each reversal is recorded separately with its own ledger adjustment.
 * 
 * Example:
 * - Transfer tr_123 for $1000 sent to instructor
 * - Reversal trr_A for $300 (partial dispute)
 * - Reversal trr_B for $700 (account closure)
 * 
 * Result:
 * - Two StripeTransferReversal records
 * - Two ADJUSTMENT ledger entries (+$300, +$700)
 * - totalPaidOut reduced by $1000 total
 * - totalReserved increased by $1000 total
 * - Original Payout record unchanged (preserves audit trail)
 */

/**
 * Query helper: Find all reversals for a given transfer
 */
export async function getReversalsForTransfer(stripeTransferId: string) {
  return await prisma.stripeTransferReversal.findMany({
    where: { stripeTransferId },
    orderBy: { reversedAt: 'asc' },
  });
}

/**
 * Query helper: Total amount reversed for a transfer
 */
export async function getTotalReversedAmount(stripeTransferId: string): Promise<number> {
  const reversals = await getReversalsForTransfer(stripeTransferId);
  return reversals.reduce((sum, r) => sum + r.amount, 0) / 100; // Convert cents to dollars
}

/**
 * Admin action: Mark reversal as reviewed
 * 
 * Called from admin panel after investigating why reversal happened.
 * Admin then decides whether to:
 * - Re-issue payout to same instructor (if reversal was platform error)
 * - Write off amount (if instructor account issue, ToS violation)
 * - Hold pending resolution (if dispute ongoing)
 */
export async function markReversalReviewed(
  reversalId: string,
  reviewedBy: string,
  notes: string,
): Promise<void> {
  await prisma.stripeTransferReversal.update({
    where: { id: reversalId },
    data: {
      adminReviewed: true,
      adminReviewedBy: reviewedBy,
      adminReviewedAt: new Date(),
      adminNotes: notes,
    },
  });

  logger.info(`[TRANSFER REVERSAL] Reversal ${reversalId} marked as reviewed by ${reviewedBy}`);
}
