import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createHmac } from 'node:crypto'

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userUpdate: vi.fn(),
  userUpdateMany: vi.fn(),
  customerFindFirst: vi.fn(),
  emailSend: vi.fn(),
  smsSend: vi.fn(),
  sendLimits: vi.fn(),
  confirmationIpLimit: vi.fn(),
  challengeLimit: vi.fn(),
  getClientIp: vi.fn(),
  storeChallenge: vi.fn(),
  getChallenge: vi.fn(),
  consumeChallenge: vi.fn(),
  issueVerificationToken: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique, update: mocks.userUpdate, updateMany: mocks.userUpdateMany },
    customer: { findFirst: mocks.customerFindFirst },
  },
}))
vi.mock('@/lib/services/email', () => ({ emailService: { sendGenericEmail: mocks.emailSend } }))
vi.mock('@/lib/services/sms', () => ({ smsService: { sendSMS: mocks.smsSend } }))
vi.mock('@/lib/otp/rate-limit', () => ({
  checkOtpSendRateLimits: mocks.sendLimits,
  checkOtpConfirmationIpRateLimit: mocks.confirmationIpLimit,
  checkOtpChallengeAttemptLimit: mocks.challengeLimit,
  getTrustedClientIp: mocks.getClientIp,
}))
vi.mock('@/lib/otp/challenges', () => ({
  storeOtpChallenge: mocks.storeChallenge,
  getOtpChallenge: mocks.getChallenge,
  consumeOtpChallenge: mocks.consumeChallenge,
  issueOtpVerificationToken: mocks.issueVerificationToken,
}))

import { POST as sendOtp } from '@/app/api/verifications/otp/route'
import { POST as confirmOtp } from '@/app/api/verifications/otp/confirm/route'

function request(body: unknown) {
  return new NextRequest('http://localhost/api/verifications/otp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.10' },
    body: JSON.stringify(body),
  })
}

function liveChallenge(purpose: 'cancel' | 'reschedule' | 'login' = 'cancel', code = '123456') {
  return {
    userId: 'customer-1',
    purpose,
    codeHash: createHmac('sha256', 'test-secret').update(code).digest('hex'),
    expiresAt: Date.now() + 60_000,
  }
}

