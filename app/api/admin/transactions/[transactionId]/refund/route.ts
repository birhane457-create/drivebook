import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { stripeService, stripe } from '@/lib/services/stripe';
import { smsService } from '@/lib/services/sms';
import { recordFullRefund } from '@/lib/services/ledger-operations';
import { checkPermission } from '@/lib/rbac/checkPermission';
import { PERM } from '@/lib/rbac/permissions';
import { issueDrivingRefundOperation } from '@/lib/core-financial/driving-issues';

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
    // Idempotency-Key header: when supplied, the caller can safely retry a
    // refund request without risk of double-issuing. The key is stored in the
    // REFUND row's metadata and checked against all prior rows for this
    // transaction. This solves the delayed-retry problem where a later refund
    // of the same amount would otherwise be treated as a new refund.
    const callerIdempotencyKey = req.headers.get('Idempotency-Key')?.trim() || null
    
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

    // ── Phase F: payment-mode guard ────────────────────────────────────────────
    if (transaction.booking?.provider?.paymentMode === 'DIRECT') {
      return NextResponse.json(
        {
          error: 'Direct payment mode is not yet available. This transaction cannot be refunded through DriveBook.',
          code: 'PAYMENT_MODE_NOT_IMPLEMENTED',
        },
        { status: 503 }
      );
    }

    // ── Phase F: prior-refund fetch ───────────────────────────────────────────
    // F-REVIEW-01: query failures must abort — never default to empty-array.
    // F-REVIEW-05: deterministic ordering by (createdAt ASC, id ASC).
    // F-REVIEW-06: this fetch and the replay check intentionally run BEFORE
    // the transaction-status check. A delayed retry using a valid
    // callerIdempotencyKey must replay successfully even when the original
    // transaction has already moved to REFUNDED (fully consumed). The
    // transaction-status gate that follows only applies to NEW refund attempts.
    const priorRefundRows = await (prisma as any).transaction.findMany({
      where: {
        type: 'REFUND',
        metadata: { path: ['originalTransactionId'], equals: transactionId },
      },
      select: { id: true, amount: true, status: true, createdAt: true, metadata: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    // ── Phase F requirements 4/5: replay detection ────────────────────────────
    // Key-based replay (primary): search ALL prior refund rows for the caller's
    // key BEFORE enforcing transaction status. A REFUNDED transaction (fully
    // consumed) must still replay a previously committed partial using its key.
    if (callerIdempotencyKey) {
      // F-02a normalization: stripeRefundId is metadata-carried (legacy writer)
      // or resolved through the linked core FinancialOperation.
      for (const row of priorRefundRows as any[]) {
        (row as any).stripeRefundId = (row as any).metadata?.stripeRefundId ?? null
      }
      const keyMatchRow = priorRefundRows.find(
        (r: any) => r.metadata?.callerIdempotencyKey === callerIdempotencyKey
      )
      if (keyMatchRow?.stripeRefundId) {
        return NextResponse.json({
          success: true,
          replay: true,
          refund: {
            refundId: keyMatchRow.stripeRefundId,
            amount: Math.abs(Number(keyMatchRow.amount ?? 0)),
            status: 'succeeded',
          },
          message: 'This refund was already processed — returning the existing refund (matched by Idempotency-Key).',
        })
      }
      // F-REVIEW-06 safeguard: a matching key with no stripeRefundId indicates
      // an incomplete record — the refund row was created but the Stripe refund ID
      // was never stamped (partial DB failure after Stripe succeeded, or a row
      // written before the idempotency key mechanism was introduced with a null
      // stripeRefundId). Treat this as an unresolved conflict: refuse to initiate
      // another refund (which would risk double-refund) and surface the anomaly
      // for manual investigation.
      if (keyMatchRow) {
        return NextResponse.json(
          {
            error:
              `A refund record matching Idempotency-Key '${callerIdempotencyKey}' exists (id: ${keyMatchRow.id}) ` +
              `but has no Stripe refund ID. The original Stripe refund outcome is unknown. ` +
              `Investigate the existing record before attempting a new refund.`,
            code: 'REFUND_INCOMPLETE_RECORD',
            existingRefundRowId: keyMatchRow.id,
          },
          { status: 409 }
        )
      }
    } else {
      // Fallback: amount-match on the latest row only (backward compat — no key).
      const latestRefundRow = priorRefundRows[priorRefundRows.length - 1]
      ;(latestRefundRow as any).stripeRefundId = (latestRefundRow as any).metadata?.stripeRefundId ?? null
      const requestedCents = amount != null ? Math.round(Number(amount) * 100) : null
      const centsEqual = (row: any, cents: number) =>
        Math.round(Math.abs(Number(row?.amount ?? 0)) * 100) === cents
      const latestRefundId: string | null = latestRefundRow?.metadata?.stripeRefundId ?? null
      if (requestedCents !== null && latestRefundId && centsEqual(latestRefundRow, requestedCents)) {
        return NextResponse.json({
          success: true,
          replay: true,
          refund: {
            refundId: latestRefundId,
            amount: Math.abs(Number(latestRefundRow.amount ?? 0)),
            status: 'succeeded',
          },
          message: 'This refund was already processed — returning the existing refund.',
        })
      }
    }

    // ── Status gate (new refund attempts only) ────────────────────────────────
    // Replay paths above return before reaching here. Only enforce COMPLETED
    // for a genuinely new refund request.
    if (transaction.status !== 'COMPLETED') {
      return NextResponse.json({ error: 'Can only refund completed transactions' }, { status: 400 });
    }

    // PaymentIntent validation — required for new refunds only. A replay does
    // not create a new Stripe charge and must not be blocked by a missing PI
    // (the PI could have been archived by Stripe while the refund is still valid).
    if (!transaction.stripePaymentIntentId) {
      return NextResponse.json({ error: 'No payment intent found' }, { status: 400 });
    }

    // Remaining balance — computed here (after replay returned early) for use
    // in authorization, amount resolution, and cap checks below.
    const priorRefunded = priorRefundRows.reduce(
      (sum: number, r: any) => sum + Math.abs(Number(r.amount ?? 0)),
      0
    );
    const originalAmount = Number(transaction.amount);
    const remainingRefundable = Math.round((originalAmount - priorRefunded) * 100) / 100;
    // Update requestedAmount now that remainingRefundable is known (the initial
    // value of 0 was a placeholder used only by the replay check above).
    const requestedAmount = amount != null ? Number(amount) : remainingRefundable;

    if (remainingRefundable <= 0.005) {
      return NextResponse.json(
        {
          error: `Transaction has already been fully refunded ($${priorRefunded.toFixed(2)} of $${originalAmount.toFixed(2)}).`,
          code: 'ALREADY_FULLY_REFUNDED',
        },
        { status: 409 }
      );
    }

    // ── F-REVIEW-02: authorize BEFORE claiming ─────────────────────────────────
    // The staff refund-limit check previously ran AFTER the transaction was
    // claimed as REFUNDING. If it rejected (403), the transaction was stuck in
    // REFUNDING with no revert path. Authorization is now validated first so the
    // claim never happens for an unauthorized request.
    if (!check.isSuperAdmin && check.staffMember) {
      const limit = check.staffMember.maxRefundAmount != null
        ? Number(check.staffMember.maxRefundAmount)
        : 0;
      // Check against the REQUESTED amount, not the capped refundAmount (which
      // is derived from remainingRefundable), so a staff member cannot issue a
      // refund for the remaining balance when their limit is lower.
      const amountToCheck = amount != null ? Number(amount) : remainingRefundable;
      if (amountToCheck > limit) {
        return NextResponse.json({
          error: `Refund amount ($${amountToCheck.toFixed(2)}) exceeds your authorized limit of $${limit.toFixed(2)}. Contact a SUPER_ADMIN for refunds above this amount.`,
          maxAllowed: limit,
          requested: amountToCheck,
        }, { status: 403 });
      }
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

    // ── F-REVIEW-03: re-read refund history AFTER claiming ────────────────────
    // The prior-refund query above ran before the CAS claim. A concurrent
    // request could have committed a new REFUND row in the window between the
    // first read and this claim, leaving the sequence and remaining balance stale.
    // Re-reading inside the claimed state (while this request holds REFUNDING)
    // ensures the sequence and remaining are based on the latest committed data.
    // F-REVIEW-05: same deterministic ordering as the pre-claim query so the
    // last element is always the most recently created refund.
    const freshRefundRows = await (prisma as any).transaction.findMany({
      where: {
        type: 'REFUND',
        metadata: { path: ['originalTransactionId'], equals: transactionId },
      },
      select: { id: true, amount: true, status: true, createdAt: true, metadata: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // F-REVIEW-01: no catch — a failure here means we cannot safely proceed.
    // Revert the claim and surface a 500.

    const freshPriorRefunded = freshRefundRows.reduce(
      (sum: number, r: any) => sum + Math.abs(Number(r.amount ?? 0)),
      0
    );
    const freshRemaining = Math.round((originalAmount - freshPriorRefunded) * 100) / 100;

    if (freshRemaining <= 0.005) {
      // Another concurrent refund exhausted the balance while we were claiming.
      await (prisma as any).transaction.updateMany({
        where: { id: transactionId, status: 'REFUNDING' },
        data: { status: 'COMPLETED' },
      }).catch((e: unknown) => console.error('[REFUND] Failed to revert REFUNDING→COMPLETED after concurrent exhaustion:', e));
      return NextResponse.json(
        { error: 'Transaction was fully refunded by a concurrent request.', code: 'ALREADY_FULLY_REFUNDED' },
        { status: 409 }
      );
    }

    // Fresh sequence and amount — computed from the locked, current state.
    const refundSeq = freshRefundRows.length;
    const freshRefundAmount = Math.round(
      Math.min(requestedAmount, freshRemaining) * 100
    ) / 100;

    if (!(freshRefundAmount > 0)) {
      await (prisma as any).transaction.updateMany({
        where: { id: transactionId, status: 'REFUNDING' },
        data: { status: 'COMPLETED' },
      }).catch((e: unknown) => console.error('[REFUND] revert:', e));
      return NextResponse.json(
        { error: `Refund amount must be positive. Remaining refundable: $${freshRemaining.toFixed(2)}.` },
        { status: 400 }
      );
    }
    if (amount != null && requestedAmount > freshRemaining + 0.005) {
      await (prisma as any).transaction.updateMany({
        where: { id: transactionId, status: 'REFUNDING' },
        data: { status: 'COMPLETED' },
      }).catch((e: unknown) => console.error('[REFUND] revert:', e));
      return NextResponse.json(
        {
          error: `Refund amount ($${requestedAmount.toFixed(2)}) exceeds the remaining refundable amount ($${freshRemaining.toFixed(2)}) for this transaction.`,
          code: 'REFUND_EXCEEDS_REMAINING',
        },
        { status: 400 }
      );
    }

    // Use the fresh amount and sequence for all subsequent operations.
    const refundAmount = freshRefundAmount;

    // CRIT-2 core admission path (flag-gated). When enabled, the durable
    // FinancialOperation becomes the refund authority: no direct Stripe call,
    // no projection-side terminal writes, and the REFUNDING claim is released
    // pending worker execution and vertical acknowledgement.
    let coreOperationId: string | null = null
    try {
      const providerForTenant = await (prisma as any).provider.findUnique({
        where: { id: transaction.providerId },
        select: { businessId: true },
      })
      const coreIssue = await issueDrivingRefundOperation(prisma, {
        originatingOperationType: 'admin_transaction_refund',
        originatingOperationId: transactionId,
        callerScope: 'admin_route',
        actorType: 'ADMIN',
        actorId: session!.user!.id,
        tenantBusinessId: providerForTenant?.businessId ?? transaction.providerId,
        paymentIntentId: transaction.stripePaymentIntentId,
        chargeReferenceId: null,
        capturedMajorUnits: Number(transaction.amount ?? 0),
        refundMajorUnits: refundAmount,
        originalTransactionId: transactionId,
        bookingId: transaction.bookingId ?? null,
        reason: reason || 'Admin refund',
        idempotencyKey: callerIdempotencyKey
          ? `admin-refund-${transactionId}-${callerIdempotencyKey}`
          : `admin-refund-${transactionId}-${refundSeq}-${Math.round(refundAmount * 100)}`,
      })
      if (coreIssue.enabled) {
        coreOperationId =
          coreIssue.result.status === 'admitted' || coreIssue.result.status === 'replay' || coreIssue.result.status === 'manual_capacity'
            ? coreIssue.result.operationId
            : null
        await (prisma as any).transaction.updateMany({
          where: { id: transactionId, status: 'REFUNDING' },
          data: { status: 'COMPLETED' },
        }).catch((e: unknown) => console.error('[REFUND] core path claim release failed:', e))
        return NextResponse.json({
          success: true,
          coreOperation: {
            id: coreOperationId,
            state: coreIssue.result.status,
          },
          refund: { amount: refundAmount, status: 'pending_core_operation' },
          message: 'Refund admitted to the core financial operation service; execution follows worker activation.',
        })
      }
    } catch (coreErr: any) {
      console.error('[REFUND] core admission failed; falling back to legacy issuer:', coreErr?.code ?? coreErr?.message)
    }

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
          description: reason || 'Refund processed by admin',
          metadata: {
            originalTransactionId: transactionId,
            // F-02a: processor refund identity is metadata-carried; the linked
            // core operation (when present) is the authoritative history.
            stripeRefundId: refund.refundId,
            ...(coreOperationId ? { financialOperationId: coreOperationId } : {}),
            deductFromInstructor: deductFromInstructor || false,
            // Phase F: replay/caps metadata
            requestedAmount: refundAmount,
            refundSeq,
            remainingAfter:
              Math.round((remainingRefundable - refundAmount) * 100) / 100,
            // F-REVIEW-05 idempotency key: stored so a delayed retry with the
            // same key can find this row even after a subsequent refund of the
            // same amount. null when no key was supplied (backward compat).
            callerIdempotencyKey: callerIdempotencyKey ?? null,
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
