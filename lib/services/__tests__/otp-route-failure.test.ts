import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(), customerFindFirst: vi.fn(), sendEmail: vi.fn(), sendSms: vi.fn(), rateLimit: vi.fn(),
  trustedIp: vi.fn(), storeChallenge: vi.fn(), authorize: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mocks.userFindUnique(...args) },
    customer: { findFirst: (...args: unknown[]) => mocks.customerFindFirst(...args) },
  },
}))
vi.mock('@/lib/services/email', () => ({ emailService: { sendGenericEmail: (...args: unknown[]) => mocks.sendEmail(...args) } }))
vi.mock('@/lib/services/sms', () => ({ smsService: { sendSMS: (...args: unknown[]) => mocks.sendSms(...args) } }))
vi.mock('@/lib/otp/rate-limit', () => ({
  checkOtpSendRateLimits: (...args: unknown[]) => mocks.rateLimit(...args),
  getTrustedClientIp: (...args: unknown[]) => mocks.trustedIp(...args),
}))
vi.mock('@/lib/otp/challenges', () => ({ storeOtpChallenge: (...args: unknown[]) => mocks.storeChallenge(...args) }))
vi.mock('@/lib/voice/final-receptionist-authorization', () => ({
  authorizeFinalReceptionistAction: (...args: unknown[]) => mocks.authorize(...args),
}))

import { POST } from '../../../app/api/verifications/otp/route'

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/verifications/otp', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
}

describe('OTP send route failure handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('OTP_HASH_SECRET', 'otp-test-hash-secret')
    mocks.authorize.mockResolvedValue({ ok: true, providerId: null })
    mocks.trustedIp.mockReturnValue('192.0.2.10')
    mocks.rateLimit.mockResolvedValue({ allowed: true })
    mocks.userFindUnique.mockResolvedValue({ id: 'customer-1', email: 'customer@example.test' })
    mocks.storeChallenge.mockResolvedValue(undefined)
    mocks.sendEmail.mockResolvedValue(undefined)
    mocks.sendSms.mockResolvedValue(true)
  })

  afterEach(() => vi.unstubAllEnvs())

  it('does not report success when challenge persistence is unavailable', async () => {
    mocks.storeChallenge.mockRejectedValue(new Error('redis unavailable'))
    const response = await POST(request({ email: 'customer@example.test', purpose: 'cancel' }) as any)
    expect(response.status).toBe(503)
    expect(mocks.sendEmail).not.toHaveBeenCalled()
  })

  it('fails closed when shared rate-limit storage is unavailable', async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false, unavailable: true })
    const response = await POST(request({ email: 'customer@example.test', purpose: 'cancel' }) as any)

    expect(response.status).toBe(503)
    expect(mocks.userFindUnique).not.toHaveBeenCalled()
    expect(mocks.sendEmail).not.toHaveBeenCalled()
  })

  it('fails closed when SMS delivery reports failure', async () => {
    mocks.customerFindFirst.mockResolvedValue({ user: { id: 'customer-1', email: 'customer@example.test' } })
    mocks.sendSms.mockResolvedValue(false)
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const response = await POST(request({ phone: '+61400000000', purpose: 'cancel' }) as any)
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body.success).not.toBe(true)
    expect(mocks.sendSms).toHaveBeenCalledOnce()
    log.mockRestore()
  })

  it('reports success after successful SMS delivery', async () => {
    mocks.customerFindFirst.mockResolvedValue({ user: { id: 'customer-1', email: 'customer@example.test' } })
    mocks.sendSms.mockResolvedValue(true)
    const response = await POST(request({ phone: '+61400000000', purpose: 'cancel' }) as any)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.success).toBe(true)
    expect(mocks.sendSms).toHaveBeenCalledOnce()
  })

  it('reports success after successful email delivery', async () => {
    const response = await POST(request({ email: 'customer@example.test', purpose: 'cancel' }) as any)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.success).toBe(true)
    expect(mocks.sendEmail).toHaveBeenCalledOnce()
  })

  it('fails closed when email delivery fails instead of returning success', async () => {
    mocks.sendEmail.mockRejectedValue(new Error('mail transport unavailable'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const response = await POST(request({ email: 'customer@example.test', purpose: 'cancel' }) as any)
    const body = await response.json()
    // The send error reaches the generic route error handler; it must be an
    // error response without the success payload used after delivery.
    expect(response.status).toBe(500)
    expect(body.error).toBe('Failed to send verification code')
    expect(body.success).not.toBe(true)
    log.mockRestore()
  })
})
