/**
 * HTTP-level test for /api/business/services concurrency behaviour.
 * Uses the route handler directly (Vitest + NextRequest) with the Japan test DB.
 *
 * Verifies:
 *  1. Five concurrent identical POSTs → all succeed, one record
 *  2. Case-variant POST ("TEST LESSON 60MIN") → updates existing record, no duplicate
 *  3. Concurrent case-variant POSTs → no unhandled 500
 *  4. Existing service updated → price persists
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'

// ── Mocks ──────────────────────────────────────────────────────────────────
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
vi.mock('next-auth/next', () => ({ getServerSession: vi.fn() }))

import { getServerSession } from 'next-auth'
import { POST as servicesPOST } from '@/app/api/business/services/route'

// ── Constants ──────────────────────────────────────────────────────────────
const PROVIDER_ID = 'cmp8bq7s70001qby7fceboaoo'
const BIZ_ID = `biz_${PROVIDER_ID}`

const SVC = {
  name: 'Concurrency Test Lesson',
  duration: 60,
  price: 75,
  bookingMode: 'appointment',
  locationMode: 'provider_travels',
  aiCanBook: true,
  aiCanQuote: false,
  payOnBooking: true,
  payOnCompletion: false,
  quoteRequired: false,
  freeCancellationHours: 48,
  refundPercent: 100,
  minAdvanceHours: 2,
  maxAdvanceDays: 60,
  providerRequired: true,
  sortOrder: 0,
}

function req(body: unknown) {
  return new NextRequest('http://localhost/api/business/services', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeAll(async () => {
  // Clean slate
  await prisma.businessService.deleteMany({
    where: { businessId: BIZ_ID, name: { contains: 'concurrency test' } },
  })
  vi.mocked(getServerSession).mockResolvedValue({
    user: { id: 'test-session', providerId: PROVIDER_ID },
  } as any)
})

afterAll(async () => {
  await prisma.businessService.deleteMany({
    where: { businessId: BIZ_ID, name: { contains: 'concurrency test' } },
  })
})

describe('service API concurrency', () => {
  it('1. five concurrent identical POSTs → all succeed, one record', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        servicesPOST(req(SVC)).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))
      )
    )
    const succeeded = results.filter(r => r.status === 201).length
    expect(succeeded).toBe(5)

    const count = await prisma.businessService.count({
      where: { businessId: BIZ_ID, name: 'concurrency test lesson' },
    })
    expect(count).toBe(1)
  })

  it('2. case-variant POST updates the existing record, no duplicate', async () => {
    const r = await servicesPOST(req({ ...SVC, name: 'CONCURRENCY TEST LESSON' }))
    expect(r.status).toBe(201)

    const count = await prisma.businessService.count({
      where: { businessId: BIZ_ID, name: 'concurrency test lesson' },
    })
    expect(count).toBe(1)
  })

  it('3. concurrent case-variant POSTs → no unhandled 500', async () => {
    const variants = ['Concurrency Test Lesson', 'CONCURRENCY TEST LESSON', 'concurrency test lesson', 'Concurrency Test Lesson', 'CONCURRENCY test LESSON']
    const results = await Promise.all(
      variants.map(name =>
        servicesPOST(req({ ...SVC, name, price: 80 })).then(async r => ({ status: r.status }))
      )
    )
    for (const r of results) {
      expect(r.status).not.toBe(500)
      expect([200, 201]).toContain(r.status)
    }

    const count = await prisma.businessService.count({
      where: { businessId: BIZ_ID, name: 'concurrency test lesson' },
    })
    expect(count).toBe(1)

    // Price should be the last-write-wins value
    const svc = await prisma.businessService.findFirst({
      where: { businessId: BIZ_ID, name: 'concurrency test lesson' },
    })
    expect(Number(svc?.price)).toBe(80)
  })

  it('4. existing service update persists price and fields', async () => {
    const r = await servicesPOST(req({ ...SVC, name: 'Concurrency Test Lesson', price: 95, duration: 90 }))
    expect(r.status).toBe(201)

    const svc = await prisma.businessService.findFirst({
      where: { businessId: BIZ_ID, name: 'concurrency test lesson' },
    })
    expect(Number(svc?.price)).toBe(95)
    expect(svc?.duration).toBe(90)
    const count = await prisma.businessService.count({
      where: { businessId: BIZ_ID, name: 'concurrency test lesson' },
    })
    expect(count).toBe(1)
  })
})
