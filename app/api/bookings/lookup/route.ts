import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getPublicBookingVerificationToken } from '@/lib/otp/challenges'
import { withVoiceServiceAuth } from '@/lib/middleware/voiceServiceAuth'
import { resolvePhoneReceptionistProviderContext } from '@/lib/voice/receptionist-provider-context'

export const dynamic = 'force-dynamic';

async function handler(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const phoneValues = searchParams.getAll('phone')
    const providerIds = searchParams.getAll('providerId')
    const providerId = providerIds.length === 1 ? providerIds[0] : null
    const purposeValues = searchParams.getAll('purpose')
    const phone = phoneValues.length === 1 ? phoneValues[0] : null

    if (!phone || !phone.trim()) {
      return NextResponse.json({ error: 'Phone number is required' }, { status: 400 })
    }
    if (purposeValues.length !== 1) {
      return NextResponse.json({ error: 'A single verification purpose is required.' }, { status: 400 })
    }
    if (!providerId || providerId !== providerId.trim()) {
      return NextResponse.json({ error: 'A single provider scope is required.' }, { status: 400 })
    }

    // Normalize phone number (remove spaces, dashes, etc.)
    const normalizedPhone = phone.replace(/[\s\-\(\)]/g, '')
    const purpose = purposeValues[0]
    const verificationToken = req.headers.get('x-verification-token')

    if (!verificationToken || (purpose !== 'cancel' && purpose !== 'reschedule')) {
      return NextResponse.json({ error: 'Purpose-specific customer verification is required.' }, { status: 401 })
    }

    const calledNumber = req.headers.get('x-receptionist-called-number')
    if (!calledNumber) {
      return NextResponse.json({ error: 'Trusted receptionist line context is required.' }, { status: 401 })
    }

    let verification
    try {
      verification = await getPublicBookingVerificationToken(verificationToken)
    } catch {
      return NextResponse.json({ error: 'OTP security controls are unavailable.' }, { status: 503 })
    }
    if (!verification || verification.purpose !== purpose || verification.expiresAt <= Date.now()) {
      return NextResponse.json({ error: 'Verification token is invalid or has expired.' }, { status: 403 })
    }

    // Resolve the assigned line again at the final lookup boundary. The
    // providerId query is only a consistency check; current line assignment,
    // subscription, receptionist entitlement, and action permission come from
    // the trusted called number and server-side database state.
    let providerContext: Awaited<ReturnType<typeof resolvePhoneReceptionistProviderContext>>
    try {
      providerContext = await resolvePhoneReceptionistProviderContext(calledNumber)
    } catch {
      return NextResponse.json({ error: 'Unable to verify the receptionist line.' }, { status: 503 })
    }
    if (
      !providerContext ||
      providerContext.providerId !== providerId ||
      !providerContext.allowedActions.includes(purpose)
    ) {
      return NextResponse.json({ error: 'This receptionist line is not authorized for the requested lookup.' }, { status: 403 })
    }

    const customer = await prisma.customer.findFirst({
      where: { userId: verification.userId, phone: normalizedPhone },
      select: { id: true, userId: true },
    })
    if (!customer) {
      return NextResponse.json({ error: 'Verification does not match the supplied customer phone.' }, { status: 403 })
    }

    const now = new Date()
    const scopedBookings = await prisma.booking.findMany({
      where: {
        providerId: providerContext.providerId,
        customerId: customer.id,
        customerPhone: normalizedPhone,
        status: { in: ['PENDING_PAYMENT', 'CONFIRMED', 'RESCHEDULED'] },
        startTime: { gte: now },
      },
      include: {
        provider: { select: { id: true, name: true } },
      },
      orderBy: { startTime: 'asc' },
    }) as any[]

    // Keep the response provider and customer scoped even if a future query
    // adapter or test double returns rows outside the requested scope.
    const authorizedBookings = scopedBookings.filter((booking: any) =>
      booking.providerId === providerContext.providerId &&
      booking.customerId === customer.id &&
      booking.provider?.id === providerContext.providerId
    )

    return NextResponse.json({
      bookings: authorizedBookings.map((booking: any) => ({
        id: booking.id,
        status: booking.status,
        startTime: booking.startTime?.toISOString(),
        duration: booking.duration,
        pickupLocation: booking.pickupAddress,
        provider: { id: booking.provider.id, name: booking.provider.name },
      })),
    })
  } catch (error) {
    console.error('Lookup bookings error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const authenticatedHandler = withVoiceServiceAuth(handler)

export async function GET(req: NextRequest) {
  const providerIds = req.nextUrl.searchParams.getAll('providerId')
  if (providerIds.length === 0 || (providerIds.length === 1 && !providerIds[0].trim())) {
    return NextResponse.json({
      code: 'PROVIDER_SCOPE_REQUIRED',
      error: 'Phone-only booking lookup is no longer available. Complete customer verification and use the provider-scoped receptionist lookup.',
    }, { status: 410 })
  }
  if (providerIds.length !== 1 || providerIds[0] !== providerIds[0].trim()) {
    return NextResponse.json({
      code: 'INVALID_PROVIDER_SCOPE',
      error: 'Exactly one valid provider scope is required.',
    }, { status: 400 })
  }
  return authenticatedHandler(req)
}
