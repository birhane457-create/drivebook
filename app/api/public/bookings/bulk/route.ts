// @ts-nocheck
import { logger } from '@/lib/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { checkProviderEligible } from '@/lib/booking/checkProviderEligible';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { bulkBookingRateLimit, checkRateLimitStrict, getRateLimitIdentifier } from '@/lib/ratelimit';
import { notifyShortNoticeBookingRequest, notifyClientBookingPendingApproval, notifyBookingRequest, notifyClientBookingConfirmed } from '@/lib/services/notifications';
import { getDisplayName } from '@/lib/utils/account';
import { calculatePackagePriceDynamic } from '@/lib/config/packages';
import crypto from 'crypto';
import { invalidateAvailabilityCache } from '@/lib/services/availability';
import { validateBookingSubmission } from '@/lib/booking/validateBookingSubmission';
import { withSerializableRetry } from '@/lib/utils/transaction-retry';
import { authorizeFinalReceptionistProvider } from '@/lib/voice/final-receptionist-authorization';
import { createCheckoutSessionInExpectedMode, createCheckoutStripeClient } from '@/lib/stripe/checkout-client';
import { verifyExpectedPlatformStripeAccount } from '@/lib/services/stripe-account-scope';
import { checkBufferConflict } from '@/lib/booking/checkBufferConflict';
import { resolveTimezone, timezoneFromState, localDateTimeToUTC } from '@/lib/utils/timezone';

// P0-2 FIX: Define constant here (was missing Ã¢â‚¬â€ caused key.length > undefined to always be false)
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

const bulkBookingSchema = z.object({
  // Either providerId or instructorQuery must be provided.
  // providerId: resolved ID from search/recommendations (preferred)
  // instructorQuery: name or phone Ã¢â‚¬â€ backend resolves to ID (AI fallback)
  providerId: z.string().optional(),
  instructorQuery: z.string().optional(),
  packageType: z.enum(['CUSTOM', 'PACKAGE_6', 'PACKAGE_10', 'PACKAGE_15']),
  hours: z.coerce.number().min(1, 'hours must be at least 1').max(100, 'hours must be at most 100'),
  includeTestPackage: z.boolean().default(false),
  bookingType: z.enum(['now', 'later']),
  // sessionId from BookingContext — used to exclude the user's own slot reservation
  // from the conflict check so an expired-but-unclaimed hold doesn't block their own booking
  sessionId: z.string().optional(),
  scheduledBookings: z.array(z.object({
    date: z.string(),
    time: z.string(),
    duration: z.number(),
    // pickupLocation accepts any spoken or typed address.
    // pickupValidated: false means geocoding failed or was skipped Ã¢â‚¬â€ instructor confirms later.
    // An empty string is also accepted (Buy Later flow has no pickup address).
    pickupLocation: z.string().default(''),
    // Optional flag from voice AI Ã¢â‚¬â€ set to false when validateLocation() failed.
    // Stored on the booking so the instructor dashboard can flag it for manual follow-up.
    pickupValidated: z.boolean().optional().default(true),
    notes: z.string().default(''),
    // isShortNotice is computed server-side from startTime vs now Ã¢â‚¬â€ ignored if sent by caller
    isShortNotice: z.boolean().optional(),
  })).optional(),
  registrationType: z.enum(['myself', 'someone-else']),
  // Account holder (always required)
  accountHolderName: z.string(),
  accountHolderEmail: z.string().email(),
  accountHolderPhone: z.string(),
  // Password is optional Ã¢â‚¬â€ backend auto-generates if not provided (AI voice flow)
  accountHolderPassword: z.string().optional().default(''),
  // PB-SEC-01: OTP submitted by client after email ownership verification
  emailOwnershipToken: z.string().optional(),
  // Learner (only if someone-else)
  learnerName: z.string().optional(),
  learnerPhone: z.string().optional(),
  learnerRelationship: z.string().optional(),
  // Pricing is optional Ã¢â‚¬â€ if provided, server validates it; if omitted, server calculates only
  pricing: z.object({
    subtotal: z.coerce.number(),
    discount: z.coerce.number(),
    discountPercentage: z.coerce.number(),
    testPackage: z.coerce.number(),
    platformFee: z.coerce.number(),
    total: z.coerce.number(),
    installments: z.coerce.number().optional()
  }).passthrough().optional(),
}).refine(d => d.providerId || d.instructorQuery, {
  message: 'Either providerId or instructorQuery must be provided',
});

// PH5-SCH-37: Canonical request fingerprint for idempotency replay validation.
// Covers all material booking parameters including scheduled slots, learner details
// and pickup location. Any field that changes the resulting booking or its
// intended recipient is included.
// JSON.stringify with consistent key order ensures equivalent requests produce the same string.
function buildRequestFingerprint(data: {
  providerId?: string;
  instructorQuery?: string;
  packageType: string;
  hours: number;
  bookingType: string;
  scheduledBookings?: Array<{ date: string; time: string; duration: number; pickupLocation?: string; notes?: string }>;
  registrationType?: string;
  learnerName?: string;
  learnerPhone?: string;
  learnerRelationship?: string;
}): string {
  // Sort slots by date, then time, then duration to handle duplicates canonically
  const slots = (data.scheduledBookings ?? []).map(s => ({
    date: s.date,
    time: s.time,
    duration: s.duration,
    pickupLocation: s.pickupLocation ?? '',
    notes: s.notes ?? '',
  })).sort((a, b) => {
    const primary = (a.date + a.time).localeCompare(b.date + b.time);
    return primary !== 0 ? primary : a.duration - b.duration;
  });
  const canonical = {
    providerId:        data.providerId        ?? null,
    instructorQuery:   data.instructorQuery   ?? null,
    packageType:       data.packageType,
    hours:             data.hours,
    bookingType:       data.bookingType,
    registrationType:  data.registrationType  ?? null,
    learnerName:       data.learnerName       ?? null,
    learnerPhone:      data.learnerPhone      ?? null,
    learnerRelationship: data.learnerRelationship ?? null,
    slots,
  };
  return JSON.stringify(canonical);
}

