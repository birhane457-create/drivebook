import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { stripeService, stripe } from '@/lib/services/stripe';
import { smsService } from '@/lib/services/sms';
import { recordFullRefund } from '@/lib/services/ledger-operations';
import { checkPermission } from '@/lib/rbac/checkPermission';
import { PERM } from '@/lib/rbac/permissions';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: { transactionId: string } }
) {
  try {
    const session = await getServerSession(authOptions);
    // F-08 FIX: Use checkPermission (not requirePermission) to get full result for maxRefundAmount enforcement
    const check = await checkPermission(session, PERM.FINANCE_DISPUTES_MANAGE);
    if (!check.allowed) return check.response;

    let amount, reason, deductFromInstructor;
    
    // Handle empty request body
    try {
      const body = await req.json();
      amount = body.amount;
      reason = body.reason;
      deductFromInstructor = body.deductFromInstructor;
    } catch (e) {
      // Empty body is okay, we'll use defaults
      amount = null;
      reason = null;
      deductFromInstructor = false;
    }
    
    const transactionId = params.transactionId;

    // Get transaction details
    const transaction = await (prisma as any).transaction.findUnique({
      where: { id: transactionId },
      include: {
        booking: {
          include: { customer: true,
            provider: {
              include: {
                user: true
              }
            }
          }
        }
      }
    });

    if (!transaction) {
      return NextResponse.json({ error: 'Transaction not found' }, { status: 404 });
    }

    if (transaction.status !== 'COMPLETED') {
      return NextResponse.json({ error: 'Can only refund completed transactions' }, { status: 400 });
    }

    if (!transaction.stripePaymentIntentId) {
      return NextResponse.json({ error: 'No payment intent found' }, { status: 400 });
    }

    // ── Phase F: payment-mode guard ────────────────────────────────────────────
    // Refund authority is DriveBook only while the booking was paid on the
    // platform Stripe account. A DIRECT-mode provider's transaction must never
    // be refunded through this route (money movement belongs to the business
    // under the phase-2 model). Fail closed with 503, mirroring the booking
    // creation guards.
    if (transaction.booking?.provider?.paymentMode === 'DIRECT') {
      return NextResponse.json(
        {
          error: 'Direct payment mode is not yet available. This transaction cannot be refunded through DriveBook.',
          code: 'PAYMENT_MODE_NOT_IMPLEMENTED',
        },
        { status: 503 }
      );
    }

    // ── Phase F: prior-refund accounting and replay detection ─────────────────
    // Refund rows for this transaction carry metadata.originalTransactionId, so
    // netting is scoped to THIS transaction even on bookings with multiple
    // payment/refund history. A JSON path filter matches the metadata key.
    const priorRefundRows = await (prisma as any).transaction.findMany({
      where: {
        type: 'REFUND',
        metadata: { path: ['originalTransactionId'], equals: transactionId },
      },
      select: { id: true, amount: true, status: true, stripeRefundId: true },
    }).catch(() => [] as any[]);

    const priorRefunded = priorRefundRows.reduce(
      (sum: number, r: any) => sum + Math.abs(Number(r.amount ?? 0)),
      0
    );
    const originalAmount = Number(transaction.amount);
    const remainingRefundable =
      Math.round((originalAmount - priorRefunded) * 100) / 100;

    if (remainingRefundable <= 0.005) {
      return NextResponse.json(
        {
          error: `Transaction has already been fully refunded ($${priorRefunded.toFixed(2)} of $${originalAmount.toFixed(2)}).`,
          code: 'ALREADY_FULLY_REFUNDED',
        },
        { status: 409 }
      );
    }

    // ── Phase F requirements 4/5: replay detection, then amount resolution ────
    // Replay BEFORE amount validation: an accidental resubmission of the MOST
    // RECENTLY issued refund must return the existing refund — even when later
    // partials have consumed the remaining balance (which would otherwise trip
    // the exceeds-remaining rejection below). Matching is restricted to the
    // latest refund row so a legitimately repeated amount on a NEW sequential
    // partial (e.g. $30 → $40 → $30) is never mistaken for a replay.
    const requestedAmount = amount != null ? Number(amount) : remainingRefundable
    const latestRefundRow = priorRefundRows[priorRefundRows.length - 1]
    const centsEqual = (row: any, requested: number) =>
      Math.round(Math.abs(Number(row?.amount ?? 0)) * 100) === Math.round(requested * 100)
    if (latestRefundRow?.stripeRefundId && centsEqual(latestRefundRow, requestedAmount)) {
      return NextResponse.json({
        success: true,
        replay: true,
        refund: {
          refundId: latestRefundRow.stripeRefundId,
          amount: Math.abs(Number(latestRefundRow.amount ?? 0)),
          status: 'succeeded',
        },
        message: 'This refund was already processed — returning the existing refund.',
      })
    }

    // Amount resolution: default to the REMAINING refundable balance (not the
    // original amount) so sequential partial refunds stay capped at the charge.
    const refundAmount = Math.round(
      Math.min(requestedAmount, remainingRefundable) * 100
    ) / 100;

    if (!(refundAmount > 0)) {
      return NextResponse.json(
        { error: `Refund amount must be positive. Remaining refundable: $${remainingRefundable.toFixed(2)}.` },
        { status: 400 }
      );
    }
    if (amount != null && requestedAmount > remainingRefundable + 0.005) {
      return NextResponse.json(
        {
          error: `Refund amount ($${requestedAmount.toFixed(2)}) exceeds the remaining refundable amount ($${remainingRefundable.toFixed(2)}) for this transaction (original $${originalAmount.toFixed(2)}, already refunded $${priorRefunded.toFixed(2)}).`,
          code: 'REFUND_EXCEEDS_REMAINING',
        },
        { status: 400 }
      );
    }

    // MM-05-C FIX: Atomic gate — CAS prevents concurrent admin refund requests both
    // passing the status check and both calling Stripe.
    const claimed = await (prisma as any).transaction.updateMany({
      where: { id: transactionId, status: 'COMPLETED' },
      data: { status: 'REFUNDING' },
    });
    if (claimed.count === 0) {
      return NextResponse.json(
        { error: 'Transaction is not in a refundable state (may already be processing)' },
        { status: 409 }
      );
    }

    // Determine refund amount (full-remaining or partial — resolved above under
    // Phase F caps; nothing further to derive here).

    // F-08 FIX: Enforce maxRefundAmount for non-SUPER_ADMIN users
    // SUPER_ADMIN: no limit (isSuperAdmin = true, staffMember = null)
    // ADMIN with maxRefundAmount = 0: cannot refund anything
    // ADMIN with maxRefundAmount = 500: can refund up to $500
    // ADMIN with maxRefundAmount = null: treated as 0 (no refunds)
    if (!check.isSuperAdmin && check.staffMember) {
      const limit = check.staffMember.maxRefundAmount != null 
        ? Number(check.staffMember.maxRefundAmount) 
        : 0;
      
      if (refundAmount > limit) {
        return NextResponse.json({
          error: `Refund amount ($${refundAmount.toFixed(2)}) exceeds your authorized limit of $${limit.toFixed(2)}. Contact a SUPER_ADMIN for refunds above this amount.`,
          maxAllowed: limit,
          requested: refundAmount,
        }, { status: 403 });
      }
    }

    // MM-05-C FIX: Use raw stripe client with deterministic idempotency key to prevent
    // duplicate Stripe refund objects on concurrent or retried admin requests.
    // Phase F requirement 4: the key is suffixed with the refund sequence for
    // this transaction AND the amount in cents. Sequential partial refunds of
    // different amounts therefore produce DISTINCT keys (and distinct Stripe
    // refund objects), while a retried identical request replays the same key
    // only for its own sequence position; the replay check above additionally
    // short-circuits identical resubmissions after commit.
    const refundSeq = priorRefundRows.length;
    const rawRefundResult = await stripe.refunds.create(
      {
        payment_intent: transaction.stripePaymentIntentId,
        amount: Math.round(refundAmount * 100),
        reason: 'requested_by_customer',
        metadata: { transactionId, adminId: session!.user!.id, reason: reason || 'Admin refund' },
      },
      { idempotencyKey: `admin-refund-${transactionId}-${refundSeq}-${Math.round(refundAmount * 100)}` }
    );
    const refund = { refundId: rawRefundResult.id, amount: rawRefundResult.amount / 100, status: rawRefundResult.status };

    // MM-05-C / MM-07: Wrap all post-Stripe DB writes atomically.
    // REFUND_ISSUED must commit with the status change — if it fails, the whole
    // block fails together and the catch handler reverts REFUNDING→COMPLETED so
    // the admin can retry safely (Stripe will return the same refund via idempotency key).
    let refundTransaction: any;
    await prisma.$transaction(async (tx) => {
      // Create refund transaction record
      refundTransaction = await (tx as any).transaction.create({
        data: {
          bookingId: transaction.bookingId,
          providerId: transaction.providerId,
          type: 'REFUND',
          amount: -refundAmount,
          platformFee: 0,
          providerPayout: 0,
          status: 'COMPLETED',
          stripeRefundId: refund.refundId,
          description: reason || 'Refund processed by admin',
          metadata: {
            originalTransactionId: transactionId,
            deductFromInstructor: deductFromInstructor || false,
            // Phase F: replay/caps metadata
            requestedAmount: refundAmount,
            refundSeq,
            remainingAfter:
              Math.round((remainingRefundable - refundAmount) * 100) / 100,
          },
        },
      });

      // Update original transaction status — terminal REFUNDED only when this
      // refund exhausts the remaining balance; otherwise the transaction stays
      // COMPLETED so further sequential partial refunds remain possible
      // (Phase F requirement 4). Prior-refund netting guarantees the aggregate
      // never exceeds the original charge (requirement 5).
      const remainingAfter =
        Math.round((remainingRefundable - refundAmount) * 100) / 100;
      await (tx as any).transaction.update({
        where: { id: transactionId },
        data: { status: remainingAfter <= 0.005 ? 'REFUNDED' : 'COMPLETED' },
      });

      // MM-07/MM-05-C: Write REFUND_ISSUED atomically so handleChargeRefunded()
      // is guaranteed to see this marker and skip writing a duplicate REFUND_SYNCED.
      // Uses tx directly (not appendLedgerEntry) to stay inside this transaction.
      if (transaction.bookingId) {
        await tx.ledgerEntry.create({
          data: {
            type: 'REFUND_ISSUED',
            amount: -refundAmount,
            currency: 'AUD',
            referenceId: transaction.bookingId,
            referenceType: 'BOOKING',
            providerId: transaction.providerId ?? undefined,
            description: `Admin transaction refund — $${refundAmount.toFixed(2)} (ref: ${refund.refundId})`,
            metadata: { stripeRefundId: refund.refundId, transactionId, adminId: session!.user!.id, source: 'adminTransactionRefund' } as any,
          },
        });
      }
    });

    // ── Phase F: proportional allocation + card-destination ledger ────────────
    // Compute the refund's fee/payout split ONCE (proportional to the original
    // transaction split) and reuse it for both the ledger reversal and the
    // instructor deduction cap below.
    const refundPlatformFee = transaction.platformFee > 0
      ? Math.round((refundAmount * transaction.platformFee / originalAmount) * 100) / 100
      : 0;
    const refundInstructorPayout = transaction.providerPayout > 0
      ? Math.round((refundAmount * transaction.providerPayout / originalAmount) * 100) / 100
      : 0;

    // Requirement 2: recordFullRefund with destination 'card' — the client-side
    // ledger entry routes to STRIPE_CLEARING, NOT CLIENT_WALLET. The Stripe
    // refund already returned the money to the customer's card; a wallet credit
    // on top would double-pay the customer.
    try {
      await recordFullRefund({
        refundId: refundTransaction.id,
        bookingId: transaction.bookingId,
        userId: transaction.booking?.customer?.userId || 'UNKNOWN',
        providerId: transaction.providerId,
        totalAmount: refundAmount,
        platformFee: refundPlatformFee,
        providerPayout: refundInstructorPayout,
        reason: reason || 'Admin refund',
        createdBy: session!.user!.id,
        destination: 'card',
      });
    } catch (ledgerErr) {
      console.error('Warning: Ledger entry failed for refund:', ledgerErr);
      // Log but don't fail the refund if ledger update fails (Stripe already processed it)
      // This should be investigated and retried
    }

    // ── Phase F requirement 3: instructor deduction capped at payout share ────
    // Previously the provider was debited the FULL refund amount, including the
    // platform-commission portion the provider never received. The deduction is
    // now bounded by this refund's proportional share of the stored payout
    // (refundInstructorPayout). When the original transaction carries no payout
    // (zero/commission-free rows), no deduction row is created at all.
    const instructorDeduction =
      transaction.providerPayout > 0 ? refundInstructorPayout : 0;

    if (deductFromInstructor && instructorDeduction > 0) {
      await (prisma as any).transaction.create({
        data: {
          providerId: transaction.providerId,
          type: 'COMMISSION',
          amount: -instructorDeduction,
          platformFee: 0,
          providerPayout: -instructorDeduction,
          status: 'PENDING',
          description: `Deduction for refund (capped at payout share): ${reason || 'Admin refund'}`,
          metadata: {
            refundTransactionId: transactionId,
            deductionReason: reason,
            refundAmount,
            payoutShareDeducted: instructorDeduction,
          }
        }
      });

      // Notify instructor
      if (transaction.booking?.provider?.phone) {
        await smsService.sendSMS({
          to: transaction.booking.provider.phone,
          message: `A refund of $${refundAmount.toFixed(2)} was processed for your booking. Your payout share deduction is $${instructorDeduction.toFixed(2)} and will be applied to your next payout. Reason: ${reason || 'Admin refund'}`
        });
      }
    }

    // Notify client
    if (transaction.booking?.customer.phone) {
      await smsService.sendSMS({
        to: transaction.booking.customer.phone,
        message: `Your refund of $${refundAmount.toFixed(2)} has been processed and will be returned to your payment method within 5-10 business days.`
      });
    }

    return NextResponse.json({
      success: true,
      refund,
      message: 'Refund processed successfully'
    });
  } catch (error) {
    // MM-05-C FIX: Revert REFUNDING → COMPLETED so the refund remains retryable
    // Only revert if the Stripe call hasn't already succeeded (no rawRefundResult in scope).
    await (prisma as any).transaction.updateMany({
      where: { id: params.transactionId, status: 'REFUNDING' },
      data: { status: 'COMPLETED' },
    }).catch((revertErr: unknown) =>
      console.error('[REFUND] Failed to revert REFUNDING→COMPLETED:', revertErr)
    );
    console.error('Error processing refund:', error);
    return NextResponse.json(
      { error: 'Failed to process refund' },
      { status: 500 }
    );
  }
}
