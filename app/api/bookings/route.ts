import { NextRequest, NextResponse } from 'next/server'
import { getServerSession, type Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { invalidateAvailabilityCache } from '@/lib/services/availability'
import { emailService } from '@/lib/services/email'
import { sendWalletLessonReceipt } from '@/lib/services/receipt-email'
import { googleCalendarService } from '@/lib/services/googleCalendar'
import { logBookingAction, AuditAction } from '@/lib/services/auditLogger'
import { writeAuditLog, writeAuditLogSafe } from '@/lib/services/audit'
import { logger } from '@/lib/logger'
import { sendAlert } from '@/lib/services/alert-service'
import { paymentService } from '@/lib/services/payment'
import { getWalletBalance } from '@/lib/services/wallet-helpers'
import { notifyPaymentReceived } from '@/lib/services/notifications'
import { getNotifChannels, getBookingSettings } from '@/lib/config/platform-settings'
import { validateBookingSubmission } from '@/lib/booking/validateBookingSubmission'
import { requireActiveSubscription } from '@/lib/middleware/subscriptionValidation'
import { bookingRateLimit, checkRateLimit, getRateLimitIdentifier } from '@/lib/ratelimit'
import { getEffectiveCommissionRate, getPlatformFeeRate } from '@/lib/services/platform-pricing'
import { recordBookingPayment } from '@/lib/services/ledger-operations'
import { enqueueNotification, drainRetryQueueAsync } from '@/lib/services/notificationRetry'
import { z } from 'zod'
import { getDisplayName } from '@/lib/utils/account'
import { getProviderBookingsSender } from '@/lib/email/senders'
import { DEFAULT_TIMEZONE, resolveTimezone, timezoneFromState } from '@/lib/utils/timezone'
import type { Prisma } from '@prisma/client'
import { withSerializableRetry } from '@/lib/utils/transaction-retry'
import { checkBufferConflict } from '@/lib/booking/checkBufferConflict'

// Helper: provider effective gap (prep buffer vs travel time — max of the two)
function effectiveGapOf(p: { bookingBufferMinutes?: number | null; enableTravelTime?: boolean | null; travelTimeMinutes?: number | null } | null | undefined): number {
  const buf = p?.bookingBufferMinutes ?? 0
  const tra = p?.enableTravelTime ? (p.travelTimeMinutes ?? 0) : 0
  return Math.max(buf, tra)
}

// Helper: safely convert Prisma Decimal to JS number
const toNumber = (val: any): number => {
  if (val === null || val === undefined) return 0
  if (typeof val === 'number') return val
  if (val.toNumber) return val.toNumber()
  return Number(val) || 0
}

// Transaction config: SERIALIZABLE isolation prevents double-booking races
const SERIALIZABLE_TX = {
  isolationLevel: 'Serializable' as const,
  maxWait: 5000,
  timeout: 10000,
}

export const dynamic = 'force-dynamic'

// GET /api/bookings — list provider's bookings with pagination
export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.providerId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const providerId = session.user.providerId

    const { searchParams } = new URL(req.url)
    const from = searchParams.get('from')
    const to = searchParams.get('to')
    const statusParam = searchParams.get('status')
    const sourceFilter = searchParams.get('source') // 'platform' | 'offline' | null (all)
    const cursor = searchParams.get('cursor') // Booking ID for cursor-based pagination
    
    // Page size: allow 20, 30, 50, 100 — default 30, cap at 100
    const requestedLimit = parseInt(searchParams.get('limit') || '30', 10)
    const allowedLimits = [20, 30, 50, 100]
    const limit = allowedLimits.includes(requestedLimit) 
      ? requestedLimit 
      : allowedLimits.reduce((prev, curr) => 
          Math.abs(curr - requestedLimit) < Math.abs(prev - requestedLimit) ? curr : prev
        )

    // Status filter — validated against allowlist
    const VALID_STATUSES = ['PENDING', 'PENDING_PAYMENT', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'EXPIRED'] as const
    const defaultStatuses: string[] = ['PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW']
    const statuses = statusParam
      ? statusParam.split(',').map(s => s.trim()).filter((s): s is string => VALID_STATUSES.includes(s as any))
      : defaultStatuses

    const where: Prisma.BookingWhereInput = {
      providerId,
      status: { in: statuses },
      deletedAt: null, // Exclude soft-deleted bookings
      ...(from && { startTime: { gte: new Date(from) } }),
      ...(to && { endTime: { lte: new Date(to) } }),
      ...(sourceFilter && { source: sourceFilter }),
    }

    // Cursor-based pagination for efficient large datasets
    const bookings = await prisma.booking.findMany({
      where,
      take: limit + 1, // Fetch one extra to check if there's a next page
      ...(cursor && { 
        cursor: { id: cursor },
        skip: 1, // Skip the cursor itself
      }),
      orderBy: { startTime: 'desc' },
      include: {
        customer: {
          select: {
            name: true,
            phone: true,
            email: true,
          },
        },
      },
    })

    // Check if there are more results
    const hasMore = bookings.length > limit
    const results = hasMore ? bookings.slice(0, limit) : bookings
    const nextCursor = hasMore ? results[results.length - 1].id : null

    // Serialize Decimal fields to numbers for JSON + normalize customer data
    const serialized = results.map((b) => ({
      ...b,
      price: toNumber(b.price),
      platformFee: toNumber(b.platformFee),
      providerPayout: toNumber(b.providerPayout),
      commissionRate: toNumber(b.commissionRate),
      lockedHourlyRate: toNumber(b.lockedHourlyRate),
      offlineAmountPaid: b.offlineAmountPaid ? toNumber(b.offlineAmountPaid) : null,
      // Normalize: merge customerPhone from booking or client relation
      customerName: b.customerName ?? b.customer?.name ?? null,
      customerPhone: b.customerPhone ?? b.customer?.phone ?? null,
    }))

    return NextResponse.json({
      bookings: serialized,
      pagination: {
        limit,
        hasMore,
        nextCursor,
      },
    })
  } catch (error) {
    logger.error('Failed to fetch bookings', { error })
    return NextResponse.json(
      { error: 'Failed to fetch bookings' },
      { status: 500 }
    )
  }
}

