import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  customerFindFirst: vi.fn(),
  ipLimit: vi.fn(),
  challengeLimit: vi.fn(),
  trustedIp: vi.fn(),
  getChallenge: vi.fn(),
  consumeChallenge: vi.fn(),
  issueToken: vi.fn(),
  authorize: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mocks.userFindUnique(...args) },
    customer: { findFirst: (...args: unknown[]) => mocks.customerFindFirst(...args) },
  },
}))
vi.mock('@/lib/otp/rate-limit', () => ({
  checkOtpChallengeAttemptLimit: (...args: unknown[]) => mocks.challengeLimit(...args),
  checkOtpConfirmationIpRateLimit: (...args: unknown[]) => mocks.ipLimit(...args),
  getTrustedClientIp: (...args: unknown[]) => mocks.trustedIp(...args),
}))
vi.mock('@/lib/otp/challenges', () => ({
  consumeOtpChallenge: (...args: unknown[]) => mocks.consumeChallenge(...args),
  getOtpChallenge: (...args: unknown[]) => mocks.getChallenge(...args),
  issueOtpVerificationToken: (...args: unknown[]) => mocks.issueToken(...args),
}))
vi.mock('@/lib/voice/final-receptionist-authorization', () => ({
  authorizeFinalReceptionistAction: (...args: unknown[]) => mocks.authorize(...args),
}))

import { POST } from '../../../app/api/verifications/otp/confirm/route'

const secret = 'otp-confirm-test-secret'
const code = '123456'
const verificationId = '123e4567-e89b-12d3-a456-426614174000'
const codeHash = createHmac('sha256', secret).update(code).digest('hex')

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/verifications/otp/confirm', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
}

describe('OTP confirmation route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('OTP_HASH_SECRET', secret)
    mocks.authorize.mockResolvedValue({ ok: true, providerId: null })
    mocks.trustedIp.mockReturnValue('192.0.2.20')
    mocks.ipLimit.mockResolvedValue({ allowed: true })
    mocks.challengeLimit.mockResolvedValue({ allowed: true })
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'customer@example.test' })
    mocks.getChallenge.mockResolvedValue({
      userId: 'customer-1', purpose: 'cancel', codeHash, expiresAt: Date.now() + 60_000,
    })
    mocks.consumeChallenge.mockResolvedValue({
      userId: 'customer-1', purpose: 'cancel', codeHash, expiresAt: Date.now() + 60_000,
    })
    mocks.issueToken.mockResolvedValue({
      verificationToken: `cancel.${'c'.repeat(64)}`, expiresAt: new Date(Date.now() + 60_000),
    })
  })

  afterEach(() => vi.unstubAllEnvs())

  it('issues a purpose-bound token only after a matching user and challenge are atomically consumed', async () => {
    const response = await POST(request({ email: 'customer@example.test', verificationId, code, purpose: 'cancel' }) as any)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ success: true, valid: true, purpose: 'cancel' })
    expect(mocks.consumeChallenge).toHaveBeenCalledWith(verificationId)
    expect(mocks.issueToken).toHaveBeenCalledWith('customer-1', 'cancel')
  })

  it('rejects an incorrect code without consuming the challenge', async () => {
    const response = await POST(request({
      email: 'customer@example.test', verificationId, code: '654321', purpose: 'cancel',
    }) as any)
    expect(response.status).toBe(400)
    expect(mocks.consumeChallenge).not.toHaveBeenCalled()
    expect(mocks.issueToken).not.toHaveBeenCalled()
  })

  it('rejects a purpose mismatch and does not issue a token', async () => {
    const response = await POST(request({
      email: 'customer@example.test', verificationId, code, purpose: 'reschedule',
    }) as any)
    expect(response.status).toBe(400)
    expect(mocks.consumeChallenge).not.toHaveBeenCalled()
    expect(mocks.issueToken).not.toHaveBeenCalled()
  })

  it('fails closed when atomic challenge consumption loses a race', async () => {
    mocks.consumeChallenge.mockResolvedValue(null)
    const response = await POST(request({ email: 'customer@example.test', verificationId, code, purpose: 'cancel' }) as any)
    expect(response.status).toBe(400)
    expect(mocks.issueToken).not.toHaveBeenCalled()
  })

  it('returns unavailable when confirmation rate limiting is unavailable', async () => {
    mocks.ipLimit.mockResolvedValue({ allowed: false, unavailable: true })
    const response = await POST(request({ email: 'customer@example.test', verificationId, code, purpose: 'cancel' }) as any)
    expect(response.status).toBe(503)
    expect(mocks.userFindUnique).not.toHaveBeenCalled()
  })
})
