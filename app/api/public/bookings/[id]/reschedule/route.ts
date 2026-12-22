/**
 * POST /api/public/bookings/{id}/reschedule
 *
 * Public reschedule endpoint for AI voice agent and client self-service.
 * No instructor auth session required.
 *
 * Security: rescheduling always requires a short-lived, single-use OTP token
 * whose purpose, contact, owner and expiry match the booking.
 *
 * Slot conflict checking:
 *   - Uses availabilityService.checkDoubleBooking (same as authenticated route)
 *   - Excludes the current booking from the conflict check
 *
 * Returns:
 *   { success, booking, oldStartTime, newStartTime }
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import {
  notifyBookingRescheduled,
  notifyClientBookingRescheduled,
} from '@/lib/services/notifications'
import { getNotifChannels } from '@/lib/config/platform-settings'
import { localDateTimeToUTC, resolveTimezone, timezoneFromState, DEFAULT_TIMEZONE } from '@/lib/utils/timezone'
import { validateBookingSubmission } from '@/lib/booking/validateBookingSubmission'
import { bindCustomerBookingLifecycleProof, consumeCustomerBookingLifecycleProof } from '@/lib/booking/verification'
import { authorizeFinalReceptionistProvider } from '@/lib/voice/final-receptionist-authorization'

export const dynamic = 'force-dynamic'

const rescheduleSchema = z.object({
  /** New date in YYYY-MM-DD format */
  newDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'newDate must be YYYY-MM-DD'),
  /** New time in HH:MM (24-hour) format */
  newTime: z.string().regex(/^\d{2}:\d{2}$/, 'newTime must be HH:MM'),
  /** Duration in minutes — defaults to existing booking duration */
  duration: z.number().int().positive().optional(),
  /** Human-readable reason for rescheduling */
  reason: z.string().max(500).optional(),
  /** Short-lived, one-use reschedule-purpose token from OTP confirmation. */
  verificationToken: z.string().max(80).optional(),
  /** Booking owner contact used to bind the token to the customer record. */
  phone: z.string().max(40).optional(),
  email: z.string().email().max(254).optional(),
})

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const body = await req.json()
    const data = rescheduleSchema.parse(body)

    // ── 1. Load booking ──────────────────────────────────────────────────────
    const booking = await prisma.booking.findUnique({
      where: { id: params.id },
      include: {
        customer: {
          include: {
            user: { select: { id: true, email: true } },
          },
        },
        provider: { include: { user: true } },
      },
    }) as any

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    // Only allow rescheduling of active bookings
    if (booking.status === 'COMPLETED' || booking.status === 'CANCELLED') {
      return NextResponse.json(
        { error: 'Cannot reschedule a completed or cancelled booking' },
        { status: 400 }
      )
    }

    if (!['CONFIRMED', 'PENDING_PAYMENT', 'PENDING'].includes(booking.status)) {
      return NextResponse.json(
        { error: `Booking status '${booking.status}' does not allow rescheduling` },
        { status: 400 }
      )
    }

    // Recheck receptionist context before consuming customer proof. Customer
    // self-service remains independent of receptionist subscriptions.
    const providerAuthorization = await authorizeFinalReceptionistProvider(req, booking, 'reschedule')
    if (!providerAuthorization.ok) {
      return NextResponse.json({ error: providerAuthorization.error }, { status: providerAuthorization.status })
    }

    // Verify ownership and bind the proof without consuming it. Consumption is
    // deferred until final provider authorization inside the service transaction.
    const authorization = await bindCustomerBookingLifecycleProof({
      booking,
      action: 'reschedule',
      verificationToken: data.verificationToken,
      email: data.email,
      phone: data.phone,
    })
    if (!authorization.ok) {
      return NextResponse.json({ error: authorization.error }, { status: authorization.status })
    }
    // ── 3. Build new start/end times ─────────────────────────────────────────
    // BV-09 fix: derive the new time using the instructor's configured timezone,
    // not the server's local timezone. The old `new Date(year, month-1, day, ...)` 
    // construction used the server's TZ, which is incorrect for Perth instructors.
    const instructorTz = booking.provider?.timezone
      ? resolveTimezone(booking.provider.timezone)
      : timezoneFromState(booking.provider?.state) || DEFAULT_TIMEZONE

    const newStart = localDateTimeToUTC(data.newDate, data.newTime, instructorTz)

    // Duration: use provided value, or fall back to existing booking duration
    let durationMinutes = data.duration
    if (!durationMinutes) {
      if (booking.startTime && booking.endTime) {
        durationMinutes = Math.round(
          (new Date(booking.endTime).getTime() - new Date(booking.startTime).getTime()) /
            60000
        )
      } else {
        durationMinutes = 60 // safe default
      }
    }

    const newEnd = new Date(newStart.getTime() + durationMinutes * 60 * 1000)
    const now = new Date()

    if (newStart <= now) {
      return NextResponse.json(
        { error: 'Cannot reschedule to a past time' },
        { status: 400 }
      )
    }

    // ── 4–6. Validate new slot + delegate to shared service (PAY-H-02 FIX) ───
    // BV-09 fix: validate scheduling rules (working hours, durations, min-advance,
    // availability exceptions, buffer gap) before the financial layer.
    const rescheduleValidation = await validateBookingSubmission({
      providerId: booking.providerId,
      profile: 'STUDENT_ONLINE',
      slots: [{ startUtc: newStart, durationMinutes }],
    })
    if (!rescheduleValidation.ok) {
      const f = rescheduleValidation.failure as any
      const httpStatus = f.code === 'BUFFER_CONFLICT' ? 409 : 400
      return NextResponse.json(
        { error: f.message, code: f.code, ...(f.code === 'SHORT_NOTICE' ? { minAdvanceHours: f.minAdvanceHours } : {}) },
        { httpStatus } as any,
      )
    }

    // The shared rescheduleBooking() performs the slot-conflict check INSIDE a
    // SERIALIZABLE transaction (eliminating the previous TOCTOU gap where the
    // conflict check and booking write were separated). All financial invariants
    // are enforced there: Stripe-paid price-change block, wallet adjustment,
    // package duration guard, Transaction update, CAS on rescheduleCount.
    const { rescheduleBooking } = await import('@/lib/services/booking-service')
    const result = await rescheduleBooking(
      params.id,
      { newStartTime: newStart, newEndTime: newEnd, reason: data.reason },
      'voice_agent',
      'CLIENT',
      async (tx: any, currentBooking: any) => {
        if (!currentBooking?.customer?.userId || currentBooking.customer.userId !== authorization.userId) {
          throw Object.assign(new Error('Booking ownership changed before rescheduling.'), {
            code: 'LIFECYCLE_PROOF_DENIED', status: 403,
          })
        }
        const finalProviderAuthorization = await authorizeFinalReceptionistProvider(req, currentBooking, 'reschedule', tx)
        if (!finalProviderAuthorization.ok) {
          throw Object.assign(new Error(finalProviderAuthorization.error), {
            code: 'RECEPTIONIST_AUTH_DENIED',
            status: finalProviderAuthorization.status,
          })
        }
        const consumedProof = await consumeCustomerBookingLifecycleProof({
          booking: currentBooking,
          action: 'reschedule',
          userId: authorization.userId,
          proof: authorization.proof,
        }, tx)
        if (!consumedProof.ok) {
          throw Object.assign(new Error(consumedProof.error), {
            code: 'LIFECYCLE_PROOF_DENIED', status: consumedProof.status,
          })
        }
      },
    )

    if ('requiresConfirmation' in result) {
      return NextResponse.json(result, { status: 200 })
    }

    const updated    = result
    const oldStartTime = booking.startTime

    // ── 7. Notifications ─────────────────────────────────────────────────────
    try {
      const channels = getNotifChannels('BOOKING_RESCHEDULED')
      if (channels.inApp) {
        if (updated.provider?.userId) {
          await notifyBookingRescheduled(
            updated.provider.userId,
            updated.customer?.name ?? 'Client',
            params.id,
            newStart
          )
        }
        if (updated.customer?.userId) {
          await notifyClientBookingRescheduled(
            updated.customer.userId,
            updated.provider?.name ?? 'provider',
            params.id,
            newStart
          )
        }
      }
    } catch (e) {
      console.error('Reschedule notification failed:', e)
    }

    // ── 8. Response ──────────────────────────────────────────────────────────
    return NextResponse.json({
      success: true,
      booking: updated,
      oldStartTime: oldStartTime?.toISOString() ?? null,
      newStartTime: newStart.toISOString(),
    })
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 })
    }
    const code = (error as any)?.code
    if (code === 'LIFECYCLE_PROOF_DENIED') return NextResponse.json({ error: (error as Error).message }, { status: (error as any).status ?? 403 })
    if (code === 'RECEPTIONIST_AUTH_DENIED') return NextResponse.json({ error: (error as Error).message }, { status: (error as any).status ?? 403 })
    if (code === 'ALREADY_CANCELLED' || code === 'ALREADY_COMPLETED') return NextResponse.json({ error: (error as Error).message, code }, { status: 400 })
    if (code === 'BOOKING_NOT_FOUND') return NextResponse.json({ error: (error as Error).message, code }, { status: 404 })
    if (code === 'SLOT_CONFLICT')            return NextResponse.json({ error: 'The requested time slot is not available', code }, { status: 409 })
    if (code === 'STRIPE_PAID_PRICE_CHANGE') return NextResponse.json({ error: (error as Error).message, code }, { status: 409 })
    if (code === 'PACKAGE_DURATION_LOCKED')  return NextResponse.json({ error: (error as Error).message, code }, { status: 400 })
    if (code === 'CONCURRENT_RESCHEDULE')    return NextResponse.json({ error: (error as Error).message, code }, { status: 409 })
    if (code === 'INSUFFICIENT_BALANCE')     return NextResponse.json({ error: (error as Error).message, code }, { status: 400 })
    if (code === 'INVALID_DURATION')         return NextResponse.json({ error: (error as Error).message, code }, { status: 400 })
    console.error('Public reschedule error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
