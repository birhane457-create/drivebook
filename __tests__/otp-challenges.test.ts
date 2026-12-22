import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  values: new Map<string, { value: string; expiresAt: number }>(),
  set: vi.fn(),
  get: vi.fn(),
  getdel: vi.fn(),
  rateLimit: vi.fn(),
}))

vi.mock('@upstash/redis', () => ({
  Redis: class RedisMock {
    set(...args: any[]) { return fake.set(...args) }
    get(...args: any[]) { return fake.get(...args) }
    getdel(...args: any[]) { return fake.getdel(...args) }
  },
}))

vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class RatelimitMock {
    constructor(_options: unknown) {}
    static slidingWindow(count: number, window: string) { return { count, window } }
    limit(...args: any[]) { return fake.rateLimit(...args) }
  },
}))

describe('shared OTP challenge storage', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example.test')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'test-token')
    vi.stubEnv('OTP_HASH_SECRET', 'test-hmac-secret')
    fake.values.clear()
    fake.set.mockReset().mockImplementation(async (key: string, value: string, options: { ex: number; nx?: boolean }) => {
      if (options.nx && fake.values.has(key)) return null
      fake.values.set(key, { value, expiresAt: Date.now() + options.ex * 1000 })
      return 'OK'
    })
    fake.get.mockReset().mockImplementation(async (key: string) => {
      const entry = fake.values.get(key)
      if (!entry || entry.expiresAt <= Date.now()) {
        fake.values.delete(key)
        return null
      }
      return entry.value
    })
    fake.getdel.mockReset().mockImplementation(async (key: string) => {
      const entry = fake.values.get(key)
      fake.values.delete(key)
      return entry && entry.expiresAt > Date.now() ? entry.value : null
    })
    fake.rateLimit.mockReset().mockResolvedValue({ success: true, reset: Date.now() + 60_000 })
  })

  it('stores an HMAC-keyed challenge with only user, purpose, hash and bounded expiry', async () => {
    const { storeOtpChallenge, getOtpChallenge } = await import('@/lib/otp/challenges')
    const id = '00000000-0000-4000-8000-000000000001'
    const challenge = {
      userId: 'customer-123',
      purpose: 'cancel' as const,
      codeHash: 'a'.repeat(64),
      expiresAt: Date.now() + 5 * 60_000,
    }

    await storeOtpChallenge(id, challenge)

    const [key, raw, options] = fake.set.mock.calls[0]
    expect(key).toMatch(/^drivebook:otp:challenge:[a-f0-9]{64}$/)
    expect(key).not.toContain(id)
    expect(raw).toBe(JSON.stringify(challenge))
    expect(options.ex).toBeLessThanOrEqual(300)
    expect(await getOtpChallenge(id)).toEqual(challenge)
  })

  it('atomically consumes a challenge so it cannot be confirmed twice', async () => {
    const { storeOtpChallenge, consumeOtpChallenge } = await import('@/lib/otp/challenges')
    const id = '00000000-0000-4000-8000-000000000002'
    const challenge = {
      userId: 'customer-456',
      purpose: 'reschedule' as const,
      codeHash: 'b'.repeat(64),
      expiresAt: Date.now() + 5 * 60_000,
    }
    await storeOtpChallenge(id, challenge)

    expect(await consumeOtpChallenge(id)).toEqual(challenge)
    expect(await consumeOtpChallenge(id)).toBeNull()
    expect(fake.getdel).toHaveBeenCalledTimes(2)
  })

  it('keeps OTP verification claims readable for preflight without Redis lifecycle consumption', async () => {
    const { issueOtpVerificationToken, getPublicBookingVerificationToken } = await import('@/lib/otp/challenges')
    const issued = await issueOtpVerificationToken('customer-789', 'cancel')

    expect(await getPublicBookingVerificationToken(issued.verificationToken)).toMatchObject({
      userId: 'customer-789',
      purpose: 'cancel',
    })
    expect(await getPublicBookingVerificationToken(issued.verificationToken)).toMatchObject({
      userId: 'customer-789',
      purpose: 'cancel',
    })
    expect(fake.getdel).not.toHaveBeenCalled()
  })
  it('binds a reusable read proof to one customer and one booking', async () => {
    const {
      issueOtpVerificationToken,
      bindPublicBookingReadVerificationToken,
      getPublicBookingReadVerificationToken,
    } = await import('@/lib/otp/challenges')
    const source = await issueOtpVerificationToken('customer-read', 'login')
    const first = await bindPublicBookingReadVerificationToken({
      verificationToken: source.verificationToken,
      bookingId: 'booking-read-1',
      userId: 'customer-read',
    })

    expect(first).toMatchObject({
      userId: 'customer-read',
      bookingId: 'booking-read-1',
      purpose: 'read',
      sourcePurpose: 'login',
      expiresAt: source.expiresAt.getTime(),
    })
    expect(await getPublicBookingReadVerificationToken(source.verificationToken)).toEqual(first)
    expect(await bindPublicBookingReadVerificationToken({
      verificationToken: source.verificationToken,
      bookingId: 'booking-read-1',
      userId: 'customer-read',
    })).toEqual(first)
    expect(await bindPublicBookingReadVerificationToken({
      verificationToken: source.verificationToken,
      bookingId: 'booking-read-2',
      userId: 'customer-read',
    })).toBeNull()
    expect(await bindPublicBookingReadVerificationToken({
      verificationToken: source.verificationToken,
      bookingId: 'booking-read-1',
      userId: 'another-customer',
    })).toBeNull()
  })

  it('allows only one concurrent booking to bind to a reusable read proof', async () => {
    const { issueOtpVerificationToken, bindPublicBookingReadVerificationToken } =
      await import('@/lib/otp/challenges')
    const source = await issueOtpVerificationToken('customer-read-race', 'login')
    const results = await Promise.all([
      bindPublicBookingReadVerificationToken({
        verificationToken: source.verificationToken,
        bookingId: 'booking-race-a',
        userId: 'customer-read-race',
      }),
      bindPublicBookingReadVerificationToken({
        verificationToken: source.verificationToken,
        bookingId: 'booking-race-b',
        userId: 'customer-read-race',
      }),
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it('rejects expired tickets and login-purpose tickets for booking access', async () => {
    const { issueOtpVerificationToken, getPublicBookingVerificationToken } = await import('@/lib/otp/challenges')
    const loginTicket = await issueOtpVerificationToken('customer-101', 'login')
    expect(await getPublicBookingVerificationToken(loginTicket.verificationToken)).toBeNull()

    const bookingTicket = await issueOtpVerificationToken('customer-102', 'cancel')
    const [key] = fake.set.mock.calls.at(-1)!
    fake.values.set(key, { value: JSON.stringify({
      userId: 'customer-102',
      purpose: 'cancel',
      expiresAt: Date.now() - 1000,
    }), expiresAt: Date.now() + 60_000 })
    expect(await getPublicBookingVerificationToken(bookingTicket.verificationToken)).toBeNull()
  })

  it('propagates shared-store failures so callers fail closed', async () => {
    const { storeOtpChallenge } = await import('@/lib/otp/challenges')
    fake.set.mockRejectedValue(new Error('Redis unavailable'))
    await expect(storeOtpChallenge('00000000-0000-4000-8000-000000000003', {
      userId: 'customer-111',
      purpose: 'cancel',
      codeHash: 'c'.repeat(64),
      expiresAt: Date.now() + 5 * 60_000,
    })).rejects.toThrow('Redis unavailable')
  })
})
