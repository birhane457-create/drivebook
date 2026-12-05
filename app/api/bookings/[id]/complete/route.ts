import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { bookingActionRateLimit, checkRateLimit, getRateLimitIdentifier } from '@/lib/ratelimit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/bookings/[id]/complete
 *
 * Instructor (own booking) or admin marks an elapsed lesson as COMPLETED.
 *
 * Purpose (Option B policy): an elapsed CONFIRMED booking displays
 * "Past — Awaiting Confirmation" to the client until the instructor records
 * completion. Check-in is blocked for bookings older than 24 hours, so
 * instructors need a separate, deliberate completion action for lessons
 * where check-in was forgotten but the lesson DID take place.
 *
 * Financial integrity: sets checkOutTime so payout eligibility
 * (Booking.status COMPLETED + checkOutTime NOT NULL) works identically
 * to the normal check-out path. Payment records already exist — wallet
 * bookings were debited at booking time; Stripe bookings have a Transaction.
 *
 * Guards:
 *   - Only CONFIRMED bookings may be completed
 *   - Only ELAPSED lessons (endTime < now) — future lessons must be
 *     checked in/out normally or cancelled
 *   - NO_SHOW bookings cannot be "completed" here (distinct terminal outcome)
 */
export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Rate limiting
    const rlId = getRateLimitIdentifier(
      session.user.id,
      req.headers.get('x-forwarded-for'),
      'booking-action'
    );
    const rl = await checkRateLimit(bookingActionRateLimit, rlId);
    if (!rl.success) {
      return NextResponse.json({ error: rl.error }, { status: 429, headers: rl.headers });
    }

    const isAdmin = session.user.role === 'ADMIN' || session.user.role === 'SUPER_ADMIN';
    const providerId = session.user.providerId;

    if (!isAdmin && !providerId) {
      return NextResponse.json(
        { error: 'Unauthorized - must be admin or instructor' },
        { status: 403 }
      );
    }

    const { note } = await req.json().catch(() => ({ note: undefined }));

    // Scope instructors to their own bookings (IDOR guard)
    const bookingWhere: any = { id: params.id };
    if (!isAdmin) {
      bookingWhere.providerId = providerId;
    }

    const booking = await prisma.booking.findFirst({
      where: bookingWhere,
      include: {
        customer: { select: { id: true, userId: true } },
        provider: { select: {
          id: true, userId: true, name: true,
          approvalStatus: true, subscriptionStatus: true, trialEndsAt: true,
        } },
      },
    }) as any;

    if (!booking) {
      return NextResponse.json(
        { error: 'Booking not found or access denied' },
        { status: 404 }
      );
    }

    // Capability gate — mirrors canCheckInOut (canAct) from the permission engine:
    // manual completion is a booking action, same as check-in/check-out, and must
    // NOT be available to unapproved or unsubscribed providers. Enforced
    // server-side, not just in the dashboard UI.
    // Parity with the engine: TRIAL is active when trialEndsAt is null (never
    // set = not expired) OR still in the future — isTrialExpired() semantics.
    const p = booking.provider ?? {};
    const trialExpired = p.trialEndsAt ? new Date(p.trialEndsAt) < new Date() : false;
    const hasActiveSubscription =
      p.subscriptionStatus === 'ACTIVE' ||
      (p.subscriptionStatus === 'TRIAL' && !trialExpired);
    if (!isAdmin && (p.approvalStatus !== 'APPROVED' || !hasActiveSubscription)) {
      // Security audit record — the attempt was rejected; the normal
      // completion audit cannot record it because no completion occurred.
      try {
        await prisma.auditLog.create({
          data: {
            action: 'BOOKING_COMPLETION_DENIED',
            actorId: session.user.id,
            actorRole: 'PROVIDER',
            targetType: 'BOOKING',
            targetId: booking.id,
            success: false,
            metadata: {
              reason: 'BOOKING_ACTION_NOT_PERMITTED',
              approvalStatus: p.approvalStatus ?? null,
              subscriptionStatus: p.subscriptionStatus ?? null,
              attemptedAt: new Date().toISOString(),
            },
          },
        });
      } catch (auditErr) {
        console.error('Security audit log failed for completion denial', booking.id, auditErr);
      }

      return NextResponse.json(
        {
          error: 'Your account cannot perform booking actions right now (not approved or subscription inactive). Contact support to resolve past bookings.',
          code: 'BOOKING_ACTION_NOT_PERMITTED',
        },
        { status: 403 }
      );
    }

    // State gate: CONFIRMED or NO_SHOW can be completed.
    // NO_SHOW is included because the cron auto-assigns it after 3h with no check-in,
    // but the lesson may genuinely have taken place — the instructor can override.
    if (booking.status !== 'CONFIRMED' && booking.status !== 'NO_SHOW') {
      return NextResponse.json(
        {
          error: `Cannot complete a ${booking.status} booking. Only confirmed or no-show lessons can be marked completed.`,
        },
        { status: 422 }
      );
    }

    // Time gate: lesson must have ended
    const now = new Date();
    const endTime = booking.endTime ? new Date(booking.endTime) : null;
    if (!endTime || endTime > now) {
      return NextResponse.json(
        { error: 'This lesson has not ended yet. Use check-in / check-out during the lesson instead.' },
        { status: 422 }
      );
    }

    // Age cap: manual completion is blocked more than 14 days after the lesson.
    // Weekly payouts run on Tuesdays with a 48h buffer from checkOutTime.
    // 14 days (2 weekly cycles) gives instructors enough time to notice and
    // correct a missed check-in without delaying payout by more than one extra
    // week in the worst case. Beyond 14 days contact admin — the lesson cannot
    // be reliably recalled and may require dispute investigation.
    const daysSinceEnd = (now.getTime() - endTime.getTime()) / (1000 * 60 * 60 * 24);
    if (!isAdmin && daysSinceEnd > 14) {
      return NextResponse.json(
        {
          error: `This lesson ended ${Math.round(daysSinceEnd)} days ago. Manual completion is only available within 14 days of the lesson. Please contact support to resolve older bookings.`,
          code: 'COMPLETION_WINDOW_EXPIRED',
          daysSinceEnd: Math.round(daysSinceEnd),
        },
        { status: 422 }
      );
    }

    // Payment evidence check — reports whether confirmed payment evidence
    // exists for this booking. The payout builder requires a Transaction with
    // type BOOKING_PAYMENT and status SETTLED or COMPLETED, and applies its
    // OWN additional conditions (payout buffer from checkOutTime, offline
    // exclusion, dispute/reservation rules). This field proves only that
    // payment evidence exists — the payout builder remains the final
    // authority on actual payout eligibility.
    let paymentEvidence: {
      hasConfirmedPaymentEvidence: boolean;
      transactionStatus: string | null;
    };
    try {
      const tx = await prisma.transaction.findFirst({
        where: {
          bookingId: booking.id,
          type: 'BOOKING_PAYMENT',
          status: { in: ['SETTLED', 'COMPLETED'] },
        },
        select: { status: true },
      });
      paymentEvidence = {
        hasConfirmedPaymentEvidence: !!tx,
        transactionStatus: tx?.status ?? null,
      };
    } catch (e) {
      console.error('Payment evidence lookup failed', booking.id, e);
      paymentEvidence = { hasConfirmedPaymentEvidence: false, transactionStatus: null };
    }

    // Atomic update with idempotency guard
    const updated = await prisma.booking.updateMany({
      where: {
        id: booking.id,
        status: { in: ['CONFIRMED', 'NO_SHOW'] }, // allow both states
      },
      data: {
        status: 'COMPLETED',
        checkOutTime: now,
      } as any,
    });

    if (updated.count === 0) {
      // Concurrent modification — re-read for the current truth
      const fresh = await prisma.booking.findUnique({ where: { id: booking.id } });
      return NextResponse.json(
        {
          error: `Booking was already updated (current status: ${fresh?.status ?? 'unknown'}). Refresh your bookings list.`,
        },
        { status: 409 }
      );
    }

    // Audit log
    try {
      await prisma.auditLog.create({
        data: {
          action: 'BOOKING_COMPLETED',
          actorId: session.user.id,
          actorRole: isAdmin ? 'ADMIN' : 'PROVIDER',
          targetType: 'BOOKING',
          targetId: booking.id,
          success: true,
          metadata: {
            method: 'manual',
            note: note ?? null,
            elapsedHours: Math.round((now.getTime() - endTime.getTime()) / 3600000),
            hadCheckIn: !!booking.checkInTime,
            paymentEvidence,
          },
        },
      });
    } catch (auditErr) {
      console.error('Audit log failed for manual completion', booking.id, auditErr);
    }

    // Notify the client — their "Past — Awaiting Confirmation" clears and review unlocks
    if (booking.customer?.userId) {
      try {
        const { notifyClientBookingConfirmed } = await import('@/lib/services/notifications');
        await notifyClientBookingConfirmed(
          booking.customer.userId,
          booking.provider?.name ?? 'Your instructor',
          booking.id,
          new Date(booking.startTime ?? booking.createdAt),
        );
      } catch (notifErr) {
        console.error('Completion notification failed', booking.id, notifErr);
      }
    }

    return NextResponse.json({
      success: true,
      bookingId: booking.id,
      status: 'COMPLETED',
      checkOutTime: now.toISOString(),
      paymentEvidence,
      message: paymentEvidence.hasConfirmedPaymentEvidence
        ? 'Lesson completed. Confirmed payment on record — the payout run will apply its own buffer and eligibility rules.'
        : 'Lesson completed, but no confirmed payment record was found for this booking. It will not be included in payouts until payment is reconciled by an admin.',
    });
  } catch (error) {
    console.error('Manual booking completion error:', error);
    return NextResponse.json(
      { error: 'Failed to complete booking', details: error instanceof Error ? error.message : 'Unknown' },
      { status: 500 }
    );
  }
}
