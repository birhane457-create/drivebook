// @ts-nocheck
/**
 * Cron: Daily Stripe Reconciliation
 *
 * Runs five checks per run. Checks 1â€“4 are detection-only; Check 5 also
 * auto-repairs the narrow case of a missing booking.stripeRefundId.
 *
 *   1. Missing payments  â€” Stripe payment_intent.succeeded with no LedgerEntry(PAYMENT_COLLECTED)
 *   2. Missing transfers â€” PAID payout with stripeTransferId not found in Stripe
 *   3. Stuck payouts     â€” status = PROCESSING for > 10 minutes
 *   4. FinancialLedger gaps â€” confirmed bookings missing double-entry records
 *   5. Refund discrepancies â€” Stripe refunds vs booking.stripeRefundId and LedgerEntry coverage
 *      AUTO-REPAIR: writes missing stripeRefundId when booking is CANCELLED and mapping
 *                   is unambiguous. No ledger entries, wallet changes, or status changes.
 *      FLAG ONLY: all financial/ledger mismatches go to admin review.
 *
 * Results stored in ReconciliationReport. Idempotent alerting suppresses
 * repeat noise for already-flagged, unresolved discrepancies.
 *
 * Trigger: daily at 03:00 AWST (19:00 UTC) â€” configure in vercel.json
 * Auth: Bearer CRON_SECRET
 */

import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import Stripe from 'stripe';
import { prisma } from '@/lib/prisma';
import { sendAlert } from '@/lib/services/alert-service';
import { pingCronHealth, failCronHealth } from '@/lib/services/cron-health';

export const dynamic = 'force-dynamic';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2026-02-25.clover' });

// Payouts stuck in PROCESSING longer than this are flagged
const STUCK_THRESHOLD_MINUTES = 10;

