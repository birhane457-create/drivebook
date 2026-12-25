/**
 * POST /api/voice/callbacks
 *
 * Phone receptionist callback/quote request persistence.
 *
 * Caller: the drivebook-hybrid tool dispatcher only. Authentication is the
 * voice-service credential; the public hybrid proxy path for this route stays
 * blocked by the phone tool policy, so the dispatcher's trusted provider
 * injection is the sole reachable path. Model-supplied identity arguments are
 * stripped before dispatch and are never read here.
 *
 * Semantics: records a provider follow-up request (VoiceCallback). It does
 * not create bookings, collect payments, issue refunds, or touch wallet
 * balances. The provider remains responsible for responding.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { withVoiceServiceAuth } from '@/lib/middleware/voiceServiceAuth'
import { callbackWriteRateLimit } from '@/lib/ratelimit'
import { lodgePhoneCallbackRequest } from '@/lib/voice/phone-callback-request'

export const dynamic = 'force-dynamic'

const RESPONSE_MESSAGES: Record<string, string> = {
  INVALID_CALLBACK_REQUEST: 'The callback request details are invalid.',
  PROVIDER_NOT_FOUND: 'No eligible provider line matches this request.',
  PROVIDER_INACTIVE: 'This provider line is not currently active.',
  VOICE_LINE_NOT_ACTIVE: 'This provider line is not currently active.',
  BUSINESS_UNAVAILABLE: 'This provider line is not currently active.',
  CAPABILITIES_DISABLED: 'This provider line is not currently active.',
  CALLBACK_ACTION_NOT_ALLOWED: 'Callback requests are disabled for this business.',
}

async function handler(req: NextRequest) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const providerId = typeof (body as any)?.providerId === 'string' ? (body as any).providerId : null
  if (!providerId) {
    return NextResponse.json({ error: 'Trusted provider context missing.' }, { status: 403 })
  }

  let rate: Awaited<ReturnType<typeof callbackWriteRateLimit.limit>> & { reason?: string }
  try {
    rate = await callbackWriteRateLimit.limit(`callback-write:${providerId}`)
  } catch {
    return NextResponse.json({ error: 'Callback rate limiting is unavailable.' }, { status: 503 })
  }
  if (rate.reason === 'timeout') {
    return NextResponse.json({ error: 'Callback rate limiting is unavailable.' }, { status: 503 })
  }
  if (!rate.success) {
    const retryAfter = Math.max(1, Math.ceil((rate.reset - Date.now()) / 1000))
    return NextResponse.json({ error: 'Too many callback requests. Please try again later.' }, {
      status: 429,
      headers: {
        'Retry-After': String(retryAfter),
        'X-RateLimit-Limit': String(rate.limit),
        'X-RateLimit-Remaining': String(rate.remaining),
      },
    })
  }

  const result = await lodgePhoneCallbackRequest(prisma, body)

  if (result.status === 'rejected') {
    return NextResponse.json(
      { error: RESPONSE_MESSAGES[result.code] ?? 'The callback request was rejected.', code: result.code },
      { status: result.httpStatus },
    )
  }
  if (result.status === 'conflict') {
    return NextResponse.json(
      { error: 'A different callback was already saved for this conversation.', code: result.code },
      { status: result.httpStatus },
    )
  }

  try {
    await prisma.auditLog.create({
      data: {
        action: 'VOICE_CALLBACK_REQUESTED',
        actorId: 'SYSTEM',
        actorRole: 'SYSTEM',
        targetType: 'provider',
        targetId: providerId,
        success: true,
        metadata: {
          channel: 'phone',
          tool: 'requestCallback',
          persistKey: `phone:${(body as any)?.callId ?? ''}`,
        } as any,
      },
    })
  } catch (auditErr) {
    console.error('[voice-callbacks] audit log write failed:', auditErr)
  }

  return NextResponse.json({
    saved: true,
    callback: result.callback,
    message: 'Callback request recorded. The provider will follow up.',
  })
}

export const POST = withVoiceServiceAuth(handler)
