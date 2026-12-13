import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth/next'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { checkProviderEligible } from '@/lib/booking/checkProviderEligible'
import { validateBookingSubmission } from '@/lib/booking/validateBookingSubmission'
import { bookingRateLimit, checkRateLimit, getRateLimitIdentifier } from '@/lib/ratelimit'
import { z } from 'zod'
import { localDateTimeToUTC, resolveTimezone } from '@/lib/utils/timezone'

export const dynamic = 'force-dynamic'

const combinedBookingSchema = z.object({
  providerId: z.string().min(1, 'Instructor ID required'),
  
  // Lesson booking
  lesson: z.object({
    startTime: z.string().datetime('Invalid start time'),
    duration: z.number().min(30).max(480),
    pickupAddress: z.string().optional(),
    pickupLatitude: z.number().optional(),
    pickupLongitude: z.number().optional(),
    notes: z.string().optional()
  }).optional(),
  
  // PDA test booking
  pdaTest: z.object({
    configId: z.string().min(1, 'PDA config required'),
    testCentreId: z.string().min(1, 'Test centre required'),
    testDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    testTime: z.string().regex(/^([0-1]?\d|2[0-3]):[0-5]\d$/)
  }).optional()
}).refine(
  data => data.lesson || data.pdaTest,
  { message: 'At least one of lesson or PDA test must be provided' }
)

/**
 * POST /api/bookings/combined
 * 
 * Create a combined booking (lesson + PDA test together).
 * Both are optional but at least one must be provided.
 * 
 * Request body:
 * {
 *   providerId: string
 *   lesson?: {
 *     startTime: ISO datetime
 *     duration: minutes
 *     pickupAddress?: string
 *     pickupLatitude?: number
 *     pickupLongitude?: number
 *     notes?: string
 *   }
 *   pdaTest?: {
 *     configId: string
 *     testCentreId: string
 *     testDate: YYYY-MM-DD
 *     testTime: HH:mm
 *   }
 * }
 * 
 * Response:
 * {
 *   success: true
 *   bookings: {
 *     lesson?: { id, startTime, duration, price, ... }
 *     pdaTest?: { id, testDate, testTime, price, ... }
 *   }
 *   totals: {
 *     subtotal: number
 *     discount: number
 *     total: number
 *   }
 * }
 */
