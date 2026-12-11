import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { localDateTimeToUTC, resolveTimezone, timezoneFromState, DEFAULT_TIMEZONE } from '@/lib/utils/timezone';
import { checkBufferConflict } from '@/lib/booking/checkBufferConflict';
import { withSerializableRetry } from '@/lib/utils/transaction-retry';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const reserveSlotSchema = z.object({
  providerId: z.string(),
  date: z.string(),
  time: z.string(),
  duration: z.number(),
  sessionId: z.string() // Unique session ID for this booking flow
});

/**
 * Parse date (YYYY-MM-DD) and time (HH:MM) into UTC Date objects that correctly
 * represent Perth wall-clock time (AWST = UTC+8, no DST).
 *
 * e.g. "2026-07-15" + "09:00" → 2026-07-15T01:00:00Z (UTC equivalent of 9am Perth)
 *
 * Using new Date(date + 'T' + time + '+08:00') is the correct approach — it parses
 * the string as Perth local time and converts to UTC internally.
 * Do NOT use new Date(date + 'T00:00:00').setHours(...) — that uses the server's
 * local timezone (UTC on Vercel), shifting all Perth times by 8 hours.
 */
async function parseInstructorDateTime(providerId: string, date: string, time: string, durationMinutes: number) {
  const instructor = await prisma.provider.findUnique({
    where: { id: providerId },
    select: {
      timezone: true,
      state: true,
      bookingBufferMinutes: true,
      enableTravelTime: true,
      travelTimeMinutes: true,
    },
  });

  const instructorTimezone = instructor
    ? resolveTimezone(instructor.timezone) !== DEFAULT_TIMEZONE
      ? resolveTimezone(instructor.timezone)
      : timezoneFromState(instructor.state)
    : DEFAULT_TIMEZONE;

  const startDateTime = localDateTimeToUTC(date, time, instructorTimezone);
  const endDateTime = new Date(startDateTime.getTime() + durationMinutes * 60 * 1000);

  // Compute effective gap so callers can expand conflict windows
  const bufferMins  = instructor?.bookingBufferMinutes ?? 0;
  const travelMins  = instructor?.enableTravelTime ? (instructor.travelTimeMinutes ?? 0) : 0;
  const effectiveGapMinutes = Math.max(bufferMins, travelMins);

  return { startDateTime, endDateTime, effectiveGapMinutes };
}

/**
 * In-transaction availability checks for a reservation attempt.
 * Runs entirely on the provided transaction client so the subsequent
 * reservation insert is atomic with these reads under SERIALIZABLE isolation.
 *
 * Checks (symmetric gap rule against BOTH active holds and bookings):
 *   1. No other session's active reservation within the buffer clearance.
 *   2. No existing booking within the buffer clearance (shared helper).
 */
async function assertSlotReservable(
  tx: any,
  providerId: string,
  sessionId: string,
  startDateTime: Date,
  endDateTime: Date,
  effectiveGapMinutes: number,
  now: Date,
): Promise<void> {
  // PAY-H-04 Layer 1: delete expired rows that overlap the target interval,
  // scoped so the GiST constraint cannot fire on logically-expired holds.
  await tx.slotReservation.deleteMany({
    where: {
      providerId,
      expiresAt: { lt: now },
      AND: [
        { startTime: { lt: endDateTime } },
        { endTime:   { gt: startDateTime } },
      ],
    },
  });

  // Reservation-vs-reservation, widened symmetrically by the provider's gap:
  // two holds closer together than the required buffer cannot coexist.
  const existingReservation = await tx.slotReservation.findFirst({
    where: {
      providerId,
      sessionId: { not: sessionId },
      expiresAt: { gt: now },
      AND: [
        { startTime: { lt: new Date(endDateTime.getTime()   + effectiveGapMinutes * 60_000) } },
        { endTime:   { gt: new Date(startDateTime.getTime() - effectiveGapMinutes * 60_000) } },
      ],
    },
    select: { id: true },
  });

  if (existingReservation) {
    const err = new Error('Slot is temporarily reserved by another user');
    (err as any).code = 'RESERVATION_CONFLICT';
    throw err;
  }

  // Booking-vs-hold buffer clearance — the production symmetric rule.
  const bookingConflict = await checkBufferConflict(tx, {
    providerId,
    startTime:           startDateTime,
    endTime:             endDateTime,
    effectiveGapMinutes,
  });

  if (bookingConflict) {
    const err = new Error('Slot falls within the required buffer gap around an existing booking');
    (err as any).code = 'BUFFER_CONFLICT';
    throw err;
  }
}