describe('OTP route fail-closed behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('OTP_HASH_SECRET', 'test-secret')
    mocks.getClientIp.mockReturnValue('203.0.113.10')
    mocks.sendLimits.mockResolvedValue({ allowed: true })
    mocks.confirmationIpLimit.mockResolvedValue({ allowed: true })
    mocks.challengeLimit.mockResolvedValue({ allowed: true })
    mocks.userFindUnique.mockResolvedValue(null)
    mocks.userUpdate.mockResolvedValue(undefined)
    mocks.userUpdateMany.mockResolvedValue({ count: 1 })
    mocks.emailSend.mockResolvedValue(undefined)
    mocks.smsSend.mockResolvedValue(undefined)
    mocks.storeChallenge.mockResolvedValue(undefined)
    mocks.getChallenge.mockResolvedValue(null)
    mocks.consumeChallenge.mockResolvedValue(null)
    mocks.issueVerificationToken.mockResolvedValue({
      verificationToken: 'cancel.' + 'd'.repeat(64),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    })
  })

  it('does not mint a verification ID when a send limit denies the request', async () => {
    mocks.sendLimits.mockResolvedValue({ allowed: false, retryAfter: 60 })
    const response = await sendOtp(request({ email: 'person@example.test', purpose: 'cancel' }))
    const body = await response.json()
    expect(response.status).toBe(429)
    expect(body.verificationId).toBeUndefined()
    expect(mocks.userFindUnique).not.toHaveBeenCalled()
  })

  it('fails closed before issuing a challenge when shared send controls are unavailable', async () => {
    mocks.sendLimits.mockResolvedValue({ allowed: false, unavailable: true })
    const response = await sendOtp(request({ email: 'person@example.test', purpose: 'cancel' }))
    expect(response.status).toBe(503)
    expect((await response.json()).verificationId).toBeUndefined()
    expect(mocks.userFindUnique).not.toHaveBeenCalled()
  })

  it('does not send SMS or create a stored challenge for an unknown phone number', async () => {
    mocks.customerFindFirst.mockResolvedValue(null)
    const response = await sendOtp(request({ phone: '0400 123 456', purpose: 'cancel' }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.verificationId).toBeTruthy()
    expect(mocks.smsSend).not.toHaveBeenCalled()
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
  })

  it('stores a purpose-bound challenge without changing password-reset state', async () => {
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'person@example.test' })
    const response = await sendOtp(request({ email: 'person@example.test', purpose: 'reschedule' }))
    const body = await response.json()
    const [, challenge] = mocks.storeChallenge.mock.calls[0]
    const email = mocks.emailSend.mock.calls[0][0]
    const code = (email.subject + '\n' + email.html).match(/\b\d{6}\b/)?.[0]

    expect(response.status).toBe(200)
    expect(challenge).toMatchObject({ userId: 'customer-1', purpose: 'reschedule' })
    expect(challenge.codeHash).toMatch(/^[a-f0-9]{64}$/)
    expect(code).toBeTruthy()
    expect(challenge.codeHash).toBe(createHmac('sha256', 'test-secret').update(code!).digest('hex'))
    expect(mocks.userUpdate).not.toHaveBeenCalled()
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
  })

  it('fails closed without returning a challenge if shared challenge storage fails', async () => {
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'person@example.test' })
    mocks.storeChallenge.mockRejectedValue(new Error('Redis unavailable'))
    const response = await sendOtp(request({ email: 'person@example.test', purpose: 'cancel' }))
    expect(response.status).toBe(503)
    expect((await response.json()).verificationId).toBeUndefined()
    expect(mocks.emailSend).not.toHaveBeenCalled()
  })

  it('fails closed when the confirmation IP limiter is unavailable', async () => {
    mocks.confirmationIpLimit.mockResolvedValue({ allowed: false, unavailable: true })
    const response = await confirmOtp(request({
      email: 'person@example.test',
      verificationId: '00000000-0000-4000-8000-000000000001',
      code: '123456',
      purpose: 'cancel',
    }))
    expect(response.status).toBe(503)
    expect(mocks.userFindUnique).not.toHaveBeenCalled()
  })

  it('returns 429 when the shared challenge window is exhausted', async () => {
    const verificationId = '00000000-0000-4000-8000-000000000001'
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'person@example.test' })
    mocks.getChallenge.mockResolvedValue(liveChallenge())
    mocks.challengeLimit.mockResolvedValue({ allowed: false, retryAfter: 120 })
    const response = await confirmOtp(request({
      email: 'person@example.test',
      verificationId,
      code: '123456',
      purpose: 'cancel',
    }))
    expect(response.status).toBe(429)
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
  })

  it('does not allocate a challenge counter for arbitrary unissued IDs', async () => {
    const submittedId = '00000000-0000-4000-8000-000000000001'
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'person@example.test' })
    mocks.getChallenge.mockResolvedValue(null)
    const response = await confirmOtp(request({
      email: 'person@example.test',
      verificationId: submittedId,
      code: '123456',
      purpose: 'cancel',
    }))
    expect(response.status).toBe(400)
    expect(mocks.challengeLimit).not.toHaveBeenCalled()
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
  })

  it('fails closed when the shared per-challenge attempt store is unavailable', async () => {
    const verificationId = '00000000-0000-4000-8000-000000000001'
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'person@example.test' })
    mocks.getChallenge.mockResolvedValue(liveChallenge())
    mocks.challengeLimit.mockResolvedValue({ allowed: false, unavailable: true })

    const response = await confirmOtp(request({
      email: 'person@example.test',
      verificationId,
      code: '123456',
      purpose: 'cancel',
    }))
    expect(response.status).toBe(503)
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
  })

  it('issues a purpose-bound token only after atomically consuming a valid challenge', async () => {
    const verificationId = '00000000-0000-4000-8000-000000000001'
    const challenge = liveChallenge('reschedule')
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'person@example.test' })
    mocks.getChallenge.mockResolvedValue(challenge)
    mocks.consumeChallenge.mockResolvedValue(challenge)
    mocks.issueVerificationToken.mockResolvedValue({
      verificationToken: 'reschedule.' + 'd'.repeat(64),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    })

    const response = await confirmOtp(request({
      email: 'person@example.test', verificationId, code: '123456', purpose: 'reschedule',
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      valid: true,
      purpose: 'reschedule',
      verificationToken: 'reschedule.' + 'd'.repeat(64),
    })
    expect(mocks.consumeChallenge).toHaveBeenCalledWith(verificationId)
    expect(mocks.issueVerificationToken).toHaveBeenCalledWith('customer-1', 'reschedule')
    expect(mocks.userUpdateMany).not.toHaveBeenCalled()
  })

  it('does not consume or issue a token for an incorrect OTP code', async () => {
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'person@example.test' })
    mocks.getChallenge.mockResolvedValue(liveChallenge('cancel', '654321'))

    const response = await confirmOtp(request({
      email: 'person@example.test',
      verificationId: '00000000-0000-4000-8000-000000000001',
      code: '123456',
      purpose: 'cancel',
    }))
    expect(response.status).toBe(400)
    expect(mocks.consumeChallenge).not.toHaveBeenCalled()
    expect(mocks.issueVerificationToken).not.toHaveBeenCalled()
  })
})
