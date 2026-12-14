import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { z } from 'zod';
import { requireActiveSubscription } from '@/lib/middleware/subscriptionValidation';
import { localDateTimeToUTC, timezoneFromState, resolveTimezone, DEFAULT_TIMEZONE } from '@/lib/utils/timezone';
import { withSerializableRetry } from '@/lib/utils/transaction-retry';
import { checkBufferConflict } from '@/lib/booking/checkBufferConflict';

export const dynamic = 'force-dynamic';

const offlineBookingSchema = z.object({
  customerName: z.string().min(1).max(100),
  customerPhone: z.string().optional().default(''),
  customerEmail: z.string().email().optional(), // used only for platform client guard check
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^([0-1]?\d|2[0-3]):[0-5]\d$/),
  durationMinutes: z.number().min(30).max(480),
  pickupAddress: z.string().optional().default(''),
  notes: z.string().optional().default(''),
  offlinePaymentMethod: z.enum(['cash', 'bank_transfer', 'other']).optional(),
  offlineAmountPaid: z.number().nonnegative().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.providerId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // PRO+ gate
    const instructor = await prisma.provider.findUnique({
      where: { id: session!.user!.providerId },
      select: {
        subscriptionTier: true, hourlyRate: true, approvalStatus: true, isActive: true,
        timezone: true, state: true,
        bookingBufferMinutes: true, enableTravelTime: true, travelTimeMinutes: true,
        businessModel: true, paymentMode: true,
      },
    });
    if (!instructor) return NextResponse.json({ error: 'Instructor not found' }, { status: 404 });

    // Subscription / read-only gate
    const subCheck = await requireActiveSubscription(session!.user!.id);
    if (!subCheck.valid) {
      return NextResponse.json({ error: subCheck.message, requiresSubscription: true }, { status: 403 });
    }

    // Approval and active status gate — must be APPROVED and ACTIVE to create bookings
    if (
      instructor.approvalStatus !== 'APPROVED' ||
      instructor.isActive !== true
    ) {
      return NextResponse.json({
        error: instructor.isActive === false
          ? 'Your account has been deactivated. Contact support for assistance.'
          : 'Your account is pending approval. You can create bookings once an admin approves your application.',
        requiresApproval: instructor.approvalStatus !== 'APPROVED',
        requiresActivation: instructor.isActive === false,
      }, { status: 403 });
    }

    const tier = instructor.subscriptionTier ?? 'BASIC';
    if (tier === 'BASIC') {
      return NextResponse.json({
        error: 'Offline booking tracking requires PRO or above',
        upgradeRequired: true,
        upgradeUrl: '/dashboard/subscription',
      }, { status: 403 });
    }

    const body = await req.json();
    const data = offlineBookingSchema.parse(body);

    // ── Offline amount validation ─────────────────────────────────────────────
    // Offline bookings are self-reported (cash/bank transfer external to platform).
    // Set reasonable maximum to prevent earnings report fraud while preserving
    // legitimate use cases: discounts, free lessons, test prep ($150), packages ($1500).
    const MAX_OFFLINE_BOOKING_AMOUNT = 2000;
    
    if (data.offlineAmountPaid && data.offlineAmountPaid > MAX_OFFLINE_BOOKING_AMOUNT) {
      return NextResponse.json({
        error: `Offline booking amount ($${data.offlineAmountPaid.toFixed(2)}) exceeds platform maximum ($${MAX_OFFLINE_BOOKING_AMOUNT}). For lessons above this amount, please contact support.`,
        maxAllowed: MAX_OFFLINE_BOOKING_AMOUNT,
      }, { status: 400 });
    }

    // ── Platform client guard ─────────────────────────────────────────────────
    // Offline bookings are only for the instructor's pre-existing cash students.
    // If a client with this email already has a DriveBook account linked to this
    // instructor, they must book through the platform — not offline.
    // This prevents instructors from routing platform-acquired students to cash.
    if (data.customerEmail) {
      const existingClient = await prisma.customer.findFirst({
        where: {
          email: data.customerEmail,
          userId: { not: null },
          bookings: { some: { providerId: session!.user!.providerId } },
        },
        select: { id: true },
      });
      if (existingClient) {
        return NextResponse.json({
          error: 'This student has a DriveBook account linked to your profile. Please use a platform booking so they can pay through their wallet.',
          platformClientBlocked: true,
        }, { status: 403 });
      }
    }

    // Phase A (Section 15.A2): SaaS interim activation gate for offline bookings.
    {
      const { saasPaymentsBlocked, SAAS_PAYMENTS_BLOCKED_RESPONSE } = await import('@/lib/services/saas-gate')
      if (await saasPaymentsBlocked(instructor as any)) {
        return NextResponse.json(SAAS_PAYMENTS_BLOCKED_RESPONSE, { status: 503 })
      }
    }

    // Resolve the instructor's timezone — use stored value, fall back to state-derived, then Perth default
    const instructorTimezone = resolveTimezone(instructor.timezone) !== DEFAULT_TIMEZONE
      ? resolveTimezone(instructor.timezone)
      : timezoneFromState(instructor.state);

    // Convert local date+time to UTC using instructor's actual timezone
    const startTime = localDateTimeToUTC(data.date, data.time, instructorTimezone);
    if (isNaN(startTime.getTime())) {
      return NextResponse.json({ error: 'Invalid date or time format' }, { status: 400 })
    }
    const endTime = new Date(startTime.getTime() + data.durationMinutes * 60 * 1000)

    // Atomic: conflict check + booking creation inside a single transaction (prevents TOCTOU race)
    let booking: any
    try {
      const offlineGapMinutes = Math.max(
        instructor.bookingBufferMinutes ?? 0,
        instructor.enableTravelTime ? (instructor.travelTimeMinutes ?? 0) : 0,
      )
      booking = await withSerializableRetry(
        () => prisma.$transaction(async (tx) => {
        const conflict = await checkBufferConflict(tx, {
          providerId:          session!.user!.providerId!,
          startTime,
          endTime,
          effectiveGapMinutes: offlineGapMinutes,
        })

        if (conflict) throw new Error(`SLOT_CONFLICT:${conflict.id}`)

        return tx.booking.create({
          data: {
            providerId: session!.user!.providerId ,
            customerName: data.customerName,
            customerPhone: data.customerPhone || null,
            bookingType: 'LESSON',
            status: 'CONFIRMED',
            startTime,
            endTime,
            duration: data.durationMinutes,
            price: data.offlineAmountPaid ?? 0,
            platformFee: 0,
            providerPayout: data.offlineAmountPaid ?? 0,
            commissionRate: 0,
            isPaid: true,
            paidAt: new Date(),
            pickupAddress: data.pickupAddress || null,
            notes: data.notes || null,
            createdBy: 'provider',
            originalStartTime: startTime,
            source: 'offline',
            offlinePaymentMethod: data.offlinePaymentMethod ?? null,
            offlineAmountPaid: data.offlineAmountPaid ?? null,
            customerEmail: data.customerEmail ?? null,
          } as any,
        });
        }, { isolationLevel: 'Serializable' }),
        { operationName: 'offline-booking-create' },
      )
    } catch (txErr) {
      const msg = (txErr as Error).message
      if (msg?.startsWith('SLOT_CONFLICT:')) {
        const id = msg.split(':')[1]
        return NextResponse.json({
          error: 'This time slot conflicts with an existing booking or buffer gap',
          conflictingBookingId: id,
        }, { status: 409 });
      }
      if ((txErr as any)?.code === 'P2034') {
        return NextResponse.json({
          error: 'This time slot was claimed by another booking. Please try again.',
        }, { status: 409 });
      }
      throw txErr
    }

    // Audit log — offline bookings must be traceable for dispute resolution
    try {
      await prisma.auditLog.create({
        data: {
          action: 'BOOKING_CREATED',
          actorId: session!.user.id!,
          actorRole: 'provider',
          targetType: 'BOOKING',
          targetId: booking.id,
          success: true,
          metadata: {
            customerName: data.customerName,
            customerPhone: data.customerPhone || null,
            startTime: startTime.toISOString(),
            price: data.offlineAmountPaid ?? 0,
            paymentMethod: data.offlinePaymentMethod ?? null,
            source: 'offline',
          },
        },
      });
    } catch (auditErr) {
      console.error('Audit log failed for offline booking creation:', auditErr);
    }

    return NextResponse.json({ success: true, booking }, { status: 201 });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 });
    }
    console.error('Offline booking error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}