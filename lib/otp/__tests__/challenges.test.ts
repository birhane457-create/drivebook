import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  redis: { get: vi.fn(), getdel: vi.fn(), set: vi.fn() },
  secret: 'otp-unit-test-secret',
}))

vi.mock('@/lib/otp/rate-limit', () => ({
  getOtpSecurityStore: () => ({ redis: mocks.redis, secret: mocks.secret }),
}))

import {
  consumeOtpChallenge,
  getOtpChallenge,
  getPublicBookingVerificationToken,
  issueOtpVerificationToken,
  storeOtpChallenge,
} from '../challenges'

const challenge = {
  userId: 'customer-1',
  purpose: 'cancel' as const,
  codeHash: 'a'.repeat(64),
  expiresAt: Date.now() + 60_000,
}

describe('OTP challenge storage contract', () => {
  beforeEach(() => vi.clearAllMocks())

  it('stores a valid challenge under a derived key with a bounded TTL', async () => {
    mocks.redis.set.mockResolvedValue('OK')
    await storeOtpChallenge('verification-1', challenge)

    const [key, value, options] = mocks.redis.set.mock.calls[0]
    expect(key).toMatch(/^drivebook:otp:challenge:[a-f0-9]{64}$/)
    expect(key).not.toContain('verification-1')
    expect(JSON.parse(value)).toEqual(challenge)
    expect(options.ex).toBeLessThanOrEqual(300)
    expect(options.ex).toBeGreaterThan(0)
  })

  it('rejects an already expired challenge before writing it', async () => {
    await expect(storeOtpChallenge('verification-1', { ...challenge, expiresAt: Date.now() }))
      .rejects.toThrow('Invalid OTP challenge')
    expect(mocks.redis.set).not.toHaveBeenCalled()
  })

  it('returns null for malformed stored data', async () => {
    mocks.redis.get.mockResolvedValue('{not-json')
    await expect(getOtpChallenge('verification-1')).resolves.toBeNull()
  })

  it('atomically consumes a live challenge and rejects an expired value', async () => {
    mocks.redis.getdel
      .mockResolvedValueOnce(JSON.stringify(challenge))
      .mockResolvedValueOnce(JSON.stringify({ ...challenge, expiresAt: Date.now() - 1 }))
    await expect(consumeOtpChallenge('verification-1')).resolves.toEqual(challenge)
    await expect(consumeOtpChallenge('verification-2')).resolves.toBeNull()
    expect(mocks.redis.getdel).toHaveBeenCalledTimes(2)
  })

  it('issues purpose-bound random tokens with one-time storage semantics', async () => {
    mocks.redis.set.mockResolvedValue('OK')
    const issued = await issueOtpVerificationToken('customer-1', 'reschedule')

    expect(issued.verificationToken).toMatch(/^reschedule\.[a-f0-9]{64}$/)
    expect(issued.expiresAt.getTime()).toBeGreaterThan(Date.now())
    expect(mocks.redis.set).toHaveBeenCalledWith(
      expect.stringMatching(/^drivebook:otp:verified:[a-f0-9]{64}$/),
      expect.stringContaining('customer-1'),
      { ex: 600, nx: true },
    )
  })

  it('does not expose login-purpose tokens through public booking verification', async () => {
    const token = `login.${'b'.repeat(64)}`
    mocks.redis.get.mockResolvedValue(JSON.stringify({
      userId: 'customer-1', purpose: 'login', expiresAt: Date.now() + 60_000,
    }))
    await expect(getPublicBookingVerificationToken(token)).resolves.toBeNull()
  })

  it('propagates shared-storage outages so callers can fail closed', async () => {
    mocks.redis.get.mockRejectedValue(new Error('redis unavailable'))
    await expect(getOtpChallenge('verification-1')).rejects.toThrow('redis unavailable')
  })
})