const bookingSchema = z.object({
  customerId: z.string(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  bookingType: z.enum(['LESSON', 'PDA_TEST', 'MOCK_TEST']).optional().default('LESSON'),
  pickupAddress: z.string().optional(),
  pickupLatitude: z.number().optional(),
  pickupLongitude: z.number().optional(),
  dropoffAddress: z.string().optional(),
  notes: z.string().optional(),
  // PDA Test specific fields
  testCenterName: z.string().optional(),
  testCenterAddress: z.string().optional(),
})

export async function POST(req: NextRequest) {
  let session: Session | null = null
  try {
    session = await getServerSession(authOptions)
    if (!session?.user?.providerId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const providerId: string = session.user.providerId

    // Subscription check
    const subscriptionCheck = await requireActiveSubscription(session!.user!.id)
    if (!subscriptionCheck.valid) {
      return NextResponse.json({
        error: subscriptionCheck.message,
        requiresSubscription: true
      }, { status: 403 })
    }

    // Approval check — provider must be APPROVED before creating bookings
    // They can register and set up their profile while PENDING, but cannot book until approved.
    const instructorApproval = await prisma.provider.findUnique({
      where: { id: providerId },
      select: { approvalStatus: true, isActive: true }
    })
    if (
      !instructorApproval ||
      instructorApproval.approvalStatus !== 'APPROVED' ||
      instructorApproval.isActive !== true
    ) {
      return NextResponse.json({
        error: instructorApproval?.isActive === false
          ? 'Your account has been deactivated. Contact support for assistance.'
          : 'Your account is pending approval. You can create bookings once an admin approves your application.',
        requiresApproval: instructorApproval?.approvalStatus !== 'APPROVED',
        requiresActivation: instructorApproval?.isActive === false,
      }, { status: 403 })
    }

    // Rate limiting
    const rateLimitId = getRateLimitIdentifier(
      providerId,
      req.headers.get('x-forwarded-for'),
      'booking'
    )
    const rateLimitResult = await checkRateLimit(bookingRateLimit, rateLimitId)
    if (!rateLimitResult.success) {
      return NextResponse.json(
        { error: rateLimitResult.error },
        { status: 429, headers: rateLimitResult.headers }
      )
    }

    const body = await req.json()
    const data = bookingSchema.parse(body)

    // Reject legacy instructor add-on / special-service payloads
    if (
      Object.prototype.hasOwnProperty.call(body, 'specialServiceId') ||
      Object.prototype.hasOwnProperty.call(body, 'specialServiceName') ||
      Object.prototype.hasOwnProperty.call(body, 'specialServiceType') ||
      Object.prototype.hasOwnProperty.call(body, 'customPackageId') ||
      Object.prototype.hasOwnProperty.call(body, 'customPackagePrice')
    ) {
      return NextResponse.json({
        error: 'Instructor special services are not supported. Use standard hourly lessons, platform bulk packages (6/10/15h), or PDA test packs configured in instructor settings.'
      }, { status: 400 })
    }

    const newStart = new Date(data.startTime)
    const newEnd = new Date(data.endTime)
    const now = new Date()

    // Past booking guard
    if (newStart < now) {
      return NextResponse.json({ error: 'Cannot create bookings in the past' }, { status: 400 })
    }

    // End time must be after start time
    if (newEnd <= newStart) {
      return NextResponse.json({ error: 'End time must be after start time' }, { status: 400 })
    }

    // Duration bounds: minimum 15 minutes, maximum 8 hours
    const durationMs = newEnd.getTime() - newStart.getTime()
    if (durationMs < 15 * 60 * 1000) {
      return NextResponse.json({ error: 'Booking duration must be at least 15 minutes' }, { status: 400 })
    }
    if (durationMs > 8 * 60 * 60 * 1000) {
      return NextResponse.json({ error: 'Booking duration cannot exceed 8 hours' }, { status: 400 })
    }

    // Policy (PB-SEC-02): the minimum advance-notice window applies to student-facing
    // online bookings only (public bulk route and combined route). This route is
    // provider-authenticated — the instructor is creating a booking for their own
    // student, and may legitimately arrange a last-minute lesson. No min-advance gate.
    // The maximum advance window remains as a sanity check.
    const bookingSettings = getBookingSettings()
    const maxAdvanceMs = bookingSettings.maxAdvanceDays * 24 * 60 * 60 * 1000
    if (newStart.getTime() - now.getTime() > maxAdvanceMs) {
      return NextResponse.json({
        error: `Bookings cannot be made more than ${bookingSettings.maxAdvanceDays} days in advance`
      }, { status: 400 })
    }

    // Verify customer belongs to this provider
    const client = await prisma.customer.findFirst({
      where: {
        id: data.customerId,
        OR: [
          { preferredProviderId: providerId },
          { bookings: { some: { providerId: providerId } } },
        ],
      },
      include: { user: true },
    }) as (Awaited<ReturnType<typeof prisma.customer.findFirst>> & { status: string }) | null
    if (!client) {
      return NextResponse.json({ error: 'Client not found or does not belong to you' }, { status: 404 })
    }

    // Suspended client guard
    if (client.status === 'SUSPENDED') {
      return NextResponse.json({ error: 'Cannot book with suspended client' }, { status: 403 })
    }

    // Get provider for pricing + calendar check
    const instructor = await prisma.provider.findUnique({
      where: { id: providerId },
      select: {
        id: true,
        name: true,
        approvalStatus: true,
        isActive: true,
        subscriptionStatus: true,
        subscriptionTier: true,
        syncGoogleCalendar: true,
        businessName: true,  // WLA-015 FIX: needed for white-label email sender
        businessModel: true, // Phase A: SaaS interim activation gate input
        hourlyRate: true,
        timezone: true,
        state: true,
        bookingBufferMinutes: true,
        enableTravelTime: true,
        travelTimeMinutes: true,
        user: { select: { email: true } },
      },
    })
    if (!instructor) {
      return NextResponse.json({ error: 'Instructor not found' }, { status: 404 })
    }

    // Calculate price — always server-side, never trust client input
    const durationHours = (newEnd.getTime() - newStart.getTime()) / (1000 * 60 * 60)
    
    const lessonPrice = parseFloat((instructor.hourlyRate * durationHours).toFixed(2))
    const instructorTimezone = instructor.timezone
      ? resolveTimezone(instructor.timezone)
      : timezoneFromState(instructor.state)
    
    // MEDIUM-10 FIX: Get platform fee rate from DB instead of hardcoding
    const platformFeeRate = await getPlatformFeeRate()
    const platformFee = parseFloat((lessonPrice * (platformFeeRate / 100)).toFixed(2))
    const commissionRatePct = await getEffectiveCommissionRate(instructor.subscriptionTier ?? 'BASIC', instructor.businessModel)
    const commissionRate = commissionRatePct / 100
    const providerPayout = parseFloat((lessonPrice * (1 - commissionRate)).toFixed(2))

    // ── Shared submission validation (PROVIDER profile) ──────────────────────
    // Durations, working-hours containment, availability exceptions, and the
    // buffer/travel gap apply (D1). Min-advance is exempt (PB-SEC-02): the
    // instructor may arrange last-minute lessons. Service-area is exempt with
    // an explicit audited exception when the pickup is beyond the effective
    // radius (D3) — the SERVICE_AREA_EXCEPTION warning is written into the
    // booking's audit record below.
    const providerValidation = await validateBookingSubmission({
      providerId,
      profile: 'PROVIDER',
      slots: [{ startUtc: newStart, durationMinutes: Math.round(durationHours * 60) }],
      pickupAddress: data.pickupAddress || null,
    })
    if (!providerValidation.ok) {
      const f = providerValidation.failure as any
      const status = f.code === 'BUFFER_CONFLICT' ? 409 : 400
      return NextResponse.json({ error: f.message, code: f.code }, { status })
    }
    const serviceAreaException = providerValidation.ok
      ? providerValidation.warnings.find(w => w.code === 'SERVICE_AREA_EXCEPTION') ?? null
      : null

    // Phase A (Section 15.A2): SaaS interim activation gate — provider-created
    // bookings for SaaS accounts stay blocked until Phases B/C pass and the
    // flag is ON.
    {
      const { saasPaymentsBlocked, SAAS_PAYMENTS_BLOCKED_RESPONSE } = await import('@/lib/services/saas-gate')
      if (await saasPaymentsBlocked(instructor as any)) {
        return NextResponse.json(SAAS_PAYMENTS_BLOCKED_RESPONSE, { status: 503 })
      }
    }

    // -- WALLET CHECK ----------------------------------------------------------
    // Every client added via POST /api/clients now has a userId (silently
    // created). The no-account path is a legacy edge case — handle gracefully.
    if (!client.userId) {
      return NextResponse.json({
        error: 'Client account not set up. Please remove and re-add this client.',
        noAccount: true,
      }, { status: 422 })
    }

    // TODO: Unify with in-transaction aggregate check — two balance methods can disagree on borderline balances
    const { balance } = await getWalletBalance(client.userId)
    if (balance < lessonPrice) {
      // Create booking as PENDING_PAYMENT — no wallet deduction yet.
      // Send the student an email: "your instructor booked a lesson, top up to confirm."
      // This is the natural first contact — they have a real reason to act.
      
      // -- ATOMIC TRANSACTION FOR RACE CONDITION PREVENTION -------------------------
      // Use Prisma transaction to atomically:
      // 1. Check for slot conflicts (within transaction lock)
      // 2. Create booking
      // This prevents race conditions where multiple requests could book same slot
      const pickupLocation = data.pickupAddress || client.defaultPickupAddress || null
      
      let pendingBooking
      try {
        pendingBooking = await withSerializableRetry(
          () => prisma.$transaction(async (tx) => {
          // Authoritative buffer-aware slot conflict check (symmetric gap rule)
          const slotConflict = await checkBufferConflict(tx, {
            providerId:          providerId,
            startTime:           newStart,
            endTime:             newEnd,
            effectiveGapMinutes: effectiveGapOf(instructor),
          })
          if (slotConflict) throw new Error('SLOT_CONFLICT')

          // Create booking atomically within the transaction
          return await tx.booking.create({
            data: {
              providerId: providerId,
              customerId: data.customerId,
              customerName: client.name,
              customerPhone: client.phone,
              bookingType: data.bookingType,
              startTime: newStart,
              endTime: newEnd,
              duration: durationHours * 60,
              price: lessonPrice,
              platformFee,
              providerPayout,
              commissionRate,
              // Lock hourly rate at booking time — immutable even if instructor changes rate later.
              lockedHourlyRate: instructor.hourlyRate,
              isFirstBooking: false,
              isPaid: false,
              pickupAddress: pickupLocation,
              pickupLatitude: data.pickupLatitude ?? client.defaultPickupLat,
              pickupLongitude: data.pickupLongitude ?? client.defaultPickupLng,
              dropoffAddress: data.dropoffAddress,
              notes: data.notes,
              status: 'PENDING_PAYMENT',
              createdBy: 'provider',
              originalStartTime: newStart,
            },
            include: { customer: true, provider: { include: { user: true } } }
          })
          }, SERIALIZABLE_TX),
          { operationName: 'pending-payment-booking' }
        )
      } catch (txError) {
        if ((txError as Error).message === 'SLOT_CONFLICT') {
          return NextResponse.json({ 
            error: 'Time slot already booked by another request. Please select a different time.' 
          }, { status: 409 })
        }
        throw txError
      }

      // Send "top up to confirm" email — always includes a fresh setup/login link
      try {
        const shortfall = parseFloat((lessonPrice - balance).toFixed(2))
        const topUpAmount = parseFloat((shortfall / (1 - platformFeeRate / 100)).toFixed(2))
        const dateStr = newStart.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: instructorTimezone })
        const timeStr = newStart.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', timeZone: instructorTimezone })

        // Always generate a fresh setup/reset token so the email link works
        // regardless of whether account was just created or was added days ago.
        // This is safe — it only lets them set a password, not bypass payment.
        const { randomUUID } = await import('crypto')
        const freshToken = randomUUID()
        const freshExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 hours
        await prisma.user.update({
          where: { id: client.userId! },
          data: { resetToken: freshToken, resetTokenExpiry: freshExpiry },
        })

        const actionUrl = `${process.env.NEXTAUTH_URL}/set-password?token=${freshToken}`
        const actionLabel = 'Set up your account & Top Up'

        await emailService.sendGenericEmail({
          from: getProviderBookingsSender(instructor),  // WLA-015 FIX
          to: client.email,
          subject: `${instructor.name} booked a lesson for you — top up to confirm`,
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
                  <h1 style="margin:0;font-size:24px;">Lesson Booked for You</h1>
                </div>
                <div class="content">
                  <p>Hi ${client.name},</p>
                  <p><strong>${instructor.name}</strong> has booked a driving lesson for you.</p>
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
                  <div class="footer"><p><strong>DriveBook</strong> — Your Driving Instructor Platform</p></div>
                </div>
              </div>
            </body>
            </html>
          `
        })
      } catch (e) {
        logger.error('Top-up email failed', {
          error: e instanceof Error ? e.message : String(e),
          bookingId: pendingBooking.id,
          clientEmail: client.email,
        })
        // Queue for retry — client won't see their booking confirmation if this stays lost
        await enqueueNotification({
          channel: 'EMAIL',
          recipient: client.email,
          subject: `Lesson booked — top up to confirm`,
          body: `<p>Hi ${client.name}, your lesson was booked but the confirmation email failed to send. Please log in to view your booking.</p>`,
          idempotencyKey: `topup-email-${pendingBooking.id}`,
          bookingId: pendingBooking.id,
          userId: client.userId ?? undefined,
        })
        void drainRetryQueueAsync()
      }

      // AUDIT-01/02 fix (Tier 4): pending-payment booking — not yet financial,
      // wallet has not been debited. Audit failure here is non-critical.
      await writeAuditLogSafe({
        action:     'BOOKING_CREATED',
        actorId:    providerId,
        actorRole:  'provider',
        targetType: 'BOOKING',
        targetId:   pendingBooking.id,
        metadata:   {
          customerId: data.customerId,
          price: pendingBooking.price,
          pendingPayment: true,
          // D3: provider-authored booking outside the effective service radius is
          // the approved service-area exception — recorded explicitly, not as a
          // generic booking-created entry.
          ...(serviceAreaException ? { serviceAreaException: true, ...serviceAreaException } : {}),
        },
      })

      return NextResponse.json({
        success: true,
        booking: pendingBooking,
        pendingPayment: true,
        message: `Booking created. An email has been sent to ${client.email} to top up their wallet and confirm.`,
      }, { status: 201 })
    }

    // -- AVAILABILITY CHECK & BOOKING CREATION (atomic transaction) ------------
    // NO pre-check outside transaction — eliminates TOCTOU race condition.
    // All validation (slot conflict, wallet, etc) happens atomically within transaction.
    // If check fails, entire transaction rolls back (no partial booking created).

    // -- CREATE BOOKING + DEDUCT WALLET (atomic) -------------------------------
    type BookingWithRelations = Prisma.BookingGetPayload<{
      include: { customer: true; provider: { include: { user: true } } }
    }>
    let booking: BookingWithRelations
    try {
      booking = await withSerializableRetry(
        () => prisma.$transaction(async (tx) => {
        // isFirstBooking inside transaction — prevents race condition on concurrent requests
        const completedCount = await tx.booking.count({
          where: {
            providerId: providerId,
            customerId: data.customerId,
            status: 'COMPLETED',
          },
        })
        const isFirstBooking = completedCount === 0

        // All checks happen atomically — eliminates TOCTOU race condition
        const pickupLocation = data.pickupAddress || client.defaultPickupAddress || null
        const pickupLat = data.pickupLatitude ?? client.defaultPickupLat
        const pickupLng = data.pickupLongitude ?? client.defaultPickupLng

        // Re-check wallet balance inside transaction to prevent race conditions
        // Use aggregate (not findMany) — avoids loading all transactions into memory
        const wallet = await tx.clientWallet.findUnique({ where: { userId: client.userId! } })
        if (!wallet) throw new Error('Wallet not found')

        const now = new Date()
        const balanceAgg = await tx.walletTransaction.aggregate({
          where: { walletId: wallet.id, status: 'CONFIRMED', type: 'CREDIT',
            OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] },
          _sum: { amount: true },
        })
        const debitAgg = await tx.walletTransaction.aggregate({
          where: { walletId: wallet.id, status: 'CONFIRMED', type: 'DEBIT' },
          _sum: { amount: true },
        })
        const txBalance = toNumber(balanceAgg._sum.amount) - toNumber(debitAgg._sum.amount)
        if (txBalance < lessonPrice) throw new Error('INSUFFICIENT_BALANCE')

        // -- Definitive buffer-aware slot conflict check inside transaction --
        const slotConflict = await checkBufferConflict(tx, {
          providerId:          providerId,
          startTime:           newStart,
          endTime:             newEnd,
          effectiveGapMinutes: effectiveGapOf(instructor),
        })
        if (slotConflict) throw new Error('SLOT_TAKEN')

        // Deduct from wallet — ledger is the sole source of truth (no balance field update)
        await tx.walletTransaction.create({
          data: {
            walletId: wallet.id,
            type: 'DEBIT',
            amount: lessonPrice,
            description: `Lesson booking — ${newStart.toLocaleDateString('en-AU', { timeZone: instructorTimezone })} ${newStart.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', timeZone: instructorTimezone })}`,
            status: 'CONFIRMED',
          }
        })

        // Create booking
        const newBooking = await tx.booking.create({
          data: {
            providerId: providerId,
            customerId: data.customerId,
            customerName: client.name,
            customerPhone: client.phone,
            bookingType: data.bookingType,
            startTime: newStart,
            endTime: newEnd,
            duration: durationHours * 60,
            price: lessonPrice,
            platformFee,
            providerPayout,
            commissionRate,
            // Lock hourly rate at booking time — immutable even if instructor changes rate later.
            lockedHourlyRate: instructor.hourlyRate,
            isFirstBooking,
            isPaid: true,
            paidAt: now,
            pickupAddress: pickupLocation,
            pickupLatitude: pickupLat,
            pickupLongitude: pickupLng,
            dropoffAddress: data.dropoffAddress,
            notes: data.notes,
            status: 'CONFIRMED',
            createdBy: 'provider',
            originalStartTime: newStart,
          },
          include: { customer: true,
            provider: { include: { user: true } }
          }
        })

        // Create transaction record
        await tx.transaction.create({
          data: {
            bookingId: newBooking.id,
            providerId: providerId,
            type: 'BOOKING_PAYMENT',
            amount: lessonPrice,
            platformFee,
            providerPayout,
            commissionRate,
            status: 'COMPLETED',
            description: `Booking payment — ${isFirstBooking ? 'First booking with client' : 'Repeat booking'}`,
            metadata: { isFirstBooking },
          }
        })

        // AUDIT-01/02 fix (Tier 1): audit written atomically with financial state change.
        // If this write fails the entire transaction rolls back — wallet debit never commits.
        await writeAuditLog(tx, {
          action:     'BOOKING_CREATED',
          actorId:    providerId,
          actorRole:  'provider',
          targetType: 'BOOKING',
          targetId:   newBooking.id,
          metadata:   {
            customerId: data.customerId,
            price: lessonPrice,
            durationHours,
            isPaid: true,
            ...(serviceAreaException ? { serviceAreaException: true, ...serviceAreaException } : {}),
          },
        })

        return newBooking
          }, SERIALIZABLE_TX),
        { operationName: 'confirmed-booking' }
      )
    } catch (error) {
      if (error instanceof Error && ['SLOT_TAKEN', 'SLOT_ALREADY_BOOKED', 'SLOT_CONFLICT'].includes(error.message)) {
        return NextResponse.json({
          error: 'Time slot already booked. Please select a different time.',
        }, { status: 409 })
      }
      if (error instanceof Error && error.message === 'INSUFFICIENT_BALANCE') {
        return NextResponse.json({
          error: 'Insufficient wallet balance.',
          insufficientBalance: true,
        }, { status: 422 })
      }
      throw error
    }

    // Narrow booking.customer — customerId is optional in schema so Prisma types it
    // as Customer | null. The booking.create above always supplies customerId, so
    // customer is guaranteed to be present. Guard once here rather than scattering
    // ! assertions throughout the notification/receipt code below.
    if (!booking.customer) {
      logger.error('Booking created without customer relation — data integrity issue', {
        bookingId: booking.id,
        providerId,
      })
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }

    // Audit is now written atomically inside the $transaction above (AUDIT-01/02 fix).
    // No post-transaction audit needed for the confirmed-booking path.

    // Invalidate availability cache for this instructor+date so the next slot
    // query reflects the newly created booking immediately.
    try {
      if (booking.startTime) {
        // Invalidate using the instructor-local date, not UTC slice.
        // A Perth booking at 23:00 UTC is the next local calendar day.
        const { getLocalDateKey } = await import('@/lib/utils/timezone')
        const localInvalidateDate = getLocalDateKey(booking.startTime, instructorTimezone)
        invalidateAvailabilityCache(providerId, localInvalidateDate)
      }
    } catch (cacheErr) {
      logger.error('Availability cache invalidation failed (non-critical)', {
        error: cacheErr instanceof Error ? cacheErr.message : String(cacheErr),
        bookingId: booking.id,
      })
    }

    // FinancialLedger — record booking payment with deterministic idempotency keys
    // Written after the $transaction commits so the DB connection is clean.
    // Idempotent: safe to retry — duplicate idempotencyKey is silently ignored.
    try {
      if (booking.isPaid && client.userId) {
        // ledger identity: totalAmount === platformFee + providerPayout
        // DISTINCTION: booking.platformFee = student-paid fee (policy §2.2, not re-charged here).
        // ledgerFee = commission deducted from lesson price to compute instructor payout.
        const bPrice    = Number(booking.price ?? 0);
        const bPayout   = Number(booking.providerPayout ?? 0);
        const ledgerFee = parseFloat((bPrice - bPayout).toFixed(2));
        await recordBookingPayment({
          bookingId: booking.id,
          userId: client.userId,
          providerId: providerId,
          totalAmount: booking.price,
          platformFee: ledgerFee,
          providerPayout: booking.providerPayout ?? 0,
          createdBy: session!.user!.id,
        })
      }
    } catch (ledgerErr) {
      logger.error('[CRITICAL] Ledger write failed after booking commit', {
        bookingId: booking.id,
        userId: client.userId,
        amount: toNumber(booking.price),
        error: ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr),
      })
      void sendAlert({
        type: 'RECONCILIATION_ISSUES',
        severity: 'WARNING',
        message: `Ledger write failed for booking ${booking.id} — reconciliation required`,
        entityId: booking.id,
        metadata: {
          bookingId: booking.id,
          userId: client.userId,
          amount: toNumber(booking.price),
          idempotencyKey: `booking-${booking.id}-payment`,
        },
      })
    }

    // Google Calendar sync (non-critical)
    try {
      if (instructor.syncGoogleCalendar) {
        const result = await googleCalendarService.createCalendarEvent(
          providerId,
          {
            id: booking.id,
            startTime: newStart,
            endTime: newEnd,
            customerName: client.name,
            customerPhone: client.phone,
            pickupAddress: data.pickupAddress,
            notes: data.notes,
          }
        )
        if (result.success && result.eventId) {
          await prisma.booking.update({
            where: { id: booking.id },
            data: { googleCalendarEventId: result.eventId }
          })
        }
      }
    } catch (e) {
      logger.error('Calendar sync failed', {
        error: e instanceof Error ? e.message : String(e),
        bookingId: booking.id,
      })
    }

    // Email confirmation + receipt — with SMS + in-app fallback if email fails
    try {
      await emailService.sendBookingConfirmation({
        customerName: booking.customer.name,
        customerEmail: booking.customer.email,
        instructorName: getDisplayName(booking.provider),
        instructorEmail: booking.provider.user!.email,
        startTime: booking.startTime!,
        endTime: booking.endTime!,
        pickupAddress: booking.pickupAddress || undefined,
        provider: booking.provider,  // WLA-015 FIX: pass provider for white-label From display
      })
    } catch (e) {
      logger.error('Email confirmation failed — attempting SMS + in-app fallback', {
        error: e instanceof Error ? e.message : String(e),
        bookingId: booking.id,
        clientEmail: booking.customer?.email,
      })

      // Fallback 1: SMS to client if they have a phone number
      if (client.phone) {
        try {
          const { smsService } = await import('@/lib/services/sms');
          await smsService.sendBookingConfirmation({
            customerPhone: client.phone,
            customerName: client.name,
            instructorName: getDisplayName(booking.provider),
            startTime: booking.startTime!,
            price: toNumber(booking.price),
          });
        } catch (smsErr) {
          logger.error('SMS fallback also failed', {
            error: smsErr instanceof Error ? smsErr.message : String(smsErr),
            bookingId: booking.id,
          })
          // Queue SMS retry as well
          await enqueueNotification({
            channel: 'SMS',
            recipient: client.phone,
            body: `Booking confirmed on ${booking.startTime!.toLocaleDateString('en-AU', { timeZone: instructorTimezone })}. Cost: $${toNumber(booking.price).toFixed(2)}`,
            idempotencyKey: `booking-confirm-sms-${booking.id}`,
            bookingId: booking.id,
            userId: client.userId ?? undefined,
          })
          void drainRetryQueueAsync()
        }
      }

      // Queue email retry — client must get their confirmation
      await enqueueNotification({
        channel: 'EMAIL',
        recipient: booking.customer.email,
        subject: `Booking Confirmed — ${booking.startTime!.toLocaleDateString('en-AU', { timeZone: instructorTimezone })}`,
        body: `<p>Hi ${booking.customer.name}, your lesson with ${getDisplayName(booking.provider)} is confirmed. Log in to view details.</p>`,
        idempotencyKey: `booking-confirm-email-${booking.id}`,
        bookingId: booking.id,
        userId: client.userId ?? undefined,
      })
      void drainRetryQueueAsync()

      // Fallback 2: In-app notification so the client sees confirmation in their dashboard
      if (client.userId) {
        try {
          const { notifyClientBookingConfirmed } = await import('@/lib/services/notifications');
          await notifyClientBookingConfirmed(
            client.userId,
            booking.provider.name,
            booking.id,
            booking.startTime!,
            booking.provider
          );
        } catch (notifErr) {
          logger.error('In-app notification fallback also failed', {
            error: notifErr instanceof Error ? notifErr.message : String(notifErr),
            bookingId: booking.id,
          })
        }
      }
    }

    try {
      // Compute authoritative wallet balance from ledger (not stale balance field)
      const clientWallet = await prisma.clientWallet.findUnique({ where: { userId: client.userId! } })
      const displayNow = new Date()
      const [creditAgg, debitAgg] = await Promise.all([
        prisma.walletTransaction.aggregate({
          where: { walletId: clientWallet!.id, status: 'CONFIRMED', type: 'CREDIT',
            OR: [{ expiresAt: null }, { expiresAt: { gte: displayNow } }] },
          _sum: { amount: true },
        }),
        prisma.walletTransaction.aggregate({
          where: { walletId: clientWallet!.id, status: 'CONFIRMED', type: 'DEBIT' },
          _sum: { amount: true },
        }),
      ])
      const walletAfter = toNumber(creditAgg._sum.amount) - toNumber(debitAgg._sum.amount)
      await sendWalletLessonReceipt({
        customerName: booking.customer.name,
        customerEmail: booking.customer.email,
        receiptId: booking.id,
        bookedAt: now,
        instructorName: booking.provider.name,
        lessonDate: newStart,
        durationHours,
        hourlyRate: instructor.hourlyRate,
        lessonCost: lessonPrice,
        walletBalanceBefore: walletAfter + lessonPrice,
        walletBalanceAfter: walletAfter,
        bookedBy: 'provider',
        bookingId: booking.id,
      })
    } catch (e) {
      logger.error('Receipt email failed', {
        error: e instanceof Error ? e.message : String(e),
        bookingId: booking.id,
      })
      await enqueueNotification({
        channel: 'EMAIL',
        recipient: booking.customer.email,
        subject: `Receipt — Lesson on ${newStart.toLocaleDateString('en-AU', { timeZone: instructorTimezone })}`,
        body: `<p>Hi ${booking.customer.name}, your wallet was charged $${lessonPrice.toFixed(2)} for your lesson with ${booking.provider.name}. Log in to view your receipt.</p>`,
        idempotencyKey: `booking-receipt-email-${booking.id}`,
        bookingId: booking.id,
        userId: client.userId ?? undefined,
      })
      void drainRetryQueueAsync()
    }

    // In-app notification — PAYMENT_RECEIVED (not BOOKING_REQUEST, booking is already confirmed)
    try {
      const payChannels = getNotifChannels('PAYMENT_RECEIVED')
      if (payChannels.inApp && session!.user!.id) {
        await notifyPaymentReceived(session!.user!.id, toNumber(booking.price), client.name, booking.id)
      }
    } catch (e) {
      logger.error('In-app payment notification failed', {
        error: e instanceof Error ? e.message : String(e),
        bookingId: booking.id,
      })
    }

    return NextResponse.json({ success: true, booking }, { status: 201 })
  } catch (error: any) {
    // Handle race condition: slot already booked
    if (['SLOT_ALREADY_BOOKED', 'SLOT_TAKEN', 'SLOT_CONFLICT'].includes(error?.message)) {
      return NextResponse.json({ 
        error: 'Time slot was just taken. Please choose another time.',
        slotConflict: true 
      }, { status: 409 })
    }
    
    // Handle wallet insufficient balance
    if (error?.message === 'INSUFFICIENT_BALANCE' || error?.message === 'WALLET_INSUFFICIENT') {
      return NextResponse.json({ 
        error: 'Insufficient wallet balance', 
        insufficientBalance: true 
      }, { status: 422 })
    }
    
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 })
    }
    logger.error('Create booking error', {
      error: error instanceof Error ? error.message : String(error),
      providerId: session?.user?.providerId,
    })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
