/**
 * GET /api/public/bookings/{id}
 *
 * Public booking status endpoint for AI voice agent and client self-service.
 * No instructor auth session required.
 *
 * Security: an OTP ownership proof is required in the X-Verification-Token
 * header. Its read grant is bound to the verified customer and this booking;
 * phone-number matching alone is not authorization.
 *
 * AI usage:
 *   - After booking: confirm status is PENDING_PAYMENT or CONFIRMED
 *   - When caller asks "When is my lesson?": return startTime + instructor name
 *   - Before reschedule/cancel: confirm booking exists and is eligible
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { validateCustomerBookingReadProof } from '@/lib/booking/verification'
import { authorizeFinalReceptionistProvider } from '@/lib/voice/final-receptionist-authorization'

export const dynamic = 'force-dynamic'

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const headerToken = req.headers.get('x-verification-token')
    if (!headerToken) {
      return NextResponse.json({ error: 'A purpose-specific customer verification is required.' }, { status: 401 })
    }

    // ── 1. Load booking ──────────────────────────────────────────────────────
    const booking = await prisma.booking.findUnique({
      where: { id: params.id },
      include: {
        provider: {
          select: {
            id: true,
            name: true,
            phone: true,
            profileImage: true,
            hourlyRate: true,
            user: { select: { email: true } },
          },
        },
        customer: {
          include: { user: { select: { id: true, email: true } } },
        },
      },
    }) as any

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    const tokenPurpose = headerToken.split('.', 1)[0]
    const receptionistAction = tokenPurpose === 'cancel' || tokenPurpose === 'reschedule'
      ? tokenPurpose
      : 'message'
    const providerAuthorization = await authorizeFinalReceptionistProvider(req, booking, receptionistAction)
    if (!providerAuthorization.ok) {
      return NextResponse.json({ error: providerAuthorization.error }, { status: providerAuthorization.status })
    }

    const authorization = await validateCustomerBookingReadProof({
      booking,
      verificationToken: headerToken,
    })
    if (!authorization.ok) {
      const status = authorization.status === 503 ? 503 : 404
      return NextResponse.json({ error: status === 503 ? authorization.error : 'Booking not found' }, { status })
    }

    // Reads do not consume a proof; lifecycle writes atomically consume it.
    return NextResponse.json(buildFullResponse(booking))
  } catch (error) {
    console.error('Get public booking error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * Derive explicit canCancel / canReschedule flags from booking state.
 *
 * The AI MUST use these fields directly — never infer from status alone.
 * "status === CONFIRMED" does NOT mean canCancel === true (e.g. past bookings,
 * already-cancelled, no-show).
 */
function deriveActionability(booking: any): { canCancel: boolean; canReschedule: boolean } {
  const actionableStatuses = ['PENDING_PAYMENT', 'PENDING', 'CONFIRMED']
  if (!actionableStatuses.includes(booking.status)) {
    return { canCancel: false, canReschedule: false }
  }
  const isPast = booking.startTime && new Date(booking.startTime) < new Date()
  return {
    canCancel: !isPast,
    // Cannot reschedule a PENDING_PAYMENT booking — payment has not been confirmed yet
    canReschedule: !isPast && booking.status !== 'PENDING_PAYMENT',
  }
}
// Full response — returned when caller has a valid verification token
function buildFullResponse(booking: any) {
  const { canCancel, canReschedule } = deriveActionability(booking)
  return {
    bookingId: booking.id,
    status: booking.status,
    canCancel,
    canReschedule,
    startTime: booking.startTime,
    endTime: booking.endTime,
    duration: booking.startTime && booking.endTime
      ? Math.round((new Date(booking.endTime).getTime() - new Date(booking.startTime).getTime()) / 60000)
      : null,
    pickupLocation: booking.pickupAddress,
    price: booking.packageTotalPaid ?? booking.price,
    isShortNotice: !!(booking as any).isShortNotice,
    expiresAt: booking.status === 'PENDING_PAYMENT' ? (booking as any).expiresAt ?? null : null,
    isPackageBooking: booking.isPackageBooking,
    package: booking.isPackageBooking
      ? { hours: booking.packageHours, hoursRemaining: booking.packageHoursRemaining }
      : null,
    provider: {
      id: booking.provider?.id,
      name: booking.provider?.name,
      email: booking.provider?.user?.email,
      phone: booking.provider?.phone,
      hourlyRate: booking.provider?.hourlyRate,
    },
    customer: {
      name: booking.customerName ?? booking.customer?.name,
      email: booking.customer?.user?.email ?? booking.customer?.email,
      phone: booking.customerPhone ?? booking.customer?.phone,
    },
    createdAt: booking.createdAt,
    updatedAt: booking.updatedAt,
  }
}
