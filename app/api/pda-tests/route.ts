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
      result: 'PENDING',  // instructorNotes was never stored on Booking; result is always PENDING at scheduling time
      instructorNotes: '',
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

      // Test-centre enforcement for config-based bookings (Issue 1 fix):
      // When a config is selected the test centre must come from the config's
      // linked centre list. Manual name/address entry is only permitted for
      // standalone bookings (no configId). This prevents a config-based booking
      // from silently using an unvalidated centre.
      if (!data.testCentreId) {
        return NextResponse.json(
          { error: 'A test centre must be selected when using a configured PDA package. Manual centre entry is only available for standalone bookings.' },
          { status: 400 },
        );
      }
      const linkedJoin = configRecord.testCentres.find(
        (j: any) => j.testCentreId === data.testCentreId
      );
      if (!linkedJoin) {
        return NextResponse.json(
          { error: 'The selected test centre is not linked to this PDA configuration' },
          { status: 400 },
        );
      }
      // Also verify the centre itself is still active
      const linkedCentreActive = linkedJoin.testCentre?.isActive !== false;
      if (!linkedCentreActive) {
        return NextResponse.json(
          { error: 'The selected test centre is no longer active' },
          { status: 400 },
        );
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

    // Issue 5 fix: require an adjustment reason whenever the instructor changes
    // the price from the server-derived base. This keeps financial records
    // auditable when the charge differs from the configured package price.
    if (data.price !== undefined && finalPrice !== serverBasePrice && !data.priceAdjustmentReason?.trim()) {
      return NextResponse.json(
        { error: 'Please provide a reason when adjusting the price from the configured amount.' },
        { status: 400 },
      );
    }

    // Issue 2 fix: cap applies to the final price regardless of source.
    // The check above covers the instructor-override path; this catches the
    // case where the config or profile price itself exceeds the platform cap.
    if (finalPrice > MAX_PDA_PRICE) {
      return NextResponse.json(
        {
          error: `The derived price ($${finalPrice}) exceeds the platform maximum of $${MAX_PDA_PRICE} AUD. Please contact support to raise the cap or update the package price.`,
          derivedPrice: finalPrice,
          maxAllowed: MAX_PDA_PRICE,
        },
        { status: 400 },
      );
    }

    // ── Test centre name + address ───────────────────────────────────────────
    let centreName = data.testCenterName || '';
    let centreAddress = data.testCenterAddress || '';

    if (data.testCentreId) {
      const centre = await (prisma as any).testCentre.findUnique({
        where: { id: data.testCentreId },
      });
      if (!centre) return NextResponse.json({ error: 'Test centre not found' }, { status: 404 });
      // Active-centre check for standalone path: reject inactive centres whenever
      // a centre record is supplied, regardless of whether a config is in use.
      if (centre.isActive === false) {
        return NextResponse.json({ error: 'The selected test centre is no longer active' }, { status: 400 });
      }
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
    // Created as CONFIRMED + isPaid: true so the payment page is never reached.
    // Note: the create-intent route also guards against zero-amount PaymentIntents,
    // but free bookings from this route will be rejected there earlier by the
    // isPaid + status check — that is correct and not a vulnerability.
    const isFree = finalPrice === 0;

    // ── Create booking + audit atomically (Issue 3 fix) ─────────────────────
    // Both writes are inside a single transaction so a price adjustment always
    // has its audit record. If the audit write fails the booking is rolled back
    // rather than existing without a price-history record.
    const booking = await prisma.$transaction(async (tx) => {
      const newBooking = await tx.booking.create({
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
          pickupAddress: centreAddress,
          notes: `${centreName}|${centreAddress}`,
          // Note: instructorNotes is on DrivingLessonOutcome, not Booking.
          // PDA test status ('RESULT: PENDING') is stored in the GET handler's
          // response derived from the notes field.
          status: isFree ? 'CONFIRMED' : 'PENDING_PAYMENT',
          source: data.configId ? 'platform_config' : 'platform',
          createdBy: 'provider',
          originalStartTime: startTime,
        } as any,
        include: { customer: true },
      });

      // Audit is inside the transaction — a failed audit write rolls back the
      // booking so a price adjustment is never created without its record.
      await tx.auditLog.create({
        data: {
          action: 'BOOKING_CREATED',
          actorId: session!.user.id!,
          actorRole: 'provider',
          targetType: 'BOOKING',
          targetId: newBooking.id,
          success: true,
          metadata: {
            bookingType: 'PDA_TEST',
            customerId: data.customerId,
            customerName: client.name,
            testDate: data.testDate,
            testTime: data.testTime,
            centreName,
            centreAddress,
            configId: data.configId ?? null,
            configBasePrice,
            serverBasePrice,
            instructorAdjustedPrice: data.price !== undefined ? data.price : null,
            priceAdjustmentReason: data.priceAdjustmentReason ?? null,
            finalPrice,
            durationMinutes,
            isFree,
            source: newBooking.source,
          },
        },
      });

      return newBooking;
    });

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
