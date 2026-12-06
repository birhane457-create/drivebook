import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { checkProviderEligible } from '@/lib/booking/checkProviderEligible';
import { z } from 'zod';
import { requireActiveSubscription } from '@/lib/middleware/subscriptionValidation';
import { availabilityService } from '@/lib/services/availability';
import { localDateTimeToUTC, resolveTimezone } from '@/lib/utils/timezone';
import { getBookingSettingsAsync } from '@/lib/config/platform-settings';

export const dynamic = 'force-dynamic';

const scheduleSchema = z.object({
  customerId: z.string(),
  testDate: z.string(),   // YYYY-MM-DD
  testTime: z.string(),   // HH:mm
  /**
   * Optional — identifies a configured PDA package.
   * When supplied the server derives authoritative price, duration and validates
   * the test centre against the config's linked centres.
   * When omitted the booking is standalone/offline: price comes from
   * the instructor's profile setting and the duration from their profile
   * or the 165-min WA standard fallback.
   */
  configId: z.string().optional(),
  testCentreId: z.string().optional(),
  // Fallback if no TestCentre record exists (manual/offline centre entry)
  testCenterName: z.string().optional(),
  testCenterAddress: z.string().optional(),
  /**
   * Instructor price adjustment — optional.
   * Server validates: 0 ≤ data.price ≤ platform maxPdaTestPrice ($500).
   * When supplied this becomes the final booking price regardless of the config
   * base price. When omitted the config/profile price is used as-is.
   */
  price: z.number().min(0).optional(),
  /** Optional free-text reason for a price adjustment (stored in audit). */
  priceAdjustmentReason: z.string().max(255).optional(),
  notes: z.string().optional(),
});

// GET — list all PDA test bookings for this instructor
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.providerId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const bookings = await prisma.booking.findMany({
      where: {
        providerId: session!.user!.providerId,
        bookingType: 'PDA_TEST',
        deletedAt: null,
      } as any,
      include: { customer: true },
      orderBy: { startTime: 'desc' },
    });

    const tests = bookings.map((b: any) => ({
      id: b.id,
      testDate: b.startTime,
      // Extract HH:mm directly from the UTC ISO string — avoids server TZ shifting the display time
      testTime: b.startTime
        ? new Date(b.startTime).toISOString().slice(11, 16)
        : '',
      // notes field stores "CentreName|CentreAddress" for structured display
      testCenterName: b.notes?.includes('|') ? b.notes.split('|')[0] : (b.pickupAddress || 'Test Centre'),
      testCenterAddress: b.notes?.includes('|') ? b.notes.split('|')[1] : (b.pickupAddress || ''),
      result: b.instructorNotes?.startsWith('RESULT:')
        ? b.instructorNotes.split(':')[1]?.trim() ?? 'PENDING'
        : 'PENDING',
      instructorNotes: b.instructorNotes || '',
      price: b.price,
      status: b.status,
      client: b.customer
        ? { name: b.customer.name, phone: b.customer.phone, email: b.customer.email }
        : { name: b.customerName || 'Unknown', phone: b.customerPhone || '', email: '' },
    }));

    return NextResponse.json(tests);
  } catch (error) {
    console.error('PDA tests fetch error:', error);
    return NextResponse.json({ error: 'Failed to fetch PDA tests' }, { status: 500 });
  }
}

