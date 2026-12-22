import { describe, expect, it, vi } from 'vitest'
import { Ratelimit } from '@upstash/ratelimit'

describe('installed Upstash Ratelimit timeout behavior', () => {
  it('returns success:true with reason=timeout when the Redis result is late', async () => {
    const evalsha = vi.fn(() => new Promise(resolve => {
      setTimeout(() => resolve([0, 1]), 50)
    }))
    const redis = { evalsha, get: vi.fn(), set: vi.fn() }
    const limiter = new Ratelimit({
      redis: redis as any,
      limiter: Ratelimit.slidingWindow(1, '1 m'),
      analytics: false,
      timeout: 10,
    })

    const result = await limiter.limit('test-timeout')
    expect(result).toMatchObject({ success: true, reason: 'timeout', limit: 0, reset: 0 })
    expect(evalsha).toHaveBeenCalledOnce()
    await new Promise(resolve => setTimeout(resolve, 60))
  })
})
