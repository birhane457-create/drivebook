import { NextRequest, NextResponse } from 'next/server'
import { withVoiceServiceAuth } from '@/lib/middleware/voiceServiceAuth'
import { resolvePhoneReceptionistProviderContext } from '@/lib/voice/receptionist-provider-context'
import { prisma } from '@/lib/prisma'
import { getPublicBookingVerificationToken } from '@/lib/otp/challenges'

const PHONE_ACTIONS = new Set(['book', 'reschedule', 'cancel', 'message'])
type PhoneToolBooking = {
  id: string
  providerId: string
  paymentToken: string | null
  customer: { userId: string | null } | null
}

async function handler(req: NextRequest) {
  const params = req.nextUrl.searchParams
  const keys = Array.from(params.keys())
  const calledNumbers = params.getAll('calledNumber')

  // Reject legacy caller-supplied phone/provider identifiers and extra fields.
  if (keys.length !== 1 || keys[0] !== 'calledNumber' || calledNumbers.length !== 1) {
    return NextResponse.json({ error: 'A trusted called number is required.' }, { status: 400 })
  }

  const calledNumber = calledNumbers[0]
  if (!calledNumber) {
    return NextResponse.json({ error: 'A trusted called number is required.' }, { status: 400 })
  }

  try {
    const context = await resolvePhoneReceptionistProviderContext(calledNumber)
    if (!context) {
      return NextResponse.json({ error: 'No eligible receptionist is assigned to this number.' }, { status: 404 })
    }

    // This display-only response never exposes provider/user/business IDs.
    // Operational tool calls use the authenticated POST preflight below.
    return NextResponse.json({
      providerName: context.providerName,
      businessName: context.businessName,
      businessContext: context.businessContext,
      allowedActions: context.allowedActions,
    })
  } catch (error) {
    console.error('[voice instructor lookup] Unable to verify inbound line:', error)
    return NextResponse.json({ error: 'Unable to verify the receptionist line.' }, { status: 503 })
  }
}

export const GET = withVoiceServiceAuth(handler)

/**
 * Internal per-tool authorization preflight for Railway. It returns the
 * provider ID only to the authenticated voice service, never to Vapi/model
 * output. Every call resolves the inbound line and current entitlements again.
 */
async function authorizePhoneTool(req: NextRequest) {
  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'Invalid authorization request.' }, { status: 400 })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Invalid authorization request.' }, { status: 400 })
  }

  const allowedKeys = new Set([
    'calledNumber', 'action', 'bookingId', 'verificationToken', 'paymentToken',
    'requireVerification', 'requireCustomerProof', 'requirePaymentToken', 'includePaymentToken',
  ])
  if (Object.keys(body).some(key => !allowedKeys.has(key))) {
    return NextResponse.json({ error: 'Untrusted authorization fields are not accepted.' }, { status: 400 })
  }

  const calledNumber = body.calledNumber
  const action = body.action
  const bookingId = body.bookingId
  const verificationToken = body.verificationToken
  const paymentToken = body.paymentToken
  const includePaymentToken = body.includePaymentToken === true
  if (
    typeof calledNumber !== 'string' ||
    typeof action !== 'string' ||
    !PHONE_ACTIONS.has(action) ||
    (bookingId !== undefined && typeof bookingId !== 'string') ||
    (verificationToken !== undefined && typeof verificationToken !== 'string') ||
    (paymentToken !== undefined && typeof paymentToken !== 'string')
  ) {
    return NextResponse.json({ error: 'Invalid authorization request.' }, { status: 400 })
  }

  try {
    const context = await resolvePhoneReceptionistProviderContext(calledNumber)
    if (!context) {
      return NextResponse.json({ error: 'No eligible receptionist is assigned to this number.' }, { status: 404 })
    }
    if (!context.allowedActions.includes(action as any)) {
      return NextResponse.json({ error: 'This receptionist action is not enabled.' }, { status: 403 })
    }

    let booking: PhoneToolBooking | null = null
    if (bookingId) {
      booking = await prisma.booking.findUnique({
        where: { id: bookingId },
        select: {
          id: true,
          providerId: true,
          paymentToken: true,
          customer: { select: { userId: true } },
        },
      }) as PhoneToolBooking | null
      // Use the same response for missing and cross-provider IDs.
      if (!booking || booking.providerId !== context.providerId) {
        return NextResponse.json({ error: 'Booking not found for this receptionist.' }, { status: 404 })
      }
    }

    const requireVerification = body.requireVerification === true
    const requireCustomerProof = body.requireCustomerProof === true
    const requirePaymentToken = body.requirePaymentToken === true
    let verifiedUserId: string | null = null
    if (verificationToken !== undefined) {
      if (verificationToken.length > 80) {
        return NextResponse.json({ error: 'Verification token is invalid.' }, { status: 403 })
      }
      let verification
      try {
        verification = await getPublicBookingVerificationToken(verificationToken)
      } catch {
        return NextResponse.json({ error: 'OTP security controls are unavailable.' }, { status: 503 })
      }
      if (!verification || verification.purpose !== action || verification.expiresAt <= Date.now()) {
        return NextResponse.json({ error: 'A valid purpose-specific verification is required.' }, { status: 403 })
      }
      verifiedUserId = verification.userId
      if (booking && (!booking.customer?.userId || booking.customer.userId !== verifiedUserId)) {
        return NextResponse.json({ error: 'Verification does not match the booking owner.' }, { status: 403 })
      }
    }

    let paymentTokenValid = false
    if (paymentToken !== undefined && booking) {
      paymentTokenValid = Boolean(booking.paymentToken && booking.paymentToken === paymentToken)
      if (!paymentTokenValid) {
        return NextResponse.json({ error: 'Payment token is invalid.' }, { status: 403 })
      }
    }

    if (requireVerification && !verifiedUserId) {
      return NextResponse.json({ error: 'A valid purpose-specific verification is required.' }, { status: 401 })
    }
    if (requireCustomerProof && !verifiedUserId && !paymentTokenValid) {
      return NextResponse.json({ error: 'Customer verification or a valid payment token is required.' }, { status: 401 })
    }
    if (requirePaymentToken && !paymentTokenValid) {
      return NextResponse.json({ error: 'A valid payment token is required.' }, { status: 401 })
    }

    return NextResponse.json({
      providerId: context.providerId,
      providerName: context.providerName,
      businessId: context.businessId,
      businessName: context.businessName,
      allowedActions: context.allowedActions,
      ...(includePaymentToken && verifiedUserId && booking?.customer?.userId === verifiedUserId
        ? { paymentToken: booking.paymentToken }
        : {}),
    })
  } catch (error) {
    console.error('[voice instructor lookup] Unable to authorize phone tool:', error)
    return NextResponse.json({ error: 'Unable to verify the receptionist line.' }, { status: 503 })
  }
}

export const POST = withVoiceServiceAuth(authorizePhoneTool)