// POST — schedule a PDA test for an existing client
// Two sub-cases:
//   (a) Config-based: instructor supplies configId; server derives authoritative price
//       and duration from the config; instructor may adjust the final price.
//   (b) Standalone/offline: no configId; price from instructor profile + optional override.
export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.providerId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Read-only guard
    const subCheck = await requireActiveSubscription(session!.user!.id);
    if (!subCheck.valid) {
      return NextResponse.json({ error: subCheck.message, requiresSubscription: true }, { status: 403 });
    }

    const instructorBase = await prisma.provider.findUnique({
      where: { id: session!.user!.providerId },
      select: { id: true, approvalStatus: true },
    });
    if (!instructorBase || instructorBase.approvalStatus !== 'APPROVED') {
      return NextResponse.json({
        error: 'Your account is pending approval. You can schedule PDA tests once an admin approves your application.',
        requiresApproval: true,
      }, { status: 403 });
    }

    // DOC-EXP-01: document expiry gate
    {
      const eligibility = await checkProviderEligible(session!.user!.providerId, prisma);
      if (!eligibility.allowed && eligibility.code === 'INSTRUCTOR_DOCUMENT_EXPIRED') {
        return NextResponse.json(
          { error: 'You cannot schedule bookings while compliance documents are expired. Please upload updated documents.', code: eligibility.code },
          { status: 403 },
        );
      }
    }

    const body = await req.json();
    const data = scheduleSchema.parse(body);

    // ── Platform settings ────────────────────────────────────────────────────
    const settings = await getBookingSettingsAsync();
    const MAX_PDA_PRICE = settings.maxPdaTestPrice;

    // ── Instructor profile (for duration/price fallbacks) ────────────────────
    const { mergeDrivingProfile } = await import('@/lib/extensions/driving/providerProfile');
    const instructorCore = await prisma.provider.findUnique({
      where: { id: session!.user!.providerId },
      select: { id: true, timezone: true },
    });
    if (!instructorCore) return NextResponse.json({ error: 'Instructor not found' }, { status: 404 });
    const instructor = await mergeDrivingProfile(instructorCore.id, instructorCore as any) as any;

    // ── Client ownership check ───────────────────────────────────────────────
    const client = await prisma.customer.findFirst({
      where: {
        id: data.customerId,
        OR: [
          { preferredProviderId: session!.user!.providerId },
          { bookings: { some: { providerId: session!.user!.providerId } } },
        ],
      },
    });
    if (!client) return NextResponse.json({ error: 'Client not found or does not belong to you' }, { status: 404 });

    // ── Config-based vs standalone resolution ────────────────────────────────
    let configBasePrice: number | null = null
    let durationMinutes: number
    let configRecord: any = null

    if (data.configId) {
      // (a) Config-based booking
      configRecord = await prisma.pDATestConfig.findUnique({
        where: { id: data.configId },
        include: {
          testCentres: {
            include: { testCentre: true },
          },
        },
      });

      if (!configRecord) {
        return NextResponse.json({ error: 'PDA test configuration not found' }, { status: 404 });
      }
      // Config ownership + active check — hard reject, never silently fall through
      if (configRecord.providerId !== session!.user!.providerId) {
        return NextResponse.json({ error: 'PDA test configuration does not belong to you' }, { status: 403 });
      }
      if (!configRecord.isActive) {
        return NextResponse.json({ error: 'This PDA test configuration is no longer active' }, { status: 400 });
      }

      // Test-centre must be linked to this config when both are supplied
      if (data.testCentreId) {
        const linked = configRecord.testCentres.some(
          (j: any) => j.testCentreId === data.testCentreId
        );
        if (!linked) {
          return NextResponse.json(
            { error: 'The selected test centre is not linked to this PDA configuration' },
            { status: 400 },
          );
        }
      }

      // Server-authoritative base price from config
      const rawConfigPrice = Number(configRecord.price);
      const discountPct = configRecord.discountPercent ? Number(configRecord.discountPercent) : 0;
      configBasePrice = parseFloat((rawConfigPrice * (1 - discountPct / 100)).toFixed(2));

      // Duration from config
      durationMinutes = configRecord.durationMinutes;
    } else {
      // (b) Standalone/offline booking
      durationMinutes = (instructor.testPackageDuration && instructor.testPackageDuration > 0)
        ? instructor.testPackageDuration
        : 165;
    }

    // ── Price determination ──────────────────────────────────────────────────
    // Server-authoritative base: config price (after discount) or instructor profile price
    const profilePrice = instructor.testPackagePrice != null ? Number(instructor.testPackagePrice) : 0
    const serverBasePrice = configBasePrice ?? profilePrice

    // Instructor adjustment: supplied price must be in [0, MAX_PDA_PRICE]
    let finalPrice: number
    if (data.price !== undefined) {
      if (data.price < 0 || data.price > MAX_PDA_PRICE) {
        return NextResponse.json(
          {
            error: `Price must be between $0 and $${MAX_PDA_PRICE} AUD. The configured maximum is set by the platform administrator.`,
            maxAllowed: MAX_PDA_PRICE,
          },
          { status: 400 },
        );
      }
      finalPrice = data.price;
    } else {
      finalPrice = serverBasePrice;
    }
    finalPrice = parseFloat(finalPrice.toFixed(2));

    // ── Test centre name + address ───────────────────────────────────────────
    let centreName = data.testCenterName || '';
    let centreAddress = data.testCenterAddress || '';

    if (data.testCentreId) {
      const centre = await (prisma as any).testCentre.findUnique({
        where: { id: data.testCentreId },
      });
      if (!centre) return NextResponse.json({ error: 'Test centre not found' }, { status: 404 });
      centreName = centre.name;
      centreAddress = `${centre.address}, ${centre.suburb} ${centre.state}`;
    }

    if (!centreName || !centreAddress) {
      return NextResponse.json({ error: 'Test centre name and address are required' }, { status: 400 });
    }

    // ── Time conversion ──────────────────────────────────────────────────────
    const startTime = localDateTimeToUTC(
      data.testDate,
      data.testTime,
      resolveTimezone(instructorCore.timezone),
    );
    if (isNaN(startTime.getTime())) {
      return NextResponse.json({ error: 'Invalid date or time format' }, { status: 400 });
    }
    const endTime = new Date(startTime.getTime() + durationMinutes * 60 * 1000);

    if (startTime < new Date()) {
      return NextResponse.json({ error: 'Test date and time must be in the future' }, { status: 400 });
    }

    // ── Conflict check ───────────────────────────────────────────────────────
    const hasConflict = await availabilityService.checkDoubleBooking(
      session!.user!.providerId,
      startTime,
      endTime,
    );
    if (hasConflict) {
      return NextResponse.json({
        error: 'This time slot conflicts with an existing booking. Please choose a different date or time.',
      }, { status: 409 });
    }

    // ── Free/complimentary path ──────────────────────────────────────────────
    // A zero-price PDA test is a complimentary booking: no Stripe payment needed.
    // Create it as CONFIRMED + isPaid: true so the payment page is never reached.
    const isFree = finalPrice === 0;

    // ── Create booking ───────────────────────────────────────────────────────
    const booking = await prisma.booking.create({
      data: {
        providerId: session!.user!.providerId,
        customerId: data.customerId,
        customerName: client.name,
        customerPhone: client.phone,
        bookingType: 'PDA_TEST',
        startTime,
        endTime,
        duration: durationMinutes,
        price: finalPrice,
        platformFee: 0,
        providerPayout: finalPrice,
        commissionRate: 0,
        isPaid: isFree,
        paidAt: isFree ? new Date() : undefined,
        // Store centre address as pickupAddress for availability blocking
        pickupAddress: centreAddress,
        // Store "CentreName|CentreAddress" in notes for structured retrieval
        notes: `${centreName}|${centreAddress}`,
        instructorNotes: 'RESULT: PENDING',
        // Free bookings are CONFIRMED immediately (no payment required)
        // Paid bookings are PENDING_PAYMENT until the student completes payment
        status: isFree ? 'CONFIRMED' : 'PENDING_PAYMENT',
        source: data.configId ? 'platform_config' : 'platform',
        createdBy: 'provider',
        originalStartTime: startTime,
      } as any,
      include: { customer: true },
    });

    // ── Audit log (non-fatal) ────────────────────────────────────────────────
    // Stores original config/profile price alongside the final adjusted price
    // so disputes and financial reconciliation can verify the adjustment.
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
            bookingType: 'PDA_TEST',
            customerId: data.customerId,
            customerName: client.name,
            testDate: data.testDate,
            testTime: data.testTime,
            centreName,
            centreAddress,
            // BV-10 fix: preserve price history
            configId: data.configId ?? null,
            configBasePrice: configBasePrice,
            serverBasePrice,
            instructorAdjustedPrice: data.price !== undefined ? data.price : null,
            priceAdjustmentReason: data.priceAdjustmentReason ?? null,
            finalPrice,
            durationMinutes,
            isFree,
            source: booking.source,
          },
        },
      });
    } catch (auditErr) {
      console.error('Audit log failed for PDA test creation:', auditErr);
    }

    return NextResponse.json(
      {
        success: true,
        booking,
        isFree,
        ...(isFree ? { message: 'Complimentary PDA test booking confirmed — no payment required.' } : {}),
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 });
    }
    console.error('PDA test schedule error:', error);
    return NextResponse.json({ error: 'Failed to schedule PDA test' }, { status: 500 });
  }
}