export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const body = await req.json()
    const data = combinedBookingSchema.parse(body)

    // WLA-008-C fix: rate-limit combined booking requests to prevent
    // slot-squatting. A client who knows an instructor's calendar can fill
    // every open slot with PENDING (unpaid) bookings at zero cost without
    // a rate limit. Using the same bookingRateLimit as the single-booking route.
    const rlId = getRateLimitIdentifier(session!.user!.email ?? 'anon', req.headers.get('x-forwarded-for'), 'combined-booking')
    const rl = await checkRateLimit(bookingRateLimit, rlId)
    if (!rl.success) {
      return NextResponse.json({ error: rl.error }, { status: 429, headers: rl.headers })
    }

    // Verify user and client
    const user = await prisma.user.findUnique({
      where: { email: session!.user!.email }
    })

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const client = await prisma.customer.findFirst({
      where: { userId: user.id },
      orderBy: { id: 'desc' },
    })

    if (!client) {
      return NextResponse.json(
        { error: 'Client not found or does not belong to you' },
        { status: 404 }
      )
    }

    // Verify instructor exists — full eligibility gate (DOC-EXP-01)
    // Checks: approvalStatus=APPROVED, isActive, subscription, acceptingBookings, document expiry.
    // Note: combined route accepts providerId from request body — ownership is NOT asserted here
    // (the client picks their instructor). The eligibility gate ensures the chosen instructor
    // is currently authorised to deliver lessons.
    const eligible = await checkProviderEligible(data.providerId, prisma)
    if (!eligible.allowed) {
      return NextResponse.json(
        { error: eligible.error, code: eligible.code },
        { status: eligible.status },
      )
    }
    const instructor = eligible.provider

    // Phase A (Section 15.A2): SaaS interim activation gate (see public single route).
    {
      const { saasPaymentsBlocked, SAAS_PAYMENTS_BLOCKED_RESPONSE } = await import('@/lib/services/saas-gate')
      if (await saasPaymentsBlocked(instructor as any)) {
        return NextResponse.json(SAAS_PAYMENTS_BLOCKED_RESPONSE, { status: 503 })
      }
    }

    // ── Shared submission validation (BV-01/02/05-pre) ─────────────────────────
    // Durations, working-hours containment, min/max advance, availability
    // exceptions, buffer/travel gap, and service-area policy (D1-D4) —
    // one authoritative implementation. Replaces the previous inline
    // min-advance-only check (which also left durations and working hours
    // unvalidated). The PDA test component is intentionally excluded: the
    // test happens at a test centre, outside the instructor's working hours.
    let lessonDurationMinutes = 0
    let pickupUnvalidated = false
    if (data.lesson) {
      lessonDurationMinutes = data.lesson.duration
      const validation = await validateBookingSubmission({
        providerId: data.providerId,
        profile: 'STUDENT_ONLINE',
        slots: [{ startUtc: data.lesson.startTime, durationMinutes: lessonDurationMinutes }],
        pickupAddress: data.lesson.pickupAddress,
      })
      if (!validation.ok) {
        const f = validation.failure as any
        const status = f.code === 'BUFFER_CONFLICT' ? 409 : 400
        return NextResponse.json(
          { error: f.message, code: f.code, ...(f.code === 'SHORT_NOTICE' ? { minAdvanceHours: f.minAdvanceHours } : {}) },
          { status },
        )
      }
      pickupUnvalidated = validation.warnings.some(w => w.code === 'PICKUP_UNVALIDATED')
    }

    const bookings: any = {}
    let subtotal = 0
    let totalDiscount = 0

    // ── Pre-flight conflict checks (fast-fail before opening the transaction) ───
    // These are advisory — the authoritative checks run again inside the tx.
    if (data.lesson) {
      const startTime = new Date(data.lesson.startTime)
      const endTime = new Date(startTime.getTime() + data.lesson.duration * 60 * 1000)
      const { availabilityService } = await import('@/lib/services/availability')
      if (await availabilityService.checkDoubleBooking(data.providerId, startTime, endTime)) {
        return NextResponse.json({ error: 'Time slot not available - conflict with existing booking' }, { status: 409 })
      }
    }

    // ── Resolve PDA config outside the transaction (read-only) ──────────────────
    let configRecord: any = null
    let testDateTime: Date | null = null
    let testEnd: Date | null = null
    let pdaPrice = 0
    let pdaTotalDiscount = 0

    if (data.pdaTest) {
      configRecord = await prisma.pDATestConfig.findUnique({
        where: { id: data.pdaTest.configId },
        include: {
          testCentres: {
            where: { testCentreId: data.pdaTest.testCentreId },
          },
          testCentre: false,
        } as any,
      })

      if (!configRecord) {
        return NextResponse.json({ error: 'PDA config not found' }, { status: 404 })
      }
      if (configRecord.providerId !== data.providerId) {
        return NextResponse.json({ error: 'PDA config does not belong to this instructor' }, { status: 403 })
      }
      if (configRecord.testCentres.length === 0) {
        return NextResponse.json({ error: 'Test centre not available for this config' }, { status: 404 })
      }

      testDateTime = localDateTimeToUTC(data.pdaTest.testDate, data.pdaTest.testTime, resolveTimezone(instructor.timezone))
      if (testDateTime < new Date()) {
        return NextResponse.json({ error: 'Test date must be in the future' }, { status: 400 })
      }
      testEnd = new Date(testDateTime.getTime() + configRecord.durationMinutes * 60 * 1000)

      pdaPrice = Number(configRecord.price)
      if (configRecord.discountPercent) {
        const discounted = pdaPrice * (1 - Number(configRecord.discountPercent) / 100)
        pdaTotalDiscount = pdaPrice - discounted
        pdaPrice = discounted
      }
    }

    // ── Atomic transaction: both creates or neither ──────────────────────────────
    // BV-04 fix: lesson and PDA bookings are created inside a single $transaction.
    // If PDA creation fails (e.g. slot conflict or constraint violation) the lesson
    // is rolled back — no partial state.
    await prisma.$transaction(async (tx) => {
      // Lesson create
      if (data.lesson) {
        const startTime = new Date(data.lesson.startTime)
        const endTime = new Date(startTime.getTime() + data.lesson.duration * 60 * 1000)

        // Authoritative slot conflict check inside the transaction
        const slotConflict = await tx.booking.findFirst({
          where: {
            providerId: data.providerId,
            status: { in: ['PENDING', 'PENDING_PAYMENT', 'CONFIRMED'] },
            OR: [
              { startTime: { lte: startTime }, endTime: { gt: startTime } },
              { startTime: { lt: endTime }, endTime: { gte: endTime } },
              { startTime: { gte: startTime }, endTime: { lte: endTime } },
            ],
          },
          select: { id: true },
        })
        if (slotConflict) throw Object.assign(new Error('LESSON_SLOT_TAKEN'), { code: 'LESSON_SLOT_TAKEN' })

        const lessonPrice = parseFloat(((instructor.hourlyRate || 0) * (data.lesson.duration / 60)).toFixed(2))
        const { getEffectiveCommissionRate } = await import('@/lib/services/platform-pricing')
        const commissionRatePct = await getEffectiveCommissionRate((instructor as any).subscriptionTier ?? 'BASIC', (instructor as any).businessModel)
        const commissionRate = commissionRatePct / 100
        const providerPayout = parseFloat((lessonPrice * (1 - commissionRate)).toFixed(2))

        const lessonBooking = await tx.booking.create({
          data: {
            providerId: data.providerId,
            customerId: client.id,
            customerName: client.name || 'Unknown',
            customerPhone: client.phone || '',
            customerEmail: user.email,
            startTime,
            endTime,
            duration: data.lesson.duration,
            price: lessonPrice,
            providerPayout,
            commissionRate,
            lockedHourlyRate: instructor.hourlyRate,
            pickupAddress: data.lesson.pickupAddress,
            pickupLatitude: data.lesson.pickupLatitude,
            pickupLongitude: data.lesson.pickupLongitude,
            notes: pickupUnvalidated
              ? [data.lesson.notes, '[Pickup address could not be verified — instructor to confirm]'].filter(Boolean).join(' ')
              : data.lesson.notes,
            status: 'PENDING',
            bookingType: 'LESSON',
            source: 'platform',
          },
        })

        bookings.lesson = {
          id: lessonBooking.id,
          startTime: lessonBooking.startTime,
          duration: lessonBooking.duration,
          price: lessonBooking.price,
          status: lessonBooking.status,
        }
        subtotal += lessonPrice
      }

      // PDA test create
      if (data.pdaTest && configRecord && testDateTime && testEnd) {
        // Authoritative PDA slot conflict check inside the transaction
        const pdaConflict = await tx.pDATestBooking.findFirst({
          where: {
            providerId: data.providerId,
            testCentreId: data.pdaTest.testCentreId,
            testDate: {
              gte: localDateTimeToUTC(data.pdaTest.testDate, '00:00', resolveTimezone(instructor.timezone)),
              lt:  localDateTimeToUTC(
                (() => {
                  const next = new Date(`${data.pdaTest.testDate}T12:00:00Z`)
                  next.setUTCDate(next.getUTCDate() + 1)
                  return next.toISOString().slice(0, 10)
                })(),
                '00:00',
                resolveTimezone(instructor.timezone),
              ),
            },
            status: { in: ['PENDING', 'PENDING_PAYMENT', 'CONFIRMED'] },
          },
          include: { config: { select: { durationMinutes: true } } },
        })
        if (pdaConflict?.testTime) {
          const conflictStart = localDateTimeToUTC(
            data.pdaTest.testDate,
            pdaConflict.testTime.padStart(5, '0'),
            resolveTimezone(instructor.timezone),
          )
          const conflictEnd = new Date(conflictStart.getTime() + (pdaConflict.config?.durationMinutes || 180) * 60 * 1000)
          if (testDateTime < conflictEnd && testEnd > conflictStart) {
            throw Object.assign(new Error('PDA_SLOT_TAKEN'), { code: 'PDA_SLOT_TAKEN' })
          }
        }

        const pdaBooking = await tx.pDATestBooking.create({
          data: {
            providerId: data.providerId,
            customerId: client.id,
            configId: data.pdaTest.configId,
            testCentreId: data.pdaTest.testCentreId,
            testDate: testDateTime,
            testTime: data.pdaTest.testTime,
            price: pdaPrice,
            discountPercent: configRecord.discountPercent,
            status: 'PENDING_PAYMENT',
          },
          include: { testCentre: true },
        })

        bookings.pdaTest = {
          id: pdaBooking.id,
          configName: configRecord.name,
          testCentre: pdaBooking.testCentre.name,
          testDate: pdaBooking.testDate,
          testTime: pdaBooking.testTime,
          price: pdaBooking.price,
          discountPercent: pdaBooking.discountPercent,
          includes: configRecord.includes,
          status: pdaBooking.status,
        }
        subtotal += pdaPrice
        totalDiscount += pdaTotalDiscount
      }
    })

    const total = subtotal - totalDiscount

    return NextResponse.json(
      {
        success: true,
        bookings,
        totals: {
          subtotal,
          discount: totalDiscount,
          total
        }
      },
      { status: 201 }
    )
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Validation error', details: error.errors },
        { status: 400 }
      )
    }
    console.error('Create combined booking error:', error)
    return NextResponse.json(
      { error: 'Failed to create booking' },
      { status: 500 }
    )
  }
}