// Loopback integration tests use this probe to verify the running app has its
// outbound-Stripe guard enabled before any booking request is sent.
export async function GET() {
  if (
    process.env.NODE_ENV !== 'production' &&
    process.env.DRIVEBOOK_HTTP_TEST_MODE === '1' &&
    process.env.DRIVEBOOK_TEST_STRIPE_MOCK === '1'
  ) {
    return NextResponse.json({ stripeCheckoutMock: true })
  }
  return NextResponse.json({ error: 'Not found' }, { status: 404 })
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.json();

    // Sanitize spoken email format from voice AI
    // Handles: "john 1 2 3 at gmail dot com" Ã¢â€ â€™ "john123@gmail.com"
    //          "john on 23 at g mail dot com" Ã¢â€ â€™ best effort normalisation
    if (rawBody.accountHolderEmail && typeof rawBody.accountHolderEmail === 'string') {
      let e = rawBody.accountHolderEmail.trim().toLowerCase();
      if (!e.includes('@')) {
        // Step 1: replace spoken "at" with @
        e = e.replace(/\s+at\s+/gi, '@');
        // Step 2: replace spoken "dot" with .
        e = e.replace(/\s+dot\s+/gi, '.');
        // Step 3: remove all remaining spaces (handles digit spacing and stray words)
        e = e.replace(/\s+/g, '');
        // Step 4: clean up common STT artifacts (e.g. "gmail" split as "g mail")
        e = e.replace(/\bgmail\b/gi, 'gmail')
             .replace(/\byahoo\b/gi, 'yahoo')
             .replace(/\boutlook\b/gi, 'outlook')
             .replace(/\bhotmail\b/gi, 'hotmail');
        rawBody.accountHolderEmail = e;
      }
    }

    // Normalize phone: remove spaces (e.g. "0 4 7 0 2 7 5 3 0 5" Ã¢â€ â€™ "0470275305")
    if (rawBody.accountHolderPhone && typeof rawBody.accountHolderPhone === 'string') {
      rawBody.accountHolderPhone = rawBody.accountHolderPhone.replace(/\s+/g, '');
    }
    if (rawBody.learnerPhone && typeof rawBody.learnerPhone === 'string') {
      rawBody.learnerPhone = rawBody.learnerPhone.replace(/\s+/g, '');
    }

    const body = rawBody;
    const data = bulkBookingSchema.parse(body);

    // Re-authorize receptionist calls before replay or write handling. Public
    // customer bookings without receptionist context remain customer initiated.
    const initialProviderAuthorization = await authorizeFinalReceptionistProvider(
      req,
      { providerId: data.providerId ?? '' },
      'book',
    )
    if (!initialProviderAuthorization.ok) {
      return NextResponse.json(
        { error: initialProviderAuthorization.error },
        { status: initialProviderAuthorization.status },
      )
    }
    if (
      initialProviderAuthorization.providerId &&
      initialProviderAuthorization.providerId !== data.providerId
    ) {
      return NextResponse.json({ error: 'Booking provider does not match the assigned receptionist line.' }, { status: 403 })
    }
    // P2-1 FIX: Do not log full request body Ã¢â‚¬â€ it contains PII (name, email, phone)
    logger.info('Bulk booking request:', { packageType: data.packageType, hours: data.hours, providerId: data.providerId ?? data.instructorQuery, bookingType: data.bookingType });

    // Rate limiting: limit bulk bookings per client/email/IP
    const ip = req.headers.get('x-forwarded-for') || (req as any).ip || 'unknown';
    const identifier = getRateLimitIdentifier(undefined, ip, `bulk-booking:${data.accountHolderEmail}:${data.providerId || data.instructorQuery}`);
    const rate = await checkRateLimitStrict(bulkBookingRateLimit, identifier);
    if (!rate.success) {
      return new NextResponse(JSON.stringify({ error: rate.error }), {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          ...(rate.headers || {}),
        },
      });
    }

    // Ã¢â€â‚¬Ã¢â€â‚¬ Resolve providerId from instructorQuery if needed Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // AI callers may send instructorQuery (name or phone) instead of providerId.
    // We resolve it here so the rest of the handler always works with a concrete ID.
    //  Idempotency-Key deduplication
    // Twilio retries, AI retries, browser double-clicks reuse the same key.
    // On match, replay stored response without creating a duplicate booking.
    const idempotencyKey = req.headers.get('Idempotency-Key')?.trim() ?? null;
    if (idempotencyKey) {
      if (idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
        return NextResponse.json({ error: 'Idempotency-Key too long' }, { status: 400 });
      }
      const existing = await (prisma as any).bookingIdempotencyKey.findUnique({
        where: { key: idempotencyKey },
      });
      if (existing) {
        if (existing.email !== data.accountHolderEmail) {
          return NextResponse.json({ error: 'Idempotency-Key does not match account' }, { status: 409 });
        }
        const replayProviderId = (existing.response as any)?.providerId
        if (
          initialProviderAuthorization.providerId &&
          replayProviderId !== initialProviderAuthorization.providerId
        ) {
          return NextResponse.json({ error: 'Idempotency-Key does not match the assigned provider.' }, { status: 403 })
        }
        // PH5-SCH-37 FIX (complete): Compare a canonical request fingerprint stored at
        // booking time against the current request. This catches changed scheduled slots,
        // provider swaps, hour changes, package type changes, and booking type changes.
        //
        // The fingerprint is a JSON-stable string of all material booking parameters.
        // It is stored in the response under the key _reqFingerprint.
        //
        // If no fingerprint is stored (legacy records before this fix), fall back to
        // the per-field checks for backward compatibility.
        const storedFingerprint = (existing.response as any)?._reqFingerprint as string | undefined;

        if (storedFingerprint) {
          // Build the same fingerprint from the current request and compare
          const currentFingerprint = buildRequestFingerprint(data);
          if (currentFingerprint !== storedFingerprint) {
            return NextResponse.json({ error: 'Idempotency-Key does not match original booking request' }, { status: 409 });
          }
        } else {
          // Legacy fallback: per-field checks for records written before the fingerprint was introduced.
          // RESIDUAL RISK: Legacy records do not contain scheduled slot data, so a replay with a
          // changed slot date/time will not be caught. This risk expires as old records age out
          // (they are cleaned up by the 24-hour cron). No migration or forced expiry is applied
          // because the BookingIdempotencyKey table has no production records before this deployment.
          const storedProvider  = (existing.response as any)?.providerId as string | undefined;
          const storedQuery     = (existing.response as any)?.instructorQuery as string | undefined;
          const storedHours     = (existing.response as any)?.hours;
          const storedPkgType   = (existing.response as any)?.packageType as string | undefined;
          const storedBookType  = (existing.response as any)?.bookingType as string | undefined;

          if (storedProvider && data.providerId && storedProvider !== data.providerId) {
            return NextResponse.json({ error: 'Idempotency-Key does not match provider' }, { status: 409 });
          }
          if (storedQuery && data.instructorQuery && storedQuery !== data.instructorQuery) {
            return NextResponse.json({ error: 'Idempotency-Key does not match instructor query' }, { status: 409 });
          }
          if (storedHours !== undefined && storedHours !== null && storedHours !== data.hours) {
            return NextResponse.json({ error: 'Idempotency-Key does not match booking hours' }, { status: 409 });
          }
          if (storedPkgType && storedPkgType !== data.packageType) {
            return NextResponse.json({ error: 'Idempotency-Key does not match package type' }, { status: 409 });
          }
          if (storedBookType && storedBookType !== data.bookingType) {
            return NextResponse.json({ error: 'Idempotency-Key does not match booking type' }, { status: 409 });
          }
        }

        return NextResponse.json(existing.response, { status: 201 });
      }
    }

        let resolvedInstructorId = data.providerId;

    if (!resolvedInstructorId && data.instructorQuery) {
      const query = data.instructorQuery.trim();
      // Try phone lookup first (digits only pattern)
      const isPhone = /^[\d\s\+\-\(\)]{7,}$/.test(query);
      if (isPhone) {
        const normalizedPhone = query.replace(/[\s\-\(\)]/g, '');
        const byPhone = await (prisma.provider.findFirst({
          where: { phone: normalizedPhone, isActive: true, approvalStatus: 'APPROVED' },
          select: { id: true },
        } as any) as any);
        resolvedInstructorId = byPhone?.id;
      }
      // Fall back to name search (case-insensitive contains)
      if (!resolvedInstructorId) {
        const byName = await (prisma.provider.findFirst({
          where: {
            name: { contains: query, mode: 'insensitive' },
            isActive: true,
            approvalStatus: 'APPROVED',
          },
          select: { id: true },
        } as any) as any);
        resolvedInstructorId = byName?.id;
      }
      if (!resolvedInstructorId) {
        return NextResponse.json(
          { error: `No active instructor found matching "${query}". Please search by location first.` },
          { status: 404 }
        );
      }
    }

    if (!resolvedInstructorId) {
      return NextResponse.json(
        { error: 'providerId or instructorQuery is required' },
        { status: 400 }
      );
    }

    // Check if instructor exists and is active/approved
    const instructor = await (prisma.provider.findUnique({
      where: { id: resolvedInstructorId },
      select: {
        id: true,
        name: true,
        businessName: true,
        accountType: true,
        paymentMode: true,
        hourlyRate: true,
        userId: true,
        approvalStatus: true,
        isActive: true,
        subscriptionTier: true,
        subscriptionStatus: true,
        trialEndsAt: true,
        acceptingBookings: true,
        timezone: true,
        state: true,
        minAdvanceHours: true,
        businessModel: true, // Phase C: needed for getEffectiveCommissionRate (SAAS → 0%)
      },
    } as any) as any) as any;

    if (!instructor) {
      return NextResponse.json({ error: 'Instructor not found' }, { status: 404 });
    }

    if ((instructor as any).approvalStatus && (instructor as any).approvalStatus !== 'APPROVED') {
      return NextResponse.json({ error: 'Instructor is not available for bookings' }, { status: 403 });
    }

    if ((instructor as any).approvalStatus === 'SUSPENDED' || (instructor as any).isActive === false) {
      return NextResponse.json({ error: 'Instructor is not available for bookings' }, { status: 403 });
    }

    // Ã¢â€â‚¬Ã¢â€â‚¬ Subscription gate Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // Inactive instructors cannot accept new bookings from the public.
    const subStatus = (instructor as any).subscriptionStatus as string | undefined;
    const trialEndsAt = (instructor as any).trialEndsAt ? new Date((instructor as any).trialEndsAt) : null;
    const trialExpired = trialEndsAt && trialEndsAt < new Date();
    const isAcceptingBookings =
      subStatus === 'ACTIVE' ||
      (subStatus === 'TRIAL' && !trialExpired);

    if (!isAcceptingBookings) {
      return NextResponse.json({
        error: 'This instructor is not currently accepting bookings.',
        code: 'INSTRUCTOR_INACTIVE',
      }, { status: 403 });
    }

    // FIX #14: Instructor self-service pause check.
    // acceptingBookings defaults to true Ã¢â‚¬â€ false means the instructor has paused new bookings.
    if ((instructor as any).acceptingBookings === false) {
      return NextResponse.json({
        error: 'This instructor is not currently accepting new bookings.',
        code: 'INSTRUCTOR_PAUSED',
      }, { status: 403 });
    }

    // Ã¢â€â‚¬Ã¢â€â‚¬ Payment mode guard (phase 2 safety net) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // DOC-EXP-01 fix: driving document expiry gate.
    // The inline checks above (approvalStatus/isActive/subscription/pause) are preserved.
    // This adds the missing DrivingProviderProfile expiry check via the shared helper.
    {
      const eligibility = await checkProviderEligible(resolvedInstructorId, prisma)
      if (!eligibility.allowed && eligibility.code === 'INSTRUCTOR_DOCUMENT_EXPIRED') {
        return NextResponse.json(
          { error: eligibility.error, code: eligibility.code },
          { status: eligibility.status },
        )
      }
    }

    // Payment mode guard (phase 2 safety net)
    // DIRECT payment mode (school pays directly to their own Stripe) is not yet implemented.
    // This guard prevents any account accidentally set to DIRECT from breaking the payment flow.
    // Remove this block in phase 2 when Direct Charges are implemented.
    if ((instructor as any).paymentMode === 'DIRECT') {
      console.error(`[bulk-booking] instructor ${instructor.id} has paymentMode=DIRECT which is not yet implemented`);
      return NextResponse.json({
        error: 'Direct payment mode is not yet available. Please contact support.',
        code: 'PAYMENT_MODE_NOT_IMPLEMENTED',
      }, { status: 503 });
    }

    // Phase A (Section 15.A2): SaaS interim activation gate — PLATFORM
    // paymentMode alone must never enable live SaaS bulk/package bookings.
    {
      const { saasPaymentsBlocked, SAAS_PAYMENTS_BLOCKED_RESPONSE } = await import('@/lib/services/saas-gate')
      if (await saasPaymentsBlocked(instructor as any)) {
        return NextResponse.json(SAAS_PAYMENTS_BLOCKED_RESPONSE, { status: 503 });
      }
    }

    // Create user account or link to existing
    // Ã¢â€â‚¬Ã¢â€â‚¬ Account Creation (Fixed: Prevents Duplicates) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // ISSUE: Two simultaneous requests with same email could create duplicate accounts
    // FIX: Use upsert with findUnique to prevent race condition
    // Strategy: Try to find existing user first, then create with unique constraint fallback
    
    let userId: string;
    
    try {
      // First, query to check if user exists
      let existingUser = await (prisma.user.findUnique({
        where: { email: data.accountHolderEmail }
      }) as any);

      if (!existingUser) {
        // New user Ã¢â‚¬â€ use provided password or auto-generate one
        // AI voice flow does not send a password Ã¢â‚¬â€ backend generates and sends via SMS/email
        let password = data.accountHolderPassword;
        if (!password || password.length < 6) {
          // P0-3 FIX: Use cryptographically secure random bytes instead of Math.random()
          password = randomBytes(12).toString('base64url');
        }
        const hashedPassword = await bcrypt.hash(password, 10);
        
        // P3-1 FIX (ACCOUNT DUPLICATES): Use findUnique + error handling to prevent duplicates
        // If another request creates user between findUnique and create, we catch unique violation
        try {
          const newUser = await prisma.user.create({
            data: {
              email: data.accountHolderEmail,
              password: hashedPassword,
              role: 'CLIENT'
            }
          });
          userId = newUser.id;
          
          // TASK 3 FIX: Magic link password delivery
          // Instead of sending auto-generated password, send setup link where user sets their own password.
          // Benefits:
          //   - User controls password (feels secure)
          //   - Works even if SMS fails (only link delivery matters)
          //   - Clear feedback (user sees "Check email for setup link")
          //   - Link expires in 24 hours (security)
          const isAutoGenerated = !data.accountHolderPassword || data.accountHolderPassword.length < 6;
          if (isAutoGenerated) {
            // Generate setup token (24-hour expiry)
            const resetToken = crypto.randomUUID();
            const resetTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
            
            // Store reset token in user record
            await prisma.user.update({
              where: { id: newUser.id },
              data: { resetToken, resetTokenExpiry }
            });
            
            const setupLink = `${process.env.NEXTAUTH_URL}/set-password?token=${resetToken}`;
            
            // Send setup link via BOTH email and SMS Ã¢â‚¬â€ voice bookings may have wrong email,
            // so SMS to the confirmed phone number is the reliable delivery channel.
            // Student can correct their email after logging in via the SMS link.
            let emailDeliverySuccess = false;
            
            // Send setup link via email (may fail if email was misheard)
            try {
              const { emailService } = await import('@/lib/services/email');
              await emailService.sendGenericEmail({
                from: 'DriveBook Team <hello@drivebook.com.au>',
                to: data.accountHolderEmail,
                subject: 'Ã°Å¸â€Â Set up your DriveBook account',
                html: `
                  <!DOCTYPE html>
                  <html>
                  <head>
                    <style>
                      body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
                      .container { max-width: 600px; margin: 0 auto; padding: 20px; }
                      .header { background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
                      .content { background: #f9fafb; padding: 30px; border-radius: 0 0 10px 10px; }
                      .info-box { background: white; padding: 20px; margin: 20px 0; border-radius: 8px; border-left: 4px solid #2563eb; }
                      .button { display: inline-block; background-color: #2563eb; color: white; padding: 14px 32px; text-decoration: none; border-radius: 6px; font-weight: bold; }
                      .button:hover { background-color: #1d4ed8; }
                      .footer { text-align: center; margin-top: 30px; color: #6b7280; font-size: 14px; }
                      .expiry-notice { background: #fef3c7; border-left: 4px solid #f59e0b; padding: 15px; border-radius: 8px; margin: 20px 0; }
                    </style>
                  </head>
                  <body>
                    <div class="container">
                      <div class="header">
                        <h1 style="margin: 0;">Ã°Å¸â€Â Welcome to DriveBook</h1>
                      </div>
                      <div class="content">
                        <p>Hi ${data.accountHolderName},</p>
                        <p>Your DriveBook account has been created! To get started, set your password by clicking the button below:</p>
                        
                        <div style="text-align: center; margin: 30px 0;">
                          <a href="${setupLink}" class="button">Set Your Password</a>
                        </div>

                        <div class="info-box">
                          <p style="margin: 0;"><strong>Ã°Å¸â€â€™ What happens next:</strong></p>
                          <ol style="margin: 10px 0; padding-left: 20px;">
                            <li>Click the button above or copy the link below</li>
                            <li>Create a password (your choice, not auto-generated)</li>
                            <li>Log in to your account</li>
                            <li>Proceed with your lesson booking</li>
                          </ol>
                        </div>

                        <div class="expiry-notice">
                          <strong>Ã¢ÂÂ° Link expires in 24 hours</strong><br/>
                          If this link expires, you can request a new one from the login page or contact your instructor.
                        </div>

                        <p style="color: #6b7280; font-size: 14px; word-break: break-all;">
                          Or copy this link: <br/><code style="background: #f3f4f6; padding: 4px 8px; border-radius: 4px;">${setupLink}</code>
                        </p>
                        
                        <div class="footer">
                          <p>DriveBook - Your Driving Instructor Platform</p>
                          <p style="font-size: 12px; color: #9ca3af;">
                            Account: ${data.accountHolderEmail}
                          </p>
                        </div>
                      </div>
                    </div>
                  </body>
                  </html>
                `,
              });
              emailDeliverySuccess = true;
            } catch (emailErr) {
              logger.error('Failed to send password setup email', {
                error: emailErr instanceof Error ? emailErr.message : String(emailErr),
              });
            }
            
            // Optional: Send SMS with link (if SMS service available)
            // SMS is the reliable delivery channel for voice bookings Ã¢â‚¬â€ phone number confirmed on call
            let smsDeliverySuccess = true;
            try {
              const { smsService } = await import('@/lib/services/sms');
              await smsService.sendSMS({
                to: data.accountHolderPhone,
                message: `DriveBook: Set up your account & complete payment here: ${setupLink}\n\nIf your email was incorrect, you can update it after logging in.`,
              });
            } catch (smsErr) {
              logger.info('SMS setup link delivery failed', {
                error: smsErr instanceof Error ? smsErr.message : String(smsErr),
              });
              smsDeliverySuccess = false;
            }
            
            // FIX: If both email AND SMS failed, send fallback reset link
            if (!emailDeliverySuccess && !smsDeliverySuccess) {
              try {
                logger.warn('Both email and SMS delivery failed. Sending fallback reset password link.');
                
                // Generate reset token for fallback
                const resetToken = crypto.randomUUID();
                const resetTokenExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
                
                await prisma.user.update({
                  where: { id: newUser.id },
                  data: { resetToken, resetTokenExpiry }
                });
                
                const resetLink = `${process.env.NEXTAUTH_URL}/set-password?token=${resetToken}`;
                
                // Send fallback email with reset link
                const { emailService } = await import('@/lib/services/email');
                await emailService.sendGenericEmail({
                  from: 'DriveBook Account Verification <verification@drivebook.com.au>',
                  to: data.accountHolderEmail,
                  subject: 'Ã°Å¸â€Â DriveBook Password Reset (Fallback Link)',
                  html: `
                    <!DOCTYPE html>
                    <html>
                    <head>
                      <style>
                        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
                        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
                        .header { background: #f59e0b; color: white; padding: 20px; text-align: center; border-radius: 8px; margin-bottom: 20px; }
                        .content { background: #fef3c7; padding: 20px; border-radius: 8px; border-left: 4px solid #f59e0b; }
                        .button { display: inline-block; background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; margin: 20px 0; }
                        .button:hover { background-color: #1d4ed8; }
                        .footer { text-align: center; margin-top: 20px; color: #6b7280; font-size: 12px; }
                      </style>
                    </head>
                    <body>
                      <div class="container">
                        <div class="header">
                          <h1 style="margin: 0;">Ã¢Å¡Â Ã¯Â¸Â Backup Password Reset</h1>
                        </div>
                        <div class="content">
                          <p>Hi ${data.accountHolderName},</p>
                          <p>We couldn't deliver your initial setup link, but we're sending this backup link instead.</p>
                          <p><strong>Click the button below to set your password:</strong></p>
                          <div style="text-align: center;">
                            <a href="${resetLink}" class="button">Reset Your Password</a>
                          </div>
                          <p style="color: #6b7280; font-size: 14px;">
                            Or copy this link: <br/><code style="background: #f3f4f6; padding: 4px 8px; border-radius: 4px;">${resetLink}</code>
                          </p>
                          <p style="color: #dc2626;">
                            Ã¢ÂÂ° <strong>This link expires in 24 hours</strong>
                          </p>
                        </div>
                        <div class="footer">
                          <p>DriveBook - Your Driving Instructor Platform</p>
                          <p>Account: ${data.accountHolderEmail}</p>
                        </div>
                      </div>
                    </body>
                    </html>
                  `,
                });
                logger.info('Fallback reset password email sent successfully.');
              } catch (fallbackErr) {
                logger.error('Failed to send fallback reset password email', {
                  error: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
                });
              }
            }
          }
        } catch (createErr: any) {
          // If unique constraint violation on email (another request created between find & create)
          if (createErr.code === 'P2002' && createErr.meta?.target?.includes('email')) {
            logger.info('Race condition detected: User created between find and create. Using existing account.');
            // Fetch the user that was just created by the other request
            existingUser = await (prisma.user.findUnique({
              where: { email: data.accountHolderEmail }
            }) as any);
            if (!existingUser) {
              // Should not happen, but safety net
              throw new Error('User not found after unique constraint error');
            }
            // PB-SEC-01: race-condition path — concurrent request created this account.
            // The same token+expiry validation as the normal existing-user path
            // must apply here. Checking token presence alone is not sufficient —
            // an arbitrary non-empty token would otherwise bypass the OTP gate.
            const raceToken = data.emailOwnershipToken?.trim()
            if (raceToken) {
              // Verify token matches stored value and has not expired
              const raceUser = await (prisma.user.findUnique({
                where: { email: data.accountHolderEmail },
                select: { id: true, ownershipOtpToken: true, ownershipOtpExpiry: true }
              }) as any)
              const raceTokenValid =
                raceUser?.ownershipOtpToken === raceToken &&
                raceUser?.ownershipOtpExpiry &&
                new Date(raceUser.ownershipOtpExpiry) > new Date()
              if (!raceTokenValid) {
                return NextResponse.json(
                  { error: 'Verification code is invalid or has expired. Please request a new code.', code: 'OTP_INVALID' },
                  { status: 400 }
                )
              }
              // Token valid — consume it and link
              await (prisma.user.update({
                where: { id: raceUser.id },
                data: { ownershipOtpToken: null, ownershipOtpExpiry: null, ownershipOtpAttempts: 0 } as any
              }))
              userId = raceUser.id
            } else {
              return NextResponse.json(
                { error: 'This email is already registered. Please verify ownership to continue.', code: 'EMAIL_OWNERSHIP_REQUIRED', email: data.accountHolderEmail },
                { status: 409 }
              )
            }
          } else {
            throw createErr;
          }
        }
      } else {
        // PB-SEC-01 FIX: Existing account found — verify email ownership before linking.
        // The request may include emailOwnershipToken if the user already completed OTP.
        const suppliedToken = data.emailOwnershipToken?.trim()

        if (suppliedToken) {
          // Client supplied a token — verify it.
          const freshUser = await (prisma.user.findUnique({
            where: { email: data.accountHolderEmail },
            select: { id: true, ownershipOtpToken: true, ownershipOtpExpiry: true }
          }) as any)

          const tokenValid =
            freshUser?.ownershipOtpToken === suppliedToken &&
            freshUser?.ownershipOtpExpiry &&
            new Date(freshUser.ownershipOtpExpiry) > new Date()

          if (!tokenValid) {
            return NextResponse.json(
              { error: 'Verification code is invalid or has expired. Please request a new code.', code: 'OTP_INVALID' },
              { status: 400 }
            )
          }

          // Token valid — consume it (single-use) and link the account.
          await prisma.user.update({
            where: { id: freshUser.id },
            data: { ownershipOtpToken: null, ownershipOtpExpiry: null, ownershipOtpAttempts: 0 } as any
          })
          userId = freshUser.id

        } else {
          // No token supplied — generate OTP and ask the client to verify.
          // 6-digit numeric code, 10-minute expiry.
          const { randomBytes } = await import('crypto')
          const otp = String((randomBytes(3).readUIntBE(0, 3) % 900000) + 100000)
          const otpExpiry = new Date(Date.now() + 10 * 60 * 1000)

          await prisma.user.update({
            where: { id: existingUser.id },
            data: { ownershipOtpToken: otp, ownershipOtpExpiry: otpExpiry, ownershipOtpAttempts: 0 } as any
          })

          // Send OTP email — wording makes the action explicit so the real owner
          // recognises an unsolicited code and simply ignores it.
          try {
            const { emailService } = await import('@/lib/services/email')
            await emailService.sendGenericEmail({
              from: 'DriveBook <hello@drivebook.com.au>',
              to: data.accountHolderEmail,
              subject: 'Your DriveBook verification code',
              html: `<p>Someone is trying to connect a booking to your DriveBook account.</p>
                     <p>Your verification code is: <strong style='font-size:24px'>${otp}</strong></p>
                     <p>This code expires in 10 minutes. If you did not initiate this booking, ignore this email — your account will not be affected.</p>`
            })
          } catch (emailErr) {
            logger.warn('Failed to send ownership OTP email', { email: data.accountHolderEmail })
            // Non-fatal — still return 409 so client shows the OTP input
          }

          return NextResponse.json(
            {
              error: 'This email is already registered with DriveBook. To connect this booking to your account, enter the verification code we just sent to your email.',
              code: 'EMAIL_OWNERSHIP_REQUIRED',
              email: data.accountHolderEmail
            },
            { status: 409 }
          )
        }
      }
    } catch (error: any) {
      logger.error('Account creation error', {
        error: error instanceof Error ? error.message : String(error),
      });
      return NextResponse.json(
        { error: 'Failed to create or retrieve account. Please try again.' },
        { status: 500 }
      );
    }

    // Determine client details based on registration type
    const customerName = data.registrationType === 'myself' 
      ? data.accountHolderName 
      : data.learnerName || data.accountHolderName;
    
    const customerPhone = data.registrationType === 'myself'
      ? data.accountHolderPhone
      : data.learnerPhone || data.accountHolderPhone;

    // Find or create a Client record linked to this instructor
    let customerId: string | undefined;
    const existingClient = await (prisma.customer.findFirst({
      where: { email: data.accountHolderEmail, bookings: { some: { providerId: resolvedInstructorId } } }
    }) as any);
    if (existingClient) {
      customerId = existingClient.id;
    } else {
      const newClient = await prisma.customer.create({
        data: {
          preferredProviderId: resolvedInstructorId,
          userId: userId,
          name: customerName,
          email: data.accountHolderEmail,
          phone: customerPhone,
        }
      });
      customerId = newClient.id;
    }

    // Ã¢â€â‚¬Ã¢â€â‚¬ Pricing Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // Always calculate server-side Ã¢â‚¬â€ never trust client-submitted pricing.
    // The client sends pricing for display purposes only; we recalculate here.
    let serverPricing: Awaited<ReturnType<typeof calculatePackagePriceDynamic>>;

    serverPricing = await calculatePackagePriceDynamic(
      instructor.hourlyRate,
      data.hours,
      data.packageType,
      data.includeTestPackage,
      instructor.testPackagePrice ?? 0
    );

    // Validate client-submitted total is within 1 cent of server calculation
    // (floating point tolerance). If it differs, reject Ã¢â‚¬â€ prevents price manipulation.
    // If no pricing was submitted (AI voice flow), skip validation Ã¢â‚¬â€ use server total only.
    if (data.pricing) {
      const clientTotal = data.pricing.total;
      if (Math.abs(clientTotal - serverPricing.total) > 0.01) {
        logger.error('Ã¢ÂÅ’ Pricing mismatch:', { clientTotal, serverTotal: serverPricing.total });
        return NextResponse.json({
          error: 'Pricing has changed. Please refresh and try again.',
          serverTotal: serverPricing.total,
        }, { status: 409 });
      }
    }

    // Use server-calculated pricing for all downstream operations
    const verifiedTotal = serverPricing.total;

    // Ã¢â€â‚¬Ã¢â€â‚¬ Validate scheduled bookings don't exceed purchased hours Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // CRITICAL: Prevent overbooking (user pays for 1h but tries to book 2h)
    if (data.scheduledBookings && data.scheduledBookings.length > 0) {
      const totalScheduledMinutes = data.scheduledBookings.reduce((sum: any, booking: any) => sum + booking.duration, 0);
      const totalScheduledHours = totalScheduledMinutes / 60;
      if (totalScheduledHours > data.hours) {
        logger.warn('Ã¢ÂÅ’ Overbooking attempt:', { 
          purchasedHours: data.hours, 
          scheduledHours: totalScheduledHours,
          email: data.accountHolderEmail
        });
        return NextResponse.json({
          error: `You can only book ${data.hours} hour(s), but scheduled ${totalScheduledHours.toFixed(1)} hour(s). Please reduce your bookings.`,
          code: 'BOOKING_HOURS_EXCEED_PACKAGE',
          maxHours: data.hours,
          scheduledHours: totalScheduledHours,
        }, { status: 400 });
      }
    }

    const firstLessonDurationMinutes = data.scheduledBookings?.[0]?.duration ?? 60;
    const firstLessonDurationHours = firstLessonDurationMinutes / 60;
    const firstLessonPrice = parseFloat((instructor.hourlyRate * firstLessonDurationHours).toFixed(2));
    
    // MEDIUM-10 FIX: Get platform fee rate from DB instead of hardcoding
    const { getEffectiveCommissionRate, getPlatformFeeRate } = await import('@/lib/services/platform-pricing');
    const platformFeeRate = await getPlatformFeeRate();
    const firstLessonPlatformFee = parseFloat((firstLessonPrice * (platformFeeRate / 100)).toFixed(2));

    // Lock commission rate at booking creation time Ã¢â‚¬â€ never re-fetch at payout time.
    // If the platform rate changes after this booking is created, the instructor
    // receives the rate that was in effect when the student paid. Immutable from here.
    // Phase C: getEffectiveCommissionRate returns 0 for SAAS, tier rate for MARKETPLACE.
    const commissionRatePct = await getEffectiveCommissionRate(instructor.subscriptionTier ?? 'BASIC', instructor.businessModel);
    const commissionRateDecimal = commissionRatePct / 100;
    const firstLessonPayout = parseFloat((firstLessonPrice * (1 - commissionRateDecimal)).toFixed(2));

    // Ã¢â€â‚¬Ã¢â€â‚¬ Book Later: wallet-only, no booking created Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // P1-1 FIX: Do NOT create a WalletTransaction here Ã¢â‚¬â€ payment hasn't happened yet.
    // Creating PENDING here then returning success: true causes two problems:
    //   1. The client UI may show "you have credit" before payment is confirmed
    //   2. The 10-minute cleanup cron expires the PENDING transaction, leaving
    //      the user with no credit even after a successful payment
    // Correct flow: create a Stripe Checkout Session, redirect student to the URL,
    // and only credit the wallet in the Stripe webhook (checkout.session.completed).
    // Using Checkout (not raw PaymentIntent) so we get a hosted URL the voice AI
    // can SMS to the student Ã¢â‚¬â€ a raw client_secret cannot be sent over SMS.
    if (data.bookingType === 'later') {
      try {
        const stripe = createCheckoutStripeClient(process.env.STRIPE_SECRET_KEY);
        const stripeContext = await verifyExpectedPlatformStripeAccount({
          stripe,
          apiKey: process.env.STRIPE_SECRET_KEY,
          expectedAccountId: process.env.STRIPE_EXPECTED_ACCOUNT_ID,
        });

        const baseUrl = process.env.NEXTAUTH_URL || 'https://drivebook.com.au';

        // PH5-SCH-36 FIX: Use Stripe's idempotency key to deduplicate session creation.
        // Without this, concurrent retries each call stripe.checkout.sessions.create()
        // independently before either has a chance to write the BookingIdempotencyKey record.
        // Stripe's own idempotency key (derived from our request key) guarantees that
        // concurrent requests with the same key return the same Stripe session.
        // After session creation, we write the BookingIdempotencyKey record so that
        // subsequent requests (even non-concurrent ones) are handled by the pre-check above.
        const session = await createCheckoutSessionInExpectedMode(stripe, {
          mode: 'payment',
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'aud',
                unit_amount: Math.round(verifiedTotal * 100),
                product_data: {
                  name: `DriveBook Lesson Package Ã¢â‚¬â€ ${data.hours} Hours`,
                  description: `With ${getDisplayName(instructor)}. Credit valid for 12 months from the date of purchase.`,
                },
              },
            },
          ],
          metadata: {
            type: 'wallet_credit',
            userId: userId!,
            providerId: resolvedInstructorId,
            hours: String(data.hours),
            packageType: data.packageType,
            expectedTotal: String(verifiedTotal), // AUDIT FIX #1: Validate amount in webhook
            // H-02 ACCOUNTING: Seal values needed to reconstruct face value and platform fee
            // in the webhook, without re-querying live data that may have changed.
            hourlyRate: String(instructor.hourlyRate),
            discountPct: String(serverPricing.discountPercentage),
            packagePlatformFee: String(serverPricing.platformFee), // full package fee, e.g. $33.25
          },
          success_url: `${baseUrl}/client-dashboard/wallet?payment=success&verify_email=1&uid=${userId}`,
          cancel_url:  `${baseUrl}/client-dashboard/wallet?payment=cancelled`,
          // Pre-fill email so returning students don't have to type it again
          customer_email: data.accountHolderEmail,
        }, idempotencyKey ? { idempotencyKey: `book-later-${idempotencyKey}` } : {}, stripeContext.livemode);

        // Write the idempotency record so sequential retries are handled by the pre-check.
        // Concurrent retries are handled by Stripe's idempotency key (above).
        // We use upsert here (not create) because:
        // - If another concurrent request wins the race to write the key, keep the first URL.
        // - Stripe's idempotency ensures both requests received the same session anyway.
        if (idempotencyKey) {
          const laterResponse = {
            success: true,
            bookingType: 'later',
            total: verifiedTotal,
            checkoutUrl: session.url,
            paymentIntentId: session.payment_intent as string | null,
            providerId: resolvedInstructorId,
            hours: data.hours ?? null,
            packageType: data.packageType,
            bookingType: data.bookingType,
            _reqFingerprint: buildRequestFingerprint(data),
            ...(data.instructorQuery ? { instructorQuery: data.instructorQuery } : {}),
          };
          await (prisma as any).bookingIdempotencyKey.upsert({
            where: { key: idempotencyKey },
            update: {},
            create: {
              key: idempotencyKey,
              email: data.accountHolderEmail,
              bookingId: session.id,
              response: laterResponse,
            },
          });
        }

        return NextResponse.json({
          success: true,
          bookingType: 'later',
          total: verifiedTotal,
          // checkoutUrl is the hosted Stripe page.
          // The hybrid server (main-app-proxy.js) detects bookingType=later and SMS's
          // this URL to the student's phone automatically.
          checkoutUrl: session.url,
          paymentIntentId: session.payment_intent as string | null,
        }, { status: 201 });
      } catch (stripeErr) {
        logger.error('Stripe Checkout Session creation failed for book-later', {
          error: stripeErr instanceof Error ? stripeErr.message : String(stripeErr),
        });
        return NextResponse.json({ error: 'Failed to initialise payment' }, { status: 500 });
      }
    }
    // Ã¢â€â‚¬Ã¢â€â‚¬ Book Now: create booking + slot claim Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    const hasScheduledSlot = data.scheduledBookings && data.scheduledBookings.length > 0;

    let startTime: Date | null = null;
    let endTime: Date | null = null;

    if (hasScheduledSlot) {
      const slot = data.scheduledBookings![0];
      // PB-SEC-02 timezone fix: construct startTime in the instructor's local timezone,
      // not the server's timezone. Matches the pattern in app/api/bookings/offline/route.ts.
      const instructorTz = resolveTimezone((instructor as any).timezone) ||
        timezoneFromState((instructor as any).state ?? '');
      startTime = localDateTimeToUTC(slot.date, slot.time, instructorTz);
      endTime = new Date(startTime.getTime() + firstLessonDurationMinutes * 60 * 1000);
    }

    // ── Shared submission validation (D1-D4, BV-01/02/08/14/15/16) ────────────
    // One authoritative check for every scheduled slot: duration membership,
    // working-hours containment, min/max advance (D4: every slot, not just the
    // first — BV-08), availability exceptions, buffer/travel gap, and the
    // service-area policy (D2/D3). Short-notice is a hard 400 rejection; the
    // booking can never be PENDING-short-notice after this point.
    let isShortNotice = false;
    let pickupUnvalidated = false;
    if (hasScheduledSlot) {
      const validation = await validateBookingSubmission({
        providerId: resolvedInstructorId,
        profile: 'STUDENT_ONLINE',
        slots: data.scheduledBookings!.map(s => ({
          date: s.date,
          time: s.time,
          durationMinutes: s.duration,
        })),
        pickupAddress: data.scheduledBookings!.map(s => s.pickupLocation).find(p => p && p.trim()) ?? null,
      });
      if (!validation.ok) {
        const f = validation.failure as any
        const status = f.code === 'BUFFER_CONFLICT' ? 409 : 400
        return NextResponse.json(
          {
            error: f.slot
              ? `Lesson on ${f.slot.date} at ${f.slot.time}: ${f.message}`
              : f.message,
            code: f.code,
            ...(f.code === 'SHORT_NOTICE' ? { minAdvanceHours: f.minAdvanceHours } : {}),
            ...(f.code === 'DURATION_NOT_ALLOWED' ? { allowedDurations: f.allowedDurations } : {}),
          },
          { status },
        )
      }
      pickupUnvalidated = validation.warnings.some(w => w.code === 'PICKUP_UNVALIDATED')
    }

    // ── PDA plan resolved BEFORE the transaction (BV-13 fix) ─────────────────
    // Previously the PDA config lookup ran after the lesson booking committed
    // and any failure was silently swallowed — a student who paid for
    // includeTestPackage could end up with no PDA booking. Resolve the config
    // and test centre up front (hard 400 when unavailable) and create the PDA
    // booking inside the same transaction as the lesson booking.
    let pdaPlan: {
      configId: string
      testCentreId: string
      price: any
      discountPercent: any
    } | null = null
    if (data.includeTestPackage) {
      const instructor_with_pda = await (prisma.provider.findUnique({
        where: { id: resolvedInstructorId },
        select: {
          pdaConfigs: {
            where: { isActive: true },
            include: { testCentres: { include: { testCentre: true } } }
          }
        }
      } as any) as any);

      const pdaConfigs = instructor_with_pda?.pdaConfigs ?? [];
      if (pdaConfigs.length === 0) {
        return NextResponse.json(
          { error: 'This instructor has no active PDA test package configuration. Remove the test package option and try again.' },
          { status: 400 },
        );
      }
      const pdaConfig = pdaConfigs[0];
      const firstActiveJoin = pdaConfig.testCentres.find((j: any) => j?.testCentre?.isActive !== false);
      const testCentre = firstActiveJoin?.testCentre as any;
      if (!testCentre) {
        return NextResponse.json(
          { error: 'No active test centre is linked to this instructor\'s PDA test package. Remove the test package option and try again.' },
          { status: 400 },
        );
      }
      pdaPlan = {
        configId: pdaConfig.id,
        testCentreId: testCentre.id,
        price: pdaConfig.price,
        discountPercent: pdaConfig.discountPercent,
      };
    }

    let booking: any;
    try {
      // Create slot reservation to hold the time
      const slotExpiresAt = new Date();
      slotExpiresAt.setMinutes(slotExpiresAt.getMinutes() + 10);

      // Fetch provider buffer settings for the in-transaction re-check.
      // validateBookingSubmission checked the gap pre-lock; this closes the race
      // window where two requests pass validation simultaneously.
      const providerBufferBulk = await prisma.provider.findUnique({
        where:  { id: resolvedInstructorId },
        select: { bookingBufferMinutes: true, enableTravelTime: true, travelTimeMinutes: true },
      })
      const bulkBufMins    = providerBufferBulk?.bookingBufferMinutes ?? 0
      const bulkTravelMins = providerBufferBulk?.enableTravelTime ? (providerBufferBulk.travelTimeMinutes ?? 0) : 0
      const bulkGapMinutes = Math.max(bulkBufMins, bulkTravelMins)

      booking = await withSerializableRetry(
        () => prisma.$transaction(async (tx) => {
        const finalProviderAuthorization = await authorizeFinalReceptionistProvider(
          req,
          { providerId: resolvedInstructorId },
          'book',
          tx,
        )
        if (!finalProviderAuthorization.ok) {
          throw Object.assign(new Error(finalProviderAuthorization.error), {
            code: 'RECEPTIONIST_AUTH_DENIED',
            status: finalProviderAuthorization.status,
          })
        }

        if (startTime && endTime) {
          // Buffer-aware symmetric conflict re-check inside a SERIALIZABLE transaction.
          const bulkConflict = await checkBufferConflict(tx, {
            providerId:          resolvedInstructorId,
            startTime,
            endTime,
            effectiveGapMinutes: bulkGapMinutes,
          })
          if (bulkConflict) {
            throw new Error('SLOT_TAKEN')
          }

          // PAY-H-04 Layer 1: Delete expired rows overlapping this interval before
          // the slot create, so the GiST constraint does not fire on logically-
          // expired slots that the application considers available.
          const now = new Date();
          await tx.slotReservation.deleteMany({
            where: {
              providerId: resolvedInstructorId,
              expiresAt: { lt: now },
              AND: [
                { startTime: { lt: endTime } },
                { endTime:   { gt: startTime } },
              ],
            },
          });

          // PAY-H-04 Path B fix: also check active SlotReservation rows.
          // Exclude the caller's own session so an active or recently-expired hold
          // from the scheduling step does not block the user's own booking submission.
          // If another session holds an overlapping active reservation, reject.
          const callerSessionId = data.sessionId?.trim() || idempotencyKey;
          const reservationConflict = await tx.slotReservation.findFirst({
            where: {
              providerId: resolvedInstructorId,
              expiresAt: { gt: now },
              ...(callerSessionId ? { NOT: { sessionId: callerSessionId } } : {}),
              AND: [
                { startTime: { lt: new Date(endTime.getTime()   + bulkGapMinutes * 60_000) } },
                { endTime:   { gt: new Date(startTime.getTime() - bulkGapMinutes * 60_000) } },
              ],
            },
          });
          if (reservationConflict) throw new Error('SLOT_TAKEN');

          // Hold the slot for the caller's session:
          //   1. Own hold ACTIVE for this exact slot -> extend expiry (no new row, no GiST conflict)
          //   2. Own hold EXPIRED for this exact slot -> delete then insert fresh hold
          //   3. No existing own hold -> insert fresh hold
          // The GiST exclusion constraint remains the final race guard.
          const effectiveSessionId = callerSessionId ?? idempotencyKey ?? `bulk-${Date.now()}`;

          const ownActiveHold = callerSessionId
            ? await tx.slotReservation.findFirst({
                where: {
                  providerId: resolvedInstructorId,
                  sessionId:  callerSessionId,
                  expiresAt:  { gt: now },
                  startTime:  startTime,
                  endTime:    endTime,
                },
              })
            : null;

          if (ownActiveHold) {
            // Case 1: extend the existing hold — no new row, no GiST conflict.
            await tx.slotReservation.update({
              where: { id: ownActiveHold.id },
              data:  { expiresAt: slotExpiresAt },
            });
          } else {
            // Case 2 or 3: delete any expired self-row for this exact slot then insert.
            if (callerSessionId) {
              await tx.slotReservation.deleteMany({
                where: {
                  providerId: resolvedInstructorId,
                  sessionId:  callerSessionId,
                  startTime:  startTime,
                  endTime:    endTime,
                },
              });
            }
            await tx.slotReservation.create({
              data: {
                providerId: resolvedInstructorId,
                sessionId:  effectiveSessionId,
                startTime,
                endTime,
                expiresAt:  slotExpiresAt,
              },
            });
          }
        }

        // PH5-SCH-30 FIX: Claim idempotency key BEFORE booking.create.
        // Using create (not upsert) so PostgreSQL throws P2002 on duplicate,
        // which aborts this transaction before any Booking is created.
        // The P2002 is tagged with IDEM_KEY_CONFLICT before propagating so the
        // outer catch can distinguish it from unrelated unique constraint failures.
        if (idempotencyKey) {
          try {
            await (tx as any).bookingIdempotencyKey.create({
              data: {
                key: idempotencyKey,
                email: data.accountHolderEmail,
                bookingId: '__pending__',
                response: { pending: true },
              },
            });
          } catch (createErr: any) {
            if (createErr?.code === 'P2002') {
              // Tag this error so the outer catch knows it came specifically
              // from the idempotency key create — not from any other constraint.
              const tagged = new Error('IDEM_KEY_CONFLICT');
              (tagged as any).idemKeyConflict = true;
              (tagged as any).originalCode = createErr.code;
              throw tagged;
            }
            throw createErr; // propagate unexpected errors unchanged
          }
        }

        const newBooking = await tx.booking.create({
          data: {
            providerId: resolvedInstructorId,
            customerId: customerId,
            customerName,
            customerPhone,
            status: isShortNotice ? 'PENDING' : 'PENDING_PAYMENT',
            startTime: startTime ?? undefined,
            endTime: endTime ?? undefined,
            duration: firstLessonDurationMinutes,
            price: firstLessonPrice,
            // H-02 ACCOUNTING: Platform fee on the parent package booking must be 0.
            // The full package-level platform fee (e.g. $33.25) is collected via
            // packageTotalPaid and recorded in a separate PACKAGE_FEE Transaction by
            // the Stripe webhook. Individual lesson platformFee is set at confirmation.
            platformFee: 0,
            providerPayout: firstLessonPayout,
            // Lock commission rate at booking time Ã¢â‚¬â€ immutable even if platform rates change later.
            // Payout service uses this stored value, never re-fetches the live rate.
            commissionRate: commissionRateDecimal,
            pickupAddress: data.scheduledBookings?.[0]?.pickupLocation || null,
            notes: [
              data.scheduledBookings?.[0]?.notes || null,
              // D2: pickup geocoding failed — flag for the instructor
              pickupUnvalidated ? '[Pickup address could not be verified — instructor to confirm]' : null,
            ].filter(Boolean).join(' ') || null,
            isPackageBooking: data.hours > 1,
            packageHours: data.hours,
            packageHoursRemaining: data.hours - firstLessonDurationHours,
            packageTotalPaid: verifiedTotal,
            lockedHourlyRate: instructor.hourlyRate,
            lockedDiscountPct: serverPricing.discountPercentage,
            // H-01 FIX: lock the minimum-hour threshold for this discount tier at purchase time.
            // Used by calculatePartialPackageRefund() to re-evaluate tier eligibility on cancellation.
            // Must NOT be re-fetched from live PlatformSettings later — the discount was earned
            // against these terms, and admin changes must not retroactively alter the refund.
            lockedDiscountMinHours: serverPricing.discountMinHours > 0 ? serverPricing.discountMinHours : null,
            // Secure payment token Ã¢â‚¬â€ required alongside bookingId to access payment page
            paymentToken: crypto.randomUUID(),
          } as any,
        });

        // AUDIT FIX #14: Validate package booking price is per-lesson rate, not package total
        if (newBooking.isPackageBooking && newBooking.price === newBooking.packageTotalPaid) {
          logger.error('Package price corruption detected', {
            bookingId: newBooking.id,
            price: newBooking.price,
            packageTotalPaid: newBooking.packageTotalPaid,
            expectedPrice: firstLessonPrice,
          });
          throw new Error('INVALID_PACKAGE_PRICE: Booking price should be per-lesson rate, not package total');
        }

        // BV-13 fix: PDA test booking created INSIDE the transaction, atomically
        // with the lesson booking. Placeholder date 30 days out; the client
        // selects the real test date/time later. Failure here rolls back the
        // whole booking — a paid includeTestPackage can no longer be lost.
        if (pdaPlan) {
          await tx.pDATestBooking.create({
            data: {
              providerId: resolvedInstructorId,
              customerId: customerId!,
              configId: pdaPlan.configId,
              testCentreId: pdaPlan.testCentreId,
              testDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
              testTime: 'TBD',
              price: pdaPlan.price,
              discountPercent: pdaPlan.discountPercent,
              status: 'PENDING_PAYMENT',
              parentBookingId: newBooking.id,
            },
          });
        }

        // PH5-SCH-30 FIX (continued): Update the claimed key with real bookingId and response.
        // The key was claimed (create) before booking.create above.
        // Now that we have the real booking, store the response.
        if (idempotencyKey) {
          const checkoutUrl = !isShortNotice
            ? `${process.env.NEXTAUTH_URL}/booking/${newBooking.id}/payment?token=${(newBooking as any).paymentToken}`
            : undefined;
          const idemResponse: Record<string, any> = {
            success: true,
            bookingId: newBooking.id,
            isShortNotice,
            total: isShortNotice ? 0 : verifiedTotal,
            status: isShortNotice ? 'PENDING' : 'PENDING_PAYMENT',
            ...(checkoutUrl ? { checkoutUrl } : {}),
            providerId: resolvedInstructorId,
            hours: data.hours ?? null,
            _reqFingerprint: buildRequestFingerprint(data),
            packageType: data.packageType,
            bookingType: data.bookingType,
            ...(data.instructorQuery ? { instructorQuery: data.instructorQuery } : {}),
          };
          await (tx as any).bookingIdempotencyKey.update({
            where: { key: idempotencyKey },
            data: {
              bookingId: newBooking.id,
              response: idemResponse,
            },
          });
        }

        return newBooking;
        }, { isolationLevel: 'Serializable' }),
        { operationName: 'public-bulk-booking-create' },
      )
    } catch (err: any) {
      if (err.message === 'SLOT_TAKEN') {
        return NextResponse.json({ error: 'This time slot is no longer available. Please choose another.' }, { status: 409 });
      }
      // withSerializableRetry exhausted P2034 — concurrent booking won the slot
      if ((err as any)?.code === 'P2034') {
        return NextResponse.json({ error: 'This time slot was claimed by another booking. Please choose another.' }, { status: 409 });
      }
      // PAY-H-04 Layer 3: GiST exclusion constraint fired (PostgreSQL 23P01).
      // Catches races that slipped past the application overlap check.
      // Surface as the same 409 conflict response so callers behave identically.
      if (
        err.message?.includes('23P01') ||
        err.message?.includes('SlotReservation_no_overlap')
      ) {
        return NextResponse.json({ error: 'This time slot is no longer available. Please choose another.' }, { status: 409 });
      }
      // PH5-SCH-30 FIX: Check for the tagged IDEM_KEY_CONFLICT error thrown by
      // bookingIdempotencyKey.create() inside the transaction. This is unambiguous:
      // it can only come from that one specific operation, not from any other constraint.
      if ((err as any).idemKeyConflict && idempotencyKey) {
        logger.info('IDEM_KEY_CONFLICT — concurrent duplicate request caught', {
          idempotencyKey: idempotencyKey.substring(0, 20) + '...',
        });
        const stored = await (prisma as any).bookingIdempotencyKey.findUnique({
          where: { key: idempotencyKey },
        });
        if (stored && stored.bookingId !== '__pending__') {
          return NextResponse.json(stored.response, { status: 201 });
        }
        // Key exists but response not yet written (very narrow race) — treat as conflict
        return NextResponse.json({ error: 'Duplicate request — please retry in a moment.' }, { status: 409 });
      }
      throw err;
    }

    logger.info('Booking created', {
      bookingId: booking.id,
      firstLessonPrice,
      verifiedTotal,
      shortNotice: isShortNotice,
    });

    // Invalidate availability cache for this instructor+date so the next availability
    // query reflects the newly created booking immediately.
    // Use instructor-local date — not UTC slice — to match the cache key format.
    if (booking.startTime) {
      const { getLocalDateKey } = await import('@/lib/utils/timezone')
      const bookingLocalDate = getLocalDateKey(
        booking.startTime as Date,
        resolveTimezone((instructor as any)?.timezone) || timezoneFromState((instructor as any)?.state ?? '')
      )
      invalidateAvailabilityCache(resolvedInstructorId, bookingLocalDate)
    }

    // PDA test booking (when includeTestPackage) is created inside the booking
    // transaction above, atomically with the lesson booking (BV-13 fix). No
    // post-transaction PDA creation remains here.


    // Ã¢â€â‚¬Ã¢â€â‚¬ Send Booking Notification Email to Student Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // FIX: Bulk bookings now send email notification (was previously missing)
    // Email includes: lesson details, wallet top-up info, password setup link
    if (startTime && endTime && !isShortNotice) {
      try {
        const { emailService } = await import('@/lib/services/email');

        // Format lesson details for email
        const dateStr = startTime.toLocaleDateString('en-US', {
          weekday: 'long',
          month: 'long',
          day: 'numeric'
        });
        
        const timeStr = startTime.toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit'
        });
        
        const durationHours = firstLessonDurationHours;
        const lessonPrice = firstLessonPrice;
        
        // Calculate top-up amount including platform fee
        const platformFeeAmount = firstLessonPlatformFee;
        const topUpAmount = Math.round((lessonPrice + platformFeeAmount) * 100) / 100;

        // Determine action URL based on account status
        const clientUser = await (prisma.user.findUnique({
          where: { id: userId },
          select: { resetToken: true, resetTokenExpiry: true }
        }) as any);
        
        const isNewAccount = !!(clientUser?.resetToken && clientUser.resetTokenExpiry && clientUser.resetTokenExpiry > new Date());
        const actionUrl = isNewAccount
          ? `${process.env.NEXTAUTH_URL}/set-password?token=${clientUser!.resetToken}`
          : `${process.env.NEXTAUTH_URL}/login`;
        
        const actionLabel = isNewAccount ? 'Set Password & Top Up Ã¢â€ â€™' : 'Log In & Top Up Ã¢â€ â€™';

        await emailService.sendGenericEmail({
          from: 'DriveBook Bookings <bookings@drivebook.com.au>',
          to: data.accountHolderEmail,
          subject: `Ã°Å¸â€œâ€¦ ${getDisplayName(instructor)} booked a lesson for you Ã¢â‚¬â€ top up to confirm`,
          html: `
            <!DOCTYPE html>
            <html>
            <head>
              <style>
                body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
                .container { max-width: 600px; margin: 0 auto; padding: 20px; }
                .header { background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
                .content { background: #f9fafb; padding: 30px; border-radius: 0 0 10px 10px; }
                .lesson-box { background: white; padding: 20px; margin: 20px 0; border-radius: 8px; border-left: 4px solid #10b981; }
                .cta-box { background: #eff6ff; padding: 20px; margin: 20px 0; border-radius: 8px; text-align: center; }
                .button { display: inline-block; background: #2563eb; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 16px; }
                .footer { text-align: center; margin-top: 30px; color: #6b7280; font-size: 14px; }
              </style>
            </head>
            <body>
              <div class="container">
                <div class="header">
                  <h1 style="margin:0;font-size:24px;">Ã°Å¸â€œâ€¦ Lesson Booked for You</h1>
                </div>
                <div class="content">
                  <p>Hi ${data.accountHolderName},</p>
                  ${data.registrationType === 'myself' 
                    ? `<p>You have successfully booked a driving lesson with <strong>${getDisplayName(instructor)}</strong>.</p>`
                    : `<p><strong>${getDisplayName(instructor)}</strong> has booked a driving lesson for you.</p>`
                  }
                  <div class="lesson-box">
                    <h3 style="margin-top:0;">Lesson Details</h3>
                    <p style="margin:5px 0;"><strong>Date:</strong> ${dateStr}</p>
                    <p style="margin:5px 0;"><strong>Time:</strong> ${timeStr}</p>
                    <p style="margin:5px 0;"><strong>Duration:</strong> ${durationHours} hour${durationHours !== 1 ? 's' : ''}</p>
                    <p style="margin:5px 0;"><strong>Cost:</strong> $${lessonPrice.toFixed(2)}</p>
                  </div>
                  <div class="cta-box">
                    <h3 style="margin-top:0;">Top up your wallet to confirm</h3>
                    <p>You need <strong>$${topUpAmount.toFixed(2)}</strong> in your DriveBook wallet to confirm this booking.</p>
                    <a href="${actionUrl}" class="button">${actionLabel}</a>
                  </div>
                  <p style="color:#6b7280;font-size:14px;">Once your wallet is topped up, the booking will be confirmed automatically.</p>
                  <div class="footer"><p><strong>DriveBook</strong> Ã¢â‚¬â€ Your Driving Instructor Platform</p></div>
                </div>
              </div>
            </body>
            </html>
          `
        });

        logger.info('Booking notification email sent:', { bookingId: booking.id, email: data.accountHolderEmail });
      } catch (emailErr) {
        logger.error('Booking notification email failed (non-critical)', {
          error: emailErr instanceof Error ? emailErr.message : String(emailErr),
        });
        // Don't fail the booking if email fails Ã¢â‚¬â€ booking is already created
      }
    }

    if (isShortNotice) {
      try {
        const instructorUser = instructor.userId
          ? await (prisma.user.findUnique({ where: { id: instructor.userId }, select: { id: true } }) as any)
          : null;
        if (instructorUser) {
          await notifyShortNoticeBookingRequest(instructorUser.id, customerName, booking.id, startTime ?? new Date());
        }
        if (userId) {
          await notifyClientBookingPendingApproval(userId, instructor.name, booking.id, startTime ?? new Date(), instructor);
        }
      } catch (notifErr) {
        logger.error('Short-notice notification failed', {
          error: notifErr instanceof Error ? notifErr.message : String(notifErr),
        });
      }
    } else {
      // Normal booking Ã¢â‚¬â€ notify instructor a new booking was made
      try {
        const instructorUser = instructor.userId
          ? await (prisma.user.findUnique({ where: { id: instructor.userId }, select: { id: true } }) as any)
          : null;
        if (instructorUser) {
          await notifyBookingRequest(instructorUser.id, customerName, booking.id, startTime ?? new Date());
        }
        if (userId) {
          await notifyClientBookingConfirmed(userId, instructor.name, booking.id, startTime ?? new Date(), instructor);
        }
      } catch (notifErr) {
        logger.error('Booking notification failed', {
          error: notifErr instanceof Error ? notifErr.message : String(notifErr),
        });
      }
    }

    // FIX #12: Audit log on public booking creation Ã¢â‚¬â€ previously missing.
    // Required for dispute resolution ("I never made that booking").
    try {
      await prisma.auditLog.create({
        data: {
          action: 'BOOKING_CREATED',
          actorId: userId ?? 'GUEST',
          actorRole: 'CLIENT',
          targetType: 'BOOKING',
          targetId: booking.id,
          success: true,
          metadata: {
            providerId: resolvedInstructorId,
            customerName,
            customerPhone,
            startTime: startTime?.toISOString() ?? null,
            price: booking.price,
            isShortNotice,
            source: 'public_bulk',
          },
        },
      });
    } catch (auditErr) {
      logger.error('Audit log failed for booking creation', {
        error: auditErr instanceof Error ? auditErr.message : String(auditErr),
      });
    }

    // Persist idempotency response so retries get same result
    const checkoutUrl = (!isShortNotice)
      ? `${process.env.NEXTAUTH_URL}/booking/${booking.id}/payment?token=${(booking as any).paymentToken}`
      : undefined;

    // Ã¢â€â‚¬Ã¢â€â‚¬ Voice-friendly summary block Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    // Backend is the source of truth for these values Ã¢â‚¬â€ AI should not calculate them.
    //   instructor:       name to read aloud in confirmation
    //   package:          human label e.g. "10 Hour Package"
    //   packageHours:     total hours purchased
    //   scheduledHours:   hours consumed by lessons booked in this call
    //   scheduledLessons: number of lessons actually scheduled (for multi-lesson voice flow)
    //   remainingHours:   hours still available after this booking
    //   firstLesson:      pre-formatted instructor-local time e.g. "Monday 10:00 AM"
    //   paymentRequired:  false for short-notice (instructor approves first)
    //   slotHeldMinutes:  how long the SlotReservation holds before expiry
    //   pickupVerified:   false when address was spoken but geocoding failed
    const lessonDisplayTz = instructor?.timezone
      ? resolveTimezone(instructor.timezone)
      : timezoneFromState(instructor?.state);
    const firstLessonDisplay = startTime
      ? startTime.toLocaleString('en-AU', {
          weekday: 'long',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
          timeZone: lessonDisplayTz,
        })
      : null;

    const packageLabels: Record<string, string> = {
      PACKAGE_6:  '6 Hour Package',
      PACKAGE_10: '10 Hour Package',
      PACKAGE_15: '15 Hour Package',
      CUSTOM:     'Custom Package',
    };

    // Count lessons scheduled in this request (voice flow books one at a time,
    // but the field is accurate even if scheduledBookings[] grows in Phase 2).
    const scheduledLessons = data.scheduledBookings?.length ?? (startTime ? 1 : 0);
    const scheduledHours   = scheduledLessons * firstLessonDurationHours;
    const remainingHours   = data.hours - scheduledHours;

    const responsePayload: Record<string, any> = {
      success: true,
      bookingId: booking.id,
      bookingType: 'now',
      isShortNotice,
      total: isShortNotice ? 0 : verifiedTotal,
      status: isShortNotice ? 'PENDING' : 'PENDING_PAYMENT',
      includeTestPackage: data.includeTestPackage,
      ...(checkoutUrl ? { checkoutUrl } : {}),
      // voice Ã¢â‚¬â€ all fields the AI needs to read after booking, grouped under one key.
      // Web and mobile clients can ignore this object.
      voice: {
        instructor:       getDisplayName(instructor),
        package:          packageLabels[data.packageType] ?? data.packageType,
        packageHours:     data.hours,
        scheduledHours:   Math.round(scheduledHours * 10) / 10,
        scheduledLessons,
        remainingHours:   Math.round(remainingHours * 10) / 10,
        firstLesson:      firstLessonDisplay,
        paymentRequired:  !isShortNotice,
        slotHeldMinutes:  10,
        pickupVerified:   data.scheduledBookings?.[0]?.pickupValidated !== false,
        // Pre-assembled confirmation string the AI reads verbatim.
        // Avoids template construction in the prompt.
        // Uses getDisplayName Ã¢â‚¬â€ for BUSINESS accounts the school name is read, not the owner's personal name.
        confirmation: isShortNotice
          ? `${getDisplayName(instructor)} needs to approve this booking first. You will be notified within a few minutes.`
          : `Your ${packageLabels[data.packageType] ?? data.packageType} with ${getDisplayName(instructor)} is reserved for 10 minutes. A payment link has been sent to your phone.`,
      },
    };
    // (Idempotency key was already persisted inside the $transaction above)
    return NextResponse.json(responsePayload, { status: 201 });
  } catch (error) {
    if ((error as any)?.code === 'RECEPTIONIST_AUTH_DENIED') {
      const status = (error as any).status === 503 ? 503 : ((error as any).status === 401 ? 401 : 403)
      return NextResponse.json({ error: (error as Error).message }, { status })
    }
    if (error instanceof z.ZodError) {
      logger.error('Bulk booking Zod error', { issues: error.issues });
      return NextResponse.json({ error: 'Validation failed', issues: error.issues }, { status: 400 });
    }
    logger.error('Bulk booking error', {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
