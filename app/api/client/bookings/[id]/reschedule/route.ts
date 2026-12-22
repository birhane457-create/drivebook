/**
 * PUT /api/client/bookings/{id}/reschedule
 *
 * PAY-H-02 FIX: Financial logic delegated entirely to rescheduleBooking()
 * in booking-service.ts. This route handles auth, input parsing, and
 * response formatting only.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { rescheduleBooking } from '@/lib/services/booking-service';
import { notifyBookingRescheduled, notifyClientBookingRescheduled } from '@/lib/services/notifications';
import { getNotifChannels } from '@/lib/config/platform-settings';
import { assertSessionBookingMutationAccess } from '@/lib/booking/session-booking-authorization';

export const dynamic = 'force-dynamic';

interface RescheduleRequest {
  date?: string;
  time?: string;
  duration?: number;  // hours
  pickupLocation?: string;
}

export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body: RescheduleRequest = await request.json();
    const bookingId = params.id;

    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { provider: true, customer: true },
    }) as any;
    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    }

    const user = await prisma.user.findUnique({ where: { email: session!.user!.email } });
    if (!user || booking.customer?.userId !== user.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }

    if (!booking.startTime) {
      return NextResponse.json({ error: 'Booking has no start time' }, { status: 400 });
    }

    const now = new Date();
    const hoursUntilBooking = (new Date(booking.startTime).getTime() - now.getTime()) / 3_600_000;
    if (hoursUntilBooking < 12) {
      return NextResponse.json(
        { error: 'Cannot reschedule within 12 hours of lesson', hoursUntilBooking: Math.floor(hoursUntilBooking * 10) / 10 },
        { status: 400 }
      );
    }

    // Build new start/end times from request body
    // Use the instructor's timezone for the conversion so "10:30" means
    // 10:30 in Perth (or wherever the instructor operates), not server-local time.
    const instructorTz: string = booking.provider?.timezone
      || (booking.provider?.state ? booking.provider.state : null)
      || 'Australia/Perth';

    let newStartTime: Date = new Date(booking.startTime);
    let newEndTime: Date   = booking.endTime ? new Date(booking.endTime) : new Date(newStartTime.getTime() + 3_600_000);

    if (body.date || body.time) {
      const { localDateTimeToUTC, resolveTimezone } = await import('@/lib/utils/timezone');
      const date = body.date || newStartTime.toISOString().split('T')[0];  // fallback: UTC date (close enough for same-day)
      const time = body.time || (() => {
        // Extract time in the instructor's timezone so the fallback is also correct
        const parts = new Intl.DateTimeFormat('en-AU', {
          timeZone: resolveTimezone(instructorTz),
          hour: '2-digit', minute: '2-digit', hour12: false,
        }).formatToParts(newStartTime);
        const h = parts.find(p => p.type === 'hour')?.value ?? '00';
        const m = parts.find(p => p.type === 'minute')?.value ?? '00';
        return `${h}:${m}`;
      })();
      newStartTime = localDateTimeToUTC(date, time, resolveTimezone(instructorTz));
    }

    // Duration: caller may specify a new duration in hours; otherwise keep existing
    if (body.duration !== undefined) {
      newEndTime = new Date(newStartTime.getTime() + body.duration * 3_600_000);
    } else {
      const existingDurationMs = newEndTime.getTime() - new Date(booking.startTime).getTime();
      newEndTime = new Date(newStartTime.getTime() + existingDurationMs);
    }

    // BV-09 fix: validate the new time slot against the instructor's scheduling rules.
    // Uses STUDENT_ONLINE profile — enforces durations, working hours, min-advance,
    // availability exceptions, and buffer gap.
    const { validateBookingSubmission } = await import('@/lib/booking/validateBookingSubmission');
    const durationMinutesForValidation = Math.round((newEndTime.getTime() - newStartTime.getTime()) / 60000);
    const rescheduleValidation = await validateBookingSubmission({
      providerId: booking.providerId,
      profile: 'STUDENT_ONLINE',
      slots: [{ startUtc: newStartTime, durationMinutes: durationMinutesForValidation }],
    });
    if (!rescheduleValidation.ok) {
      const f = rescheduleValidation.failure as any;
      const httpStatus = f.code === 'BUFFER_CONFLICT' ? 409 : 400;
      return NextResponse.json(
        { error: f.message, code: f.code, ...(f.code === 'SHORT_NOTICE' ? { minAdvanceHours: f.minAdvanceHours } : {}) },
        { status: httpStatus },
      );
    }

    // Delegate all financial logic and atomicity to shared service
    const result = await rescheduleBooking(
      bookingId,
      { newStartTime, newEndTime, pickupAddress: body.pickupLocation || undefined },
      user.id,
      'CLIENT',
      (tx, currentBooking) => assertSessionBookingMutationAccess(tx, currentBooking, {
        userId: user.id,
        mode: 'customer',
      }),
    );

    if ('requiresConfirmation' in result) {
      return NextResponse.json(result, { status: 200 });
    }

    // Notifications (best-effort, after commit)
    try {
      const reschedChannels = getNotifChannels('BOOKING_RESCHEDULED');
      if (reschedChannels.inApp) {
        if (booking.provider?.userId) {
          await notifyBookingRescheduled(booking.provider.userId, booking.customer?.name || 'Client', bookingId, newStartTime);
        }
        await notifyClientBookingRescheduled(user.id, booking.provider?.name || 'Instructor', bookingId, newStartTime);
      }
    } catch (e) { console.error('Reschedule notification failed:', e); }

    return NextResponse.json({ success: true, booking: result });
  } catch (error: any) {
    const code = error?.code;
    if (code === 'SLOT_CONFLICT')              return NextResponse.json({ error: 'The new time conflicts with an existing booking.', code }, { status: 409 });
    if (code === 'INSUFFICIENT_BALANCE')       return NextResponse.json({ error: error.message, code }, { status: 400 });
    if (code === 'STRIPE_PAID_PRICE_CHANGE')   return NextResponse.json({ error: error.message, code }, { status: 409 });
    if (code === 'PACKAGE_DURATION_LOCKED')    return NextResponse.json({ error: error.message, code }, { status: 400 });
    if (code === 'CONCURRENT_RESCHEDULE')      return NextResponse.json({ error: error.message, code }, { status: 409 });
    if (code === 'UNAUTHORIZED')               return NextResponse.json({ error: error.message, code }, { status: 403 });
    if (code === 'INVALID_DURATION')           return NextResponse.json({ error: error.message, code }, { status: 400 });
    console.error('Client reschedule error:', error);
    return NextResponse.json({ error: 'Failed to reschedule booking' }, { status: 500 });
  }
}