/**
 * POST - Reserve a slot temporarily (10 minutes)
 *
 * Concurrency contract:
 *   The availability checks and the reservation insert run inside ONE
 *   SERIALIZABLE transaction wrapped in withSerializableRetry. Two
 *   simultaneous reservation attempts for slots closer together than the
 *   provider's buffer cannot both pass: the transaction that commits second
 *   is aborted with P2034 and retried; on retry it observes the winner's
 *   hold and is rejected with 409. The GiST exclusion constraint remains
 *   the exact-overlap backstop (23P01 → 409).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const data = reserveSlotSchema.parse(body);

    const { startDateTime, endDateTime, effectiveGapMinutes } = await parseInstructorDateTime(
      data.providerId,
      data.date,
      data.time,
      data.duration
    );

    const now = new Date();
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 10);

    // General hygiene cleanup stays outside the reservation transaction —
    // it is idempotent maintenance and does not gate availability.
    await prisma.slotReservation.deleteMany({
      where: { providerId: data.providerId, expiresAt: { lt: now } },
    });

    let reservation: any;
    try {
      reservation = await withSerializableRetry(
        () => prisma.$transaction(async (tx) => {
          await assertSlotReservable(
            tx,
            data.providerId,
            data.sessionId,
            startDateTime,
            endDateTime,
            effectiveGapMinutes,
            now,
          )

          return tx.slotReservation.create({
            data: {
              providerId: data.providerId,
              startTime: startDateTime,
              endTime: endDateTime,
              sessionId: data.sessionId,
              expiresAt,
            },
          })
        }, { isolationLevel: 'Serializable' }),
        { operationName: 'check-and-reserve' },
      )
    } catch (txError: any) {
      // Lost the race after retry exhaustion — the other hold won.
      if (txError?.code === 'P2034') {
        return NextResponse.json({
          success: false,
          available: false,
          reason: 'Slot is temporarily reserved by another user',
        }, { status: 409 });
      }
      // PAY-H-04 Layer 3: GiST exclusion constraint fired (PostgreSQL 23P01).
      if (
        txError?.message?.includes('23P01') ||
        txError?.message?.includes('SlotReservation_no_overlap')
      ) {
        return NextResponse.json({
          success: false,
          available: false,
          reason: 'Slot is temporarily reserved by another user',
        }, { status: 409 });
      }
      // Gap-rule rejections surfaced by the in-transaction checks.
      if (txError?.code === 'RESERVATION_CONFLICT' || txError?.code === 'BUFFER_CONFLICT') {
        return NextResponse.json({
          success: false,
          available: false,
          reason: txError.message,
        }, { status: 409 });
      }
      throw txError;
    }

    return NextResponse.json({
      success: true,
      available: true,
      expiresAt: expiresAt.toISOString(),
      message: 'Slot reserved for 10 minutes',
      reservationId: reservation.id
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 });
    }
    console.error('Reserve slot error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * DELETE - Release a reserved slot
 * Only allows releasing if the session owns it (sessionId matches)
 */
export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const providerId = searchParams.get('providerId');
    const date = searchParams.get('date');
    const time = searchParams.get('time');
    const duration = searchParams.get('duration');
    const sessionId = searchParams.get('sessionId');

    if (!providerId || !date || !time || !duration || !sessionId) {
      return NextResponse.json({ error: 'Missing parameters' }, { status: 400 });
    }

    // Reserve the slot in database (10 minutes) — DELETE handler
    const { startDateTime: delStart, endDateTime: delEnd } = await parseInstructorDateTime(
      providerId,
      date,
      time,
      parseInt(duration)
    );

    // Find and delete the reservation only if sessionId matches (ownership check)
    const result = await prisma.slotReservation.deleteMany({
      where: {
        providerId,
        startTime: delStart,
        endTime: delEnd,
        sessionId
      }
    });

    if (result.count > 0) {
      return NextResponse.json({ success: true, message: 'Slot released' });
    }

    return NextResponse.json(
      { success: false, message: 'Slot not found or not owned by session' },
      { status: 404 }
    );
  } catch (error) {
    console.error('Release slot error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
