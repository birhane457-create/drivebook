import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as marketplaceRegister } from '@/app/api/register/route'
import { POST as tradieRegister } from '@/app/api/register/tradies/route'

/**
 * ONE shared 'register' rate-limit bucket across BOTH endpoints.
 *
 * The guard runs before body parsing, so admitted attempts — valid OR
 * malformed — consume the bucket. The assertion target is admission counting:
 * after five admitted attempts across the two endpoints (in both orders),
 * the sixth admitted request receives 429 regardless of which endpoint serves
 * it. The default limiter is 5 per 15 minutes per IP; requests are issued from
 * the same client IP (localhost test origin supplies one x-forwarded-for).
 */
/** One shared bucket, one IP — helper constructors only, no duplicate logic. */
function mk(endpoint: 'marketplace' | 'tradie', body: string): NextRequest {
  const ip = process.env.VITEST_RATE_LIMIT_IP ?? '198.51.100.9'
  return endpoint === 'marketplace'
    ? new NextRequest('http://localhost:3000/api/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body,
      })
    : new NextRequest('http://localhost:3000/api/register/tradies', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body,
      })
}

describe('shared registration rate-limit bucket', () => {
  const originalXff = process.env.VITEST_RATE_LIMIT_IP

  beforeAll(() => {
    // Unique IP per run so an exhausted bucket from earlier suites cannot skew
    // assertions; the same value is used for BOTH endpoints within this file.
    process.env.VITEST_RATE_LIMIT_IP = `198.51.100.${Math.floor(Math.random() * 200) + 1}`
  })
  afterAll(() => {
    process.env.VITEST_RATE_LIMIT_IP = originalXff
  })

  it('malformed attempts against both endpoints consume ONE bucket, then 429 on the sixth', async () => {
    // Five admitted attempts: alternate endpoints, malformed payloads included,
    // so admission (not validity) is what consumes the shared bucket.
    const attempts: Array<Promise<Response>> = [
      tradieRegister(mk('tradie', 'not-json')),
      marketplaceRegister(mk('marketplace', JSON.stringify({ malformed: true }))),
      tradieRegister(mk('tradie', JSON.stringify({ businessType: 'cleaner' }))),
      marketplaceRegister(mk('marketplace', JSON.stringify({ email: 'x' }))),
      tradieRegister(mk('tradie', 'not-json')),
    ]
    const firstFive = await Promise.all(attempts)
    for (const res of firstFive) {
      // Admitted attempts may legitimately fail validation (400) — never 429.
      expect(res.status).not.toBe(429)
      expect(res.status).toBeLessThan(500)
    }

    // Sixth admitted attempt — endpoint order irrelevant — hits the shared cap.
    const sixth = await tradieRegister(mk('tradie', JSON.stringify({ malformed: true })))
    expect(sixth.status).toBe(429)
    const body = await sixth.json().catch(() => null)
    expect(body?.error).toContain('Too many registration attempts')
  })
})
