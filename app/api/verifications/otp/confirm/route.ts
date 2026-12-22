/**
 * Confirms an OTP code and returns a short-lived, purpose-bound token.
 * Distributed attempt limits are stored in Upstash with expiring windows.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import crypto from 'crypto'
import {
  checkOtpChallengeAttemptLimit,
  checkOtpConfirmationIpRateLimit,
  getTrustedClientIp,
} from '@/lib/otp/rate-limit'
import {
  consumeOtpChallenge,
  getOtpChallenge,
  issueOtpVerificationToken,
} from '@/lib/otp/challenges'
import { authorizeFinalReceptionistAction } from '@/lib/voice/final-receptionist-authorization'

export const dynamic = 'force-dynamic'

const schema = z.object({
  verificationId: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email().transform(value => value.toLowerCase()).optional(),
  purpose: z.enum(['cancel', 'reschedule', 'login']).optional(),
}).refine(data => Boolean(data.phone) !== Boolean(data.email), {
  message: 'provide exactly one of phone or email',
})

function unavailable() {
  return NextResponse.json({ error: 'OTP security controls are unavailable.' }, { status: 503 })
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const data = schema.parse(body)
    const receptionistAction = data.purpose === 'login' ? 'message' : (data.purpose ?? 'cancel')
    const providerAuthorization = await authorizeFinalReceptionistAction(req, receptionistAction)
    if (!providerAuthorization.ok) {
      return NextResponse.json({ error: providerAuthorization.error }, { status: providerAuthorization.status })
    }

    const clientIp = getTrustedClientIp(req)
    const otpSecret = process.env.OTP_HASH_SECRET
    if (!clientIp || !otpSecret) return unavailable()

    const ipLimit = await checkOtpConfirmationIpRateLimit(clientIp)
    if (ipLimit.unavailable) return unavailable()
    if (!ipLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many verification attempts. Please try again later.', locked: true, retryAfter: ipLimit.retryAfter },
        { status: 429 },
      )
    }

    const normalizedPhone = data.phone?.replace(/\s/g, '')
    const user = data.email
      ? await prisma.user.findUnique({ where: { email: data.email } })
      : (await prisma.customer.findFirst({
          where: { phone: normalizedPhone },
          include: { user: true },
        }))?.user ?? null

    if (!user) {
      return NextResponse.json({ error: 'Invalid or expired verification code', valid: false }, { status: 400 })
    }

    const now = new Date()
    let challenge
    try {
      challenge = await getOtpChallenge(data.verificationId)
    } catch {
      return unavailable()
    }
    if (!challenge) {
      return NextResponse.json({ error: 'Invalid or expired verification code', valid: false }, { status: 400 })
    }
    if (challenge.expiresAt <= now.getTime()) {
      return NextResponse.json({ error: 'Verification code has expired', valid: false, expired: true }, { status: 400 })
    }
    if (challenge.userId !== user.id) {
      return NextResponse.json({ error: 'Invalid verification code', valid: false }, { status: 400 })
    }

    const challengeLimit = await checkOtpChallengeAttemptLimit(data.verificationId)
    if (challengeLimit.unavailable) return unavailable()
    if (!challengeLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many failed attempts. This verification is locked.', locked: true, retryAfter: challengeLimit.retryAfter },
        { status: 429 },
      )
    }

    if (data.purpose && data.purpose !== challenge.purpose) {
      return NextResponse.json({ error: 'Verification code purpose does not match.', valid: false }, { status: 400 })
    }

    const submittedHash = crypto.createHmac('sha256', otpSecret).update(data.code).digest('hex')
    const storedBuf = /^[a-f0-9]{64}$/i.test(challenge.codeHash) ? Buffer.from(challenge.codeHash, 'hex') : Buffer.alloc(0)
    const submittedBuf = Buffer.from(submittedHash, 'hex')
    const codeMatch = storedBuf.length === submittedBuf.length &&
      crypto.timingSafeEqual(storedBuf, submittedBuf)
    if (!codeMatch) {
      return NextResponse.json({ error: 'Incorrect code.', valid: false }, { status: 400 })
    }

    // Redis GETDEL claims the challenge atomically across app instances.
    let consumed
    try {
      consumed = await consumeOtpChallenge(data.verificationId)
    } catch {
      return unavailable()
    }
    if (
      !consumed ||
      consumed.userId !== user.id ||
      consumed.purpose !== challenge.purpose ||
      consumed.codeHash !== challenge.codeHash
    ) {
      return NextResponse.json({ error: 'Verification code has already been used.', valid: false }, { status: 400 })
    }

    let issued
    try {
      issued = await issueOtpVerificationToken(user.id, challenge.purpose)
    } catch {
      return unavailable()
    }

    return NextResponse.json({
      success: true,
      valid: true,
      purpose: challenge.purpose,
      verificationToken: issued.verificationToken,
      expiresAt: issued.expiresAt.toISOString(),
      message: 'Identity verified successfully',
    })
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 })
    }
    console.error('OTP confirm error:', error)
    return NextResponse.json({ error: 'Verification failed' }, { status: 500 })
  }
}
