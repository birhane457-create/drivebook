import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { validateCustomerBookingReadProof } from '@/lib/booking/verification'
import { authorizeFinalReceptionistProvider } from '@/lib/voice/final-receptionist-authorization'
import { calculateCancellationRefund } from '@/lib/services/booking-service'

export const dynamic = 'force-dynamic'

/**
 * GET /api/public/bookings/[id]/cancellation-policy
 *
 * Returns refund eligibility after customer ownership proof. Receptionist
 * entitlement is not required for a customer managing their own booking.
 * The AI MUST call this before presenting a cancellation to the caller — never
 * calculate or infer refund amounts client-side.
 *
 * Used by: AI voice agent, client self-service portal
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const verificationToken = req.headers.get('x-verification-token')
    if (!verificationToken) {
      return NextResponse.json({ error: 'A customer verification is required.' }, { status: 401 })
    }

    const booking = await prisma.booking.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        status: true,
        price: true,
        startTime: true,
        isPaid: true,
        isNonRefundable: true,
        originalStartTime: true,
        isPackageBooking: true,
        packageHours: true,
        packageTotalPaid: true,
        lockedHourlyRate: true,
        lockedDiscountPct: true,
        lockedDiscountMinHours: true,
        paymentIntentId: true,
        source: true,
        providerId: true,
        provider: { select: { paymentMode: true, hourlyRate: true, name: true, id: true } },
        customer: {
          select: {
            userId: true,
            phone: true,
            user: { select: { id: true, email: true } },
          },
        },
      },
    }) as any

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    const providerAuthorization = await authorizeFinalReceptionistProvider(req, booking, 'cancel')
    if (!providerAuthorization.ok) {
      return NextResponse.json({ error: providerAuthorization.error }, { status: providerAuthorization.status })
    }

    const authorization = await validateCustomerBookingReadProof({
      booking,
      verificationToken,
    })
    if (!authorization.ok) {
      const status = authorization.status === 503 ? 503 : 404
      return NextResponse.json({ error: status === 503 ? authorization.error : 'Booking not found' }, { status })
    }

    const { assertPlatformPaymentMode } = await import('@/lib/utils/account')
    assertPlatformPaymentMode(booking.provider ?? {})

    // Terminal states — cancellation not applicable
    const terminalStates = ['CANCELLED', 'COMPLETED', 'EXPIRED', 'NO_SHOW']
    if (terminalStates.includes(booking.status)) {
      return NextResponse.json({
        bookingId: params.id,
        eligible: false,
        canCancel: false,
        refundPercentage: 0,
        refundAmount: 0,
        walletCredit: 0,
        reason: `Booking is already ${booking.status.toLowerCase()} — no action possible`,
        status: booking.status,
      })
    }

    // PENDING_PAYMENT — no payment captured yet, free cancel
    if (booking.status === 'PENDING_PAYMENT' || !booking.isPaid) {
      return NextResponse.json({
        bookingId: params.id,
        eligible: true,
        canCancel: true,
        isPendingPayment: true,
        refundPercentage: 0,
        refundAmount: 0,
        walletCredit: 0,
        reason: 'No payment captured — booking can be released immediately',
        status: booking.status,
      })
    }

    // Paid booking — share the authoritative calculation with both cancellation
    // mutation paths, including original-time anchoring and package/charge caps.
    const cancellation = await calculateCancellationRefund(booking)
    const { refundPercentage, refundAmount, hoursNotice: hoursUntilLesson,
      isPast: isPastBooking, isNonRefundable, lateWindowHours: lateWindow } = cancellation
    const fullRefundWindow = lateWindow * 2
    const reason = isPastBooking
      ? 'Lesson has already passed — no refund applies'
      : isNonRefundable
        ? `Booking is marked non-refundable (instructor rescheduled within ${lateWindow}h window)`
        : refundPercentage === 100
          ? `More than ${fullRefundWindow} hours notice — full refund applies`
          : refundPercentage === 50
            ? `Between ${lateWindow} and ${fullRefundWindow} hours notice — 50% refund applies`
            : hoursUntilLesson < lateWindow
              ? `Less than ${lateWindow} hours notice — no refund applies`
              : 'No refundable balance remains for this booking'

    return NextResponse.json({
      bookingId: params.id,
      eligible: true,
      canCancel: true,
      isPendingPayment: false,
      refundPercentage,
      refundAmount,
      walletCredit: refundAmount,
      hoursUntilLesson: parseFloat(hoursUntilLesson.toFixed(1)),
      reason,
      status: booking.status,
      lessonPrice: booking.price,
    })
  } catch (error) {
    console.error('Cancellation policy error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