export async function GET(req: NextRequest) {
  // â”€â”€ Auth â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  const authHeader = req.headers.get('authorization');
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // GP-REC-02 FIX: Database lease — holds the lock for the ENTIRE cron run.
  // Uses INSERT ... ON CONFLICT to atomically acquire or reject the lock.
  //   - INSERT returns 1 row: this run holds the lease.
  //   - ON CONFLICT (key still unexpired): another run is active — skip.
  //   - ON CONFLICT (key expired, prior crash): reclaim and proceed.
  // The lease is deleted in a finally block — always released, even on throw.
  const LOCK_KEY = 'reconciliation';
  const LOCK_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours staleness guard
  const lockedBy = `cron-${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + LOCK_EXPIRY_MS);

  const claimResult = await prisma.$queryRaw<Array<{ key: string }>>`
    INSERT INTO "CronLock" ("key", "lockedAt", "expiresAt", "lockedBy")
    VALUES (${LOCK_KEY}, NOW(), ${expiresAt}, ${lockedBy})
    ON CONFLICT ("key") DO UPDATE
      SET "lockedAt" = NOW(),
          "expiresAt" = ${expiresAt},
          "lockedBy"  = ${lockedBy}
      WHERE "CronLock"."expiresAt" < NOW()
    RETURNING "key"
  `;
  if (claimResult.length === 0) {
    return NextResponse.json({ skipped: true, reason: 'Another reconciliation run is in progress' });
  }

  // GP-REC-02 (fencing): verify this execution still owns the lease before
  // each mutation phase, and renew the expiry (heartbeat) while it runs.
  // If the lease expired and another run reclaimed it, this (stale) run
  // must STOP mutating financial records immediately.
  // Returns true when ownership is intact (and refreshes expiresAt).
  // Returns false when the lease was taken over — the caller must abort.
  const verifyLeaseOwnership = async (): Promise<boolean> => {
    try {
      const rows = await prisma.$queryRaw<Array<{ key: string }>>`
        UPDATE "CronLock"
        SET "expiresAt" = ${new Date(Date.now() + LOCK_EXPIRY_MS)}
        WHERE "key" = ${LOCK_KEY}
          AND "lockedBy" = ${lockedBy}
        RETURNING "key"
      `;
      return rows.length > 0;
    } catch {
      return false;
    }
  };
  const abortIfStale = async (): Promise<void> => {
    if (!(await verifyLeaseOwnership())) {
      throw new Error('LEASE_TAKEN_OVER: this reconciliation run is stale — another run has reclaimed the lease. Aborting to prevent duplicate financial mutations.');
    }
  };

  // Lease acquired — always release in finally.
  let releaseResult: NextResponse;
  // GP-REC-02: report is declared OUTSIDE the try so the catch block can
  // reference it even when the report creation itself failed (report === null).
  let report: { id: string } | null = null;
  try {  

  // â”€â”€ Determine window â€” last 25 hours (overlap to catch edge cases) â”€â”€â”€â”€â”€â”€â”€â”€
    const windowEnd = new Date();
    const windowStart = new Date(windowEnd.getTime() - 25 * 60 * 60 * 1000);

    // â”€â”€ Create report record (RUNNING) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    report = await (prisma as any).reconciliationReport.create({
      data: {
        status: 'RUNNING',
        windowStart,
        windowEnd,
      },
    });

    const flaggedMissingPayments: { stripePaymentIntentId: string; amount: number; created: number }[] = [];
    const flaggedMissingTransfers: { payoutId: string; payoutRef: string; stripeTransferId: string }[] = [];
    const flaggedStuckPayouts: { payoutId: string; payoutRef: string; stuckSinceMinutes: number }[] = [];

    let paymentsChecked = 0;
    let transfersChecked = 0;

    // â”€â”€ Check 1: Missing payments â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Pull Stripe payment_intents that succeeded in the window
    // and verify each has a corresponding LedgerEntry(PAYMENT_COLLECTED).
    // FIX #7: Auto-confirm clear-cut cases â€” bookings that are PENDING_PAYMENT
    // in DB but paid in Stripe, within 24h, with no ledger entry.
    // Anything ambiguous is still flagged for manual review.
    let hasMore = true;
    let startingAfter: string | undefined;
    let autoConfirmed = 0;

    while (hasMore) {
      // Fencing: renew the lease heartbeat and abort if taken over.
      // The Stripe pagination loop is the longest phase — check every page.
      await abortIfStale();
      const params: Stripe.PaymentIntentListParams = {
        limit: 100,
        created: {
          gte: Math.floor(windowStart.getTime() / 1000),
          lte: Math.floor(windowEnd.getTime() / 1000),
        },
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      };

      const page = await stripe.paymentIntents.list(params);

      for (const pi of page.data) {
        if (pi.status !== 'succeeded') continue;
        // P1-3 FIX: Verify currency belongs to this platform before processing.
        // A payment_intent from a shared Stripe account using a different currency
        // must never be auto-confirmed as an AUD booking payment.
        if (pi.currency !== 'aud') continue;
        paymentsChecked++;

        // Check for a LedgerEntry referencing this payment intent
        // LedgerEntry.referenceId is the bookingId â€” we match via metadata on the PI
        const bookingId = pi.metadata?.bookingId;
        if (!bookingId) continue; // wallet top-ups etc â€” skip

        const ledgerEntry = await prisma.ledgerEntry.findFirst({
          where: {
            type: 'PAYMENT_COLLECTED',
            referenceId: bookingId,
          },
        });

        if (!ledgerEntry) {
          // FIX #7: Auto-confirm if booking is PENDING_PAYMENT, within 24h, unambiguous.
          // Only auto-fix when ALL conditions are met â€” anything else goes to manual queue.
          const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
          const booking = bookingId
            ? await prisma.booking.findUnique({
                where: { id: bookingId },
                select: { id: true, status: true, createdAt: true, price: true, providerPayout: true },
              }) as any
            : null;

          const isAutoConfirmable =
            booking &&
            booking.status === 'PENDING_PAYMENT' &&
            booking.createdAt > twentyFourHoursAgo &&
            Math.abs((pi.amount / 100) - booking.price) < 0.02; // price matches within 2 cents

          if (isAutoConfirmable) {
            try {
              // GP-REC-01: All recovery writes in a single atomic transaction.
              // GP-REC-02: Conditional CAS — updateMany with status:'PENDING_PAYMENT'
              // guard prevents duplicate recovery if two cron runs overlap.
              const { appendLedgerEntry, incrementLedger } = await import('@/lib/services/ledger-service');
              await prisma.$transaction(async (tx) => {
                const updated = await tx.booking.updateMany({
                  where: { id: booking.id, status: 'PENDING_PAYMENT' },  // CAS: only proceed if still unconfirmed
                  data: { status: 'CONFIRMED', isPaid: true, paidAt: new Date(), paymentIntentId: pi.id } as any,
                });
                // 0 rows: booking was already confirmed (concurrent run or webhook). Skip ledger writes.
                if (updated.count === 0) return;
                await appendLedgerEntry({
                  type: 'PAYMENT_COLLECTED',
                  amount: pi.amount / 100,
                  referenceId: booking.id,
                  referenceType: 'BOOKING',
                  description: `Auto-reconciled: Stripe ${pi.id} — booking was PENDING_PAYMENT`,
                  metadata: { autoReconciled: true, stripePaymentIntentId: pi.id, reconReportId: report.id },
                }, tx);
                await incrementLedger({
                  totalCollected: pi.amount / 100,
                  totalReserved: booking.providerPayout ?? 0,
                }, tx);
                await tx.auditLog.create({
                  data: {
                    action: 'BOOKING_AUTO_RECONCILED',
                    actorId: 'SYSTEM_CRON',
                    actorRole: 'SYSTEM',
                    targetType: 'BOOKING',
                    targetId: booking.id,
                    success: true,
                    metadata: { stripePaymentIntentId: pi.id, amount: pi.amount / 100, reconReportId: report.id },
                  },
                });
              });
            } catch (autoErr) {
              console.error(`[RECONCILIATION] Auto-confirm failed for booking ${bookingId}:`, autoErr);
              flaggedMissingPayments.push({
                stripePaymentIntentId: pi.id,
                amount: pi.amount / 100,
                created: pi.created,
              });
            }
          } else {
            // Not auto-confirmable â€” flag for manual review
            flaggedMissingPayments.push({
              stripePaymentIntentId: pi.id,
              amount: pi.amount / 100,
              created: pi.created,
            });
          }
        }
      }

      hasMore = page.has_more;
      if (page.data.length > 0) {
        startingAfter = page.data[page.data.length - 1].id;
      } else {
        hasMore = false;
      }
    }

    // â”€â”€ Check 2: Missing transfers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // For every PAID payout with a stripeTransferId, verify the transfer exists in Stripe
    await abortIfStale();
    const paidPayouts = await prisma.payout.findMany({
      where: {
        status: 'PAID',
        stripeTransferId: { not: null },
        paidAt: { gte: windowStart, lte: windowEnd },
      },
      select: { id: true, payoutRef: true, stripeTransferId: true },
    });

    for (const payout of paidPayouts) {
      transfersChecked++;
      try {
        await stripe.transfers.retrieve(payout.stripeTransferId!);
        // If no error thrown, transfer exists â€” OK
      } catch (err: unknown) {
        const stripeErr = err as { code?: string };
        if (stripeErr?.code === 'resource_missing') {
          flaggedMissingTransfers.push({
            payoutId: payout.id,
            payoutRef: payout.payoutRef,
            stripeTransferId: payout.stripeTransferId!,
          });
        }
        // Other errors (network etc) â€” don't flag, just skip
      }
    }

    // â”€â”€ Check 3: Stuck payouts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const stuckCutoff = new Date(Date.now() - STUCK_THRESHOLD_MINUTES * 60 * 1000);
    await abortIfStale();
    const stuckPayouts = await prisma.payout.findMany({
      where: {
        status: 'PROCESSING',
        updatedAt: { lte: stuckCutoff },
      },
      select: { id: true, payoutRef: true, updatedAt: true },
    });

    for (const p of stuckPayouts) {
      const stuckSinceMinutes = Math.round((Date.now() - new Date(p.updatedAt).getTime()) / 60000);
      flaggedStuckPayouts.push({
        payoutId: p.id,
        payoutRef: p.payoutRef,
        stuckSinceMinutes,
      });
    }

    // â”€â”€ Check 4: FinancialLedger gaps â€” confirmed bookings missing ledger entries â”€â”€
    // Finds bookings that were confirmed in the window but have no FinancialLedger
    // entry for `booking-{id}-payment`. Backfills them automatically.
    // This catches transient failures from the webhook or booking routes.
    await abortIfStale();
    let ledgerGapsFound = 0;
    let ledgerGapsBackfilled = 0;

    try {
      const confirmedBookings = await prisma.booking.findMany({
        where: {
          status: { in: ['CONFIRMED', 'COMPLETED'] },
          isPaid: true,
          paidAt: { gte: windowStart, lte: windowEnd },
          bookingType: { not: 'PDA_TEST' as any }, // PDA_TEST handled separately
        },
        select: {
          id: true,
          price: true,
          platformFee: true,
          providerPayout: true,
          providerId: true,
          source: true,
          customer: { select: { userId: true } },
          transactions: {
            where: { type: 'BOOKING_PAYMENT', status: 'COMPLETED' },
            select: { amount: true, platformFee: true, providerPayout: true },
            take: 1,
          },
        },
        take: 200, // limit per run â€” larger sets caught on next run
      });

      const { recordBookingPayment } = await import('@/lib/services/ledger-operations');

      for (const bk of confirmedBookings) {
        // Check if FinancialLedger already has this entry (idempotency key)
        const existing = await (prisma as any).financialLedger.findUnique({
          where: { idempotencyKey: `booking-${bk.id}-payment` },
          select: { id: true },
        });

        if (!existing) {
          ledgerGapsFound++;
          const clientUserId = bk.customer?.userId;
          if (!clientUserId) continue;

          // E-REVIEW-03: Use actual charged amount from BOOKING_PAYMENT Transaction row.
          // For deposit-only SaaS quotes, bk.price is the full quote amount but only the
          // deposit was charged. Using bk.price would mis-state totalAmount and distort
          // the platform-fee/payout split in the ledger.
          const txRow = (bk as any).transactions?.[0]
          const chargedAmount = txRow ? Number(txRow.amount) : (bk as any).price.toNumber()
          const instrPayout   = txRow
            ? Number(txRow.providerPayout)
            : (bk.providerPayout != null ? Number(bk.providerPayout) : chargedAmount * 0.85)
          // ledger identity: totalAmount === platformFee + providerPayout
          // DISTINCTION: bk.platformFee = student-paid fee at package purchase (policy §2.2, not re-charged).
          // platFee here = DriveBook commission share deducted from lesson price to compute instructor payout.
          // Always derive from price - payout to keep the identity correct for all booking types.
          const platFee = parseFloat((chargedAmount - instrPayout).toFixed(2))

          try {
            await recordBookingPayment({
              bookingId:        bk.id,
              userId:           clientUserId,
              providerId:     bk.providerId,
              totalAmount:    chargedAmount,
              platformFee:      platFee,
              providerPayout: instrPayout,
              createdBy:        'RECONCILIATION_CRON',
            });
            ledgerGapsBackfilled++;
            console.log(`[RECONCILIATION] Backfilled FinancialLedger for booking ${bk.id}`);
          } catch (backfillErr: any) {
            // Duplicate idempotency key means it was written between our check and insert â€” OK
            if (!backfillErr?.message?.includes('idempotency')) {
              console.error(`[RECONCILIATION] Failed to backfill ledger for booking ${bk.id}:`, backfillErr?.message);
            }
          }
        }
      }
    } catch (ledgerCheckErr) {
      console.error('[RECONCILIATION] FinancialLedger gap check failed (non-critical):', ledgerCheckErr);
    }

    // â”€â”€ Check 5: Refund discrepancies (PAY-H-01 / INT-M-01A) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Enumerates Stripe refunds in the window and verifies each has a
    // corresponding DriveBook DB record. Two levels of action:
    //
    //   AUTO-REPAIR (narrow, safe):
    //     If booking.stripeRefundId is null but the booking is CANCELLED and
    //     the Stripe refund maps unambiguously to that booking (via PI metadata),
    //     write the missing stripeRefundId. This is a data-quality repair â€” the
    //     financial event (refund) already happened; we are only fixing a missing
    //     identifier field.
    //
    //   FLAG ONLY (financial mismatches):
    //     Any case where the ledger entries don't cover the refund amount, the
    //     booking has an unexpected status, or the Stripe refund is ambiguous.
    //     No ledger entries are created. No wallet debits/credits.
    //     No booking-status changes. Flagged for admin review only.
    //
    // Idempotency: the same discrepancy appearing in a previous unresolved run
    // is not re-alerted (compared against last successful run's flagged set).

    interface RefundDiscrepancy {
      stripeRefundId: string
      stripePaymentIntentId: string
      stripeAmountAud: number
      bookingId: string | null
      issue: string
      autoRepaired: boolean
    }

    const flaggedRefundDiscrepancies: RefundDiscrepancy[] = []
    // Fencing: verify lease ownership before the refund-mutation phase.
    await abortIfStale();
    let refundsChecked = 0
    let refundIdsRepaired = 0

    // Load the previous run's flagged refund set for idempotent alerting
    const prevRun = await (prisma as any).reconciliationReport.findFirst({
      where: { status: { in: ['WARNING', 'SUCCESS'] } },
      orderBy: { completedAt: 'desc' },
      select: { metadata: true },
    })
    const prevFlaggedRefundIds = new Set<string>(
      (prevRun?.metadata as any)?.flaggedRefundDiscrepancies?.map((d: RefundDiscrepancy) => d.stripeRefundId) ?? []
    )

    try {
      let refundHasMore = true
      let refundStartingAfter: string | undefined

      while (refundHasMore) {
        const refundParams: Stripe.RefundListParams = {
          limit: 100,
          created: {
            gte: Math.floor(windowStart.getTime() / 1000),
            lte: Math.floor(windowEnd.getTime() / 1000),
          },
          ...(refundStartingAfter ? { starting_after: refundStartingAfter } : {}),
        }

        const refundPage = await stripe.refunds.list(refundParams)

        for (const refund of refundPage.data) {
          // Only process succeeded refunds denominated in AUD
          if (refund.status !== 'succeeded') continue
          if (refund.currency !== 'aud') continue
          refundsChecked++

          const piId = typeof refund.payment_intent === 'string'
            ? refund.payment_intent
            : (refund.payment_intent as any)?.id
          if (!piId) continue  // no PI attached â€” cannot resolve to booking

          const refundAmountAud = refund.amount / 100

          // Resolve bookingId via PaymentIntent metadata
          let bookingId: string | null = null
          let resolvedPi: Awaited<ReturnType<typeof stripe.paymentIntents.retrieve>> | null = null
          try {
            resolvedPi = await stripe.paymentIntents.retrieve(piId, { expand: [] })
            bookingId = resolvedPi.metadata?.bookingId ?? null
          } catch {
            // PI retrieval failed â€” cannot resolve booking; flag but don't repair
            flaggedRefundDiscrepancies.push({
              stripeRefundId: refund.id,
              stripePaymentIntentId: piId,
              stripeAmountAud: refundAmountAud,
              bookingId: null,
              issue: 'pi_retrieval_failed',
              autoRepaired: false,
            })
            continue
          }

          if (!bookingId) {
            // Distinguish: PI has no metadata at all (unrelated Stripe transaction, skip
            // silently) vs PI has DriveBook metadata but no bookingId (wallet top-up,
            // SaaS checkout, subscription refund â€” not a booking refund, skip).
            // Only flag if PI has metadata keys suggesting a DriveBook booking context
            // (e.g. type=saas_booking, userId) but is missing bookingId â€” that signals an
            // incomplete metadata write worth investigating.
            const meta = resolvedPi?.metadata ?? {}
            const hasSuspiciousContext = Object.keys(meta).length > 0 &&
              !meta.bookingId &&
              (meta.type === 'saas_booking' || !!meta.userId || !!meta.providerId)

            if (hasSuspiciousContext) {
              flaggedRefundDiscrepancies.push({
                stripeRefundId: refund.id,
                stripePaymentIntentId: piId,
                stripeAmountAud: refundAmountAud,
                bookingId: null,
                issue: 'drivebook_pi_no_booking_id_in_metadata',
                autoRepaired: false,
              })
            }
            // Otherwise: unrelated PI (no metadata or clearly non-booking) â€” skip silently
            continue
          }

          // Load booking
          const booking = await prisma.booking.findUnique({
            where: { id: bookingId },
            select: { id: true, status: true, stripeRefundId: true },
          })

          if (!booking) {
            flaggedRefundDiscrepancies.push({
              stripeRefundId: refund.id,
              stripePaymentIntentId: piId,
              stripeAmountAud: refundAmountAud,
              bookingId,
              issue: 'booking_not_found',
              autoRepaired: false,
            })
            continue
          }

          // Check ledger: sum of all REFUND_ISSUED + REFUND_SYNCED entries for this booking
          const ledgerEntries = await prisma.ledgerEntry.findMany({
            where: {
              referenceId: bookingId,
              type: { in: ['REFUND_ISSUED', 'REFUND_SYNCED'] },
            },
            select: { amount: true, type: true },
          })
          // Amounts are stored as negative (money out); take absolute values
          const totalLedgerRefundAud = ledgerEntries.reduce(
            (sum, e) => sum + Math.abs(Number(e.amount)), 0
          )

          // â”€â”€ Case 1: stripeRefundId matches â€” check ledger coverage â”€â”€â”€â”€â”€â”€â”€â”€â”€
          if (booking.stripeRefundId === refund.id) {
            // Refund ID is already persisted. Check ledger coverage.
            // Allow 2 cent tolerance for rounding.
            if (refundAmountAud > totalLedgerRefundAud + 0.02) {
              flaggedRefundDiscrepancies.push({
                stripeRefundId: refund.id,
                stripePaymentIntentId: piId,
                stripeAmountAud: refundAmountAud,
                bookingId,
                issue: `ledger_undercounts_refund: stripe=${refundAmountAud} db=${totalLedgerRefundAud.toFixed(2)}`,
                autoRepaired: false,
              })
            }
            // If ledger covers it or exceeds it (partial refund represented): OK
            continue
          }

          // â”€â”€ Case 2: stripeRefundId is null â€” possible auto-repair â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
          if (booking.stripeRefundId === null) {
            // AUTO-REPAIR: only when booking is already CANCELLED and the PI
            // maps unambiguously to this booking. We are writing a missing
            // identifier, not creating a financial record.
            if (booking.status === 'CANCELLED') {
              try {
                await prisma.booking.update({
                  where: { id: bookingId },
                  data: { stripeRefundId: refund.id } as any,
                })
                refundIdsRepaired++
                console.log(
                  `[RECONCILIATION] Repaired missing stripeRefundId on booking ${bookingId} â† ${refund.id}`
                )

                // If ledger also undercounts, flag it â€” financial entries require
                // manual review; we only auto-repair the identifier field
                if (refundAmountAud > totalLedgerRefundAud + 0.02) {
                  flaggedRefundDiscrepancies.push({
                    stripeRefundId: refund.id,
                    stripePaymentIntentId: piId,
                    stripeAmountAud: refundAmountAud,
                    bookingId,
                    issue: `refund_id_repaired_but_ledger_gap: stripe=${refundAmountAud} db=${totalLedgerRefundAud.toFixed(2)}`,
                    autoRepaired: true,
                  })
                }
              } catch (repairErr) {
                console.error(
                  `[RECONCILIATION] Failed to repair stripeRefundId on booking ${bookingId}:`, repairErr
                )
                flaggedRefundDiscrepancies.push({
                  stripeRefundId: refund.id,
                  stripePaymentIntentId: piId,
                  stripeAmountAud: refundAmountAud,
                  bookingId,
                  issue: 'refund_id_repair_failed',
                  autoRepaired: false,
                })
              }
            } else {
              // Booking not CANCELLED â€” cannot safely determine if this is the
              // right refund; flag for admin
              flaggedRefundDiscrepancies.push({
                stripeRefundId: refund.id,
                stripePaymentIntentId: piId,
                stripeAmountAud: refundAmountAud,
                bookingId,
                issue: `refund_id_null_booking_not_cancelled: status=${booking.status}`,
                autoRepaired: false,
              })
            }
            continue
          }

          // â”€â”€ Case 3: stripeRefundId is a DIFFERENT value â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
          // Two distinct Stripe refund IDs for the same booking. Could be a
          // partial refund followed by another, or an integrity error.
          // Never auto-repair â€” flag for manual review.
          flaggedRefundDiscrepancies.push({
            stripeRefundId: refund.id,
            stripePaymentIntentId: piId,
            stripeAmountAud: refundAmountAud,
            bookingId,
            issue: `different_refund_id_on_booking: db=${booking.stripeRefundId}`,
            autoRepaired: false,
          })
        }

        refundHasMore = refundPage.has_more
        if (refundPage.data.length > 0) {
          refundStartingAfter = refundPage.data[refundPage.data.length - 1].id
        } else {
          refundHasMore = false
        }
      }
    } catch (check5Err) {
      console.error('[RECONCILIATION] Check 5 (refund discrepancies) failed (non-critical):', check5Err)
    }

    // Suppress alerts for discrepancies that were already flagged in the previous run
    // and remain unresolved â€” prevents alert fatigue from repeat noise.
    const newRefundDiscrepancies = flaggedRefundDiscrepancies.filter(
      d => !prevFlaggedRefundIds.has(d.stripeRefundId) || d.autoRepaired
    )

    // â”€â”€ Determine status â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const hasIssues =
      flaggedMissingPayments.length > 0 ||
      flaggedMissingTransfers.length > 0 ||
      flaggedStuckPayouts.length > 0 ||
      newRefundDiscrepancies.filter(d => !d.autoRepaired).length > 0;

    const finalStatus = hasIssues ? 'WARNING' : 'SUCCESS';

    // â”€â”€ Update report â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    await (prisma as any).reconciliationReport.update({
      where: { id: report.id },
      data: {
        status: finalStatus,
        completedAt: new Date(),
        paymentsChecked,
        missingPayments: flaggedMissingPayments.length,
        transfersChecked,
        missingTransfers: flaggedMissingTransfers.length,
        stuckPayouts: flaggedStuckPayouts.length,
        metadata: {
          flaggedMissingPayments,
          flaggedMissingTransfers,
          flaggedStuckPayouts,
          autoConfirmed,
          financialLedgerGapsFound:       ledgerGapsFound,
          financialLedgerGapsBackfilled:  ledgerGapsBackfilled,
          // Check 5 â€” refund discrepancies
          refundsChecked,
          refundIdsRepaired,
          flaggedRefundDiscrepancies,      // full set including suppressed repeats
          newRefundDiscrepancies,          // only new/newly-repaired (used for alert)
        },
      },
    });

    // â”€â”€ Console summary (picked up by Vercel logs) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    if (hasIssues) {
      const unresolvedRefundCount = newRefundDiscrepancies.filter(d => !d.autoRepaired).length
      console.warn(
        `[RECONCILIATION WARNING] Run ${report.id}: ` +
        `missingPayments=${flaggedMissingPayments.length}, ` +
        `missingTransfers=${flaggedMissingTransfers.length}, ` +
        `stuckPayouts=${flaggedStuckPayouts.length}` +
        (unresolvedRefundCount > 0 ? `, refundDiscrepancies=${unresolvedRefundCount}` : '') +
        (refundIdsRepaired > 0 ? `, refundIdsRepaired=${refundIdsRepaired}` : '') +
        (autoConfirmed > 0 ? `, autoConfirmed=${autoConfirmed}` : '') +
        (ledgerGapsBackfilled > 0 ? `, ledgerBackfilled=${ledgerGapsBackfilled}` : ''),
      );

      // Alert â€” non-blocking; only new discrepancies to avoid alert fatigue
      void sendAlert({
        type: 'RECONCILIATION_ISSUES',
        severity: 'WARNING',
        message:
          `Reconciliation issues detected â€” ` +
          `${flaggedMissingPayments.length} missing payments, ` +
          `${flaggedMissingTransfers.length} missing transfers, ` +
          `${flaggedStuckPayouts.length} stuck payouts` +
          (unresolvedRefundCount > 0 ? `, ${unresolvedRefundCount} refund discrepancies (new/unresolved)` : '') +
          (refundIdsRepaired > 0 ? `, ${refundIdsRepaired} refund IDs auto-repaired` : '') +
          (ledgerGapsFound > 0 ? `, ${ledgerGapsFound} FinancialLedger gaps (${ledgerGapsBackfilled} backfilled)` : ''),
        entityId: report.id,
        metadata: {
          reportId: report.id,
          missingPayments: flaggedMissingPayments.length,
          missingTransfers: flaggedMissingTransfers.length,
          stuckPayouts: flaggedStuckPayouts.length,
          refundDiscrepancies: unresolvedRefundCount,
          refundIdsRepaired,
          financialLedgerGapsFound:      ledgerGapsFound,
          financialLedgerGapsBackfilled: ledgerGapsBackfilled,
          windowStart: windowStart.toISOString(),
          windowEnd: windowEnd.toISOString(),
          newRefundDiscrepancies,
        },
      });
    } else {
      console.log(
        `[RECONCILIATION OK] Run ${report.id}: ` +
        `${paymentsChecked} payments, ${transfersChecked} transfers, ${refundsChecked} refunds checked` +
        (autoConfirmed > 0 ? `, ${autoConfirmed} auto-confirmed` : '') +
        (ledgerGapsBackfilled > 0 ? `, ${ledgerGapsBackfilled} ledger gaps backfilled` : '') +
        (refundIdsRepaired > 0 ? `, ${refundIdsRepaired} refund IDs repaired` : '') +
        ' â€” no new issues',
      );
    }

    await pingCronHealth('reconcile-stripe');
    releaseResult = NextResponse.json({
      success: true,
      reportId: report!.id,
      status: finalStatus,
      paymentsChecked,
      missingPayments: flaggedMissingPayments.length,
      transfersChecked,
      missingTransfers: flaggedMissingTransfers.length,
      stuckPayouts: flaggedStuckPayouts.length,
      autoConfirmed,
      financialLedgerGapsFound:      ledgerGapsFound,
      financialLedgerGapsBackfilled: ledgerGapsBackfilled,
      refundsChecked,
      refundIdsRepaired,
      refundDiscrepancies: newRefundDiscrepancies.filter(d => !d.autoRepaired).length,
    });
  } catch (error) {
    // Mark report FAILED so the lock is released — only if the report exists
    // (if report creation itself failed, report is null and there's nothing to mark)
    if (report) {
      await (prisma as any).reconciliationReport.update({
        where: { id: report.id },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          metadata: { error: error instanceof Error ? error.message : String(error) },
        },
      }).catch(() => {});
    }

    console.error('[RECONCILIATION FAILED]', error);
    await failCronHealth('reconcile-stripe', error);
    releaseResult = NextResponse.json(
      { error: error instanceof Error ? error.message : 'Reconciliation failed' },
      { status: 500 },
    );
  } finally {
    // GP-REC-02: Always release the CronLock lease so the next run can proceed.
    // Silently ignore errors — the 2-hour expiresAt is the safety net.
    await prisma.$queryRaw`DELETE FROM "CronLock" WHERE "key" = ${LOCK_KEY} AND "lockedBy" = ${lockedBy}`.catch(() => {});
  }
  return releaseResult!;
}
