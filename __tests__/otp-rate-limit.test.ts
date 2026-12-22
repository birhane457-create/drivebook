import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  redisConstruct: vi.fn(),
  windows: vi.fn(),
  limit: vi.fn(),
}))

vi.mock('@upstash/redis', () => ({
  Redis: class RedisMock {
    constructor(options: unknown) { mocks.redisConstruct(options) }
  },
}))
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: class RatelimitMock {
    prefix: string
    constructor(options: { prefix: string }) { this.prefix = options.prefix }
    static slidingWindow(count: number, window: string) {
      mocks.windows(count, window)
      return { count, window }
    }
    async limit(key: string) {
      return mocks.limit(this.prefix, key)
    }
  },
}))

describe('distributed OTP security limits', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.example.test')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'test-token')
    vi.stubEnv('OTP_HASH_SECRET', 'test-hmac-secret')
    vi.stubEnv('VERCEL', '')
    mocks.redisConstruct.mockReset()
    mocks.windows.mockReset()
    mocks.limit.mockReset()
    mocks.limit.mockResolvedValue({ success: true, reset: Date.now() + 60_000 })
  })

  it('uses shared expiring windows for contact, IP, resend, and challenge limits', async () => {
    const limits = await import('@/lib/otp/rate-limit')
    const send = await limits.checkOtpSendRateLimits('person@example.test', '203.0.113.10')
    const ip = await limits.checkOtpConfirmationIpRateLimit('203.0.113.10')
    const challenge = await limits.checkOtpChallengeAttemptLimit('00000000-0000-4000-8000-000000000001')

    expect(send.allowed).toBe(true)
    expect(ip.allowed).toBe(true)
    expect(challenge.allowed).toBe(true)
    expect(mocks.windows).toHaveBeenCalledWith(3, '1 h')
    expect(mocks.windows).toHaveBeenCalledWith(20, '1 h')
    expect(mocks.windows).toHaveBeenCalledWith(1, '60 s')
    expect(mocks.windows).toHaveBeenCalledWith(60, '1 m')
    expect(mocks.windows).toHaveBeenCalledWith(3, '5 m')
    expect(mocks.limit).toHaveBeenCalledTimes(5)
    expect(mocks.limit.mock.calls.flat().join(' ')).not.toContain('person@example.test')
    expect(mocks.limit.mock.calls.flat().join(' ')).not.toContain('203.0.113.10')
  })

  it('fails closed if shared Redis configuration is missing', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '')
    const limits = await import('@/lib/otp/rate-limit')
    await expect(limits.checkOtpSendRateLimits('person@example.test', '203.0.113.10'))
      .resolves.toMatchObject({ allowed: false, unavailable: true })
    expect(mocks.limit).not.toHaveBeenCalled()
  })

  it('fails closed on shared store errors', async () => {
    mocks.limit.mockRejectedValue(new Error('redis unavailable'))
    const limits = await import('@/lib/otp/rate-limit')
    await expect(limits.checkOtpSendRateLimits('person@example.test', '203.0.113.10'))
      .resolves.toMatchObject({ allowed: false, unavailable: true })
  })

  it('fails closed when Upstash returns its bounded timeout success response', async () => {
    mocks.limit.mockResolvedValue({ success: true, reset: 0, reason: 'timeout' })
    const limits = await import('@/lib/otp/rate-limit')

    await expect(limits.checkOtpSendRateLimits('person@example.test', '203.0.113.10'))
      .resolves.toMatchObject({ allowed: false, unavailable: true })
    await expect(limits.checkOtpConfirmationIpRateLimit('203.0.113.10'))
      .resolves.toMatchObject({ allowed: false, unavailable: true })
    await expect(limits.checkOtpChallengeAttemptLimit('00000000-0000-4000-8000-000000000001'))
      .resolves.toMatchObject({ allowed: false, unavailable: true })
  })

  it('uses a framework or Vercel IP and ignores client-supplied forwarding headers', async () => {
    const limits = await import('@/lib/otp/rate-limit')
    vi.stubEnv('VERCEL', '')
    expect(limits.getTrustedClientIp({
      ip: '203.0.113.10',
      headers: new Headers({ 'x-forwarded-for': '198.51.100.99' }),
    })).toBe('203.0.113.10')
    vi.stubEnv('VERCEL', '1')
    expect(limits.getTrustedClientIp({
      headers: new Headers({
        'x-vercel-forwarded-for': '203.0.113.11, 10.0.0.1',
        'x-forwarded-for': '198.51.100.99',
        'x-real-ip': '198.51.100.99',
      }),
    })).toBe('203.0.113.11')
    vi.stubEnv('VERCEL', '')
    expect(limits.getTrustedClientIp({
      headers: new Headers({
        'x-forwarded-for': '198.51.100.99',
        'x-real-ip': '198.51.100.99',
      }),
    })).toBeNull()
  })

  it('returns a bounded denial when the contact or IP window is exhausted', async () => {
    mocks.limit.mockResolvedValue({ success: false, reset: Date.now() + 45_000 })
    const limits = await import('@/lib/otp/rate-limit')
    await expect(limits.checkOtpSendRateLimits('person@example.test', '203.0.113.10'))
      .resolves.toMatchObject({ allowed: false, retryAfter: expect.any(Number) })
  })

  it('does not create contact keys after the shared source IP limit is exhausted', async () => {
    mocks.limit.mockImplementation(async (prefix: string) => ({
      success: prefix !== 'drivebook:otp-send-ip',
      reset: Date.now() + 45_000,
    }))
    const limits = await import('@/lib/otp/rate-limit')
    await expect(limits.checkOtpSendRateLimits('arbitrary@example.test', '203.0.113.10'))
      .resolves.toMatchObject({ allowed: false, retryAfter: expect.any(Number) })
    expect(mocks.limit).toHaveBeenCalledTimes(1)
    expect(mocks.limit.mock.calls[0][0]).toBe('drivebook:otp-send-ip')
  })
})
