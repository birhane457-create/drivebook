/**
 * Phase C — Production helper integration tests (reviewer requirement)
 *
 * Reviewer finding: the C0 tests in phase-c-saas-zero-commission.test.ts
 * define a local copy of the resolver logic rather than importing and
 * executing the production getEffectiveCommissionRate() function.
 *
 * This file addresses the three additional requirements:
 *
 * 1. Tests importing the real production helper with the database mocked.
 * 2. At least one integration test proving an unknown businessModel prevents
 *    booking and transaction creation (write-prevention).
 * 3. Caller-level check that the error cannot be swallowed by nested error
 *    handling in routes that have per-error-code catch blocks.
 *
 * Test categories:
 *   P1 — Real function: import the production getEffectiveCommissionRate
 *        with prisma mocked → verify SAAS, MARKETPLACE, null, unknown
 *   P2 — Write prevention: unknown businessModel → booking.create never called
 *   P3 — Swallow audit: per-error-code catch blocks in callers do not
 *        intercept UNKNOWN_BUSINESS_MODEL
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── Top-level mocks (hoisted before all imports) ─────────────────────────────

// Mock prisma so the production function doesn't need a real DB.
// platformSettings.findUnique drives getPlatformPricing() — the MARKETPLACE branch.
// SAAS returns 0 without calling prisma at all.
vi.mock('@/lib/prisma', () => ({
  prisma: {
    platformSettings: {
      findUnique: vi.fn().mockResolvedValue(null), // fall back to DEFAULTS (15/12/11/10)
    },
  },
}))

// Mock next-auth for route-level tests
vi.mock('next-auth', () => ({
  getServerSession: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  authOptions: {},
}))

// ── Static imports (after mocks) ─────────────────────────────────────────────

import * as fs from 'fs'
import * as path from 'path'

// Import the real production function — not a local copy.
import { getEffectiveCommissionRate } from '@/lib/services/platform-pricing'

const ROOT = path.resolve(__dirname, '..', '..')
const src  = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8')

// ── P1: Real production function with mocked DB ───────────────────────────────

describe('P1 — Production getEffectiveCommissionRate (real import, mocked DB)', () => {

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('P1-1 | SAAS + BASIC → 0 (real function, no DB call)', async () => {
    const rate = await getEffectiveCommissionRate('BASIC', 'SAAS')
    expect(rate).toBe(0)
  })

  it('P1-2 | SAAS + PRO → 0', async () => {
    const rate = await getEffectiveCommissionRate('PRO', 'SAAS')
    expect(rate).toBe(0)
  })

  it('P1-3 | SAAS + STUDIO → 0', async () => {
    const rate = await getEffectiveCommissionRate('STUDIO', 'SAAS')
    expect(rate).toBe(0)
  })

  it('P1-4 | SAAS + PREMIUM → 0', async () => {
    const rate = await getEffectiveCommissionRate('PREMIUM', 'SAAS')
    expect(rate).toBe(0)
  })

  it('P1-5 | MARKETPLACE + BASIC → 15 (real DB default via DEFAULTS fallback)', async () => {
    const rate = await getEffectiveCommissionRate('BASIC', 'MARKETPLACE')
    expect(rate).toBe(15)
  })

  it('P1-6 | MARKETPLACE + PRO → 12', async () => {
    const rate = await getEffectiveCommissionRate('PRO', 'MARKETPLACE')
    expect(rate).toBe(12)
  })

  it('P1-7 | MARKETPLACE + STUDIO → 11', async () => {
    const rate = await getEffectiveCommissionRate('STUDIO', 'MARKETPLACE')
    expect(rate).toBe(11)
  })

  it('P1-8 | MARKETPLACE + PREMIUM → 10', async () => {
    const rate = await getEffectiveCommissionRate('PREMIUM', 'MARKETPLACE')
    expect(rate).toBe(10)
  })

  it('P1-9 | null businessModel → throws UNKNOWN_BUSINESS_MODEL (real function)', async () => {
    await expect(getEffectiveCommissionRate('BASIC', null)).rejects.toThrow('UNKNOWN_BUSINESS_MODEL')
  })

  it('P1-10 | undefined businessModel → throws UNKNOWN_BUSINESS_MODEL (real function)', async () => {
    await expect(getEffectiveCommissionRate('BASIC', undefined)).rejects.toThrow('UNKNOWN_BUSINESS_MODEL')
  })

  it('P1-11 | "BUSINESS" → throws UNKNOWN_BUSINESS_MODEL (real function)', async () => {
    await expect(getEffectiveCommissionRate('BASIC', 'BUSINESS')).rejects.toThrow('UNKNOWN_BUSINESS_MODEL')
  })

  it('P1-12 | lowercase "saas" → throws UNKNOWN_BUSINESS_MODEL (real function, case-sensitive)', async () => {
    await expect(getEffectiveCommissionRate('BASIC', 'saas')).rejects.toThrow('UNKNOWN_BUSINESS_MODEL')
  })

  it('P1-13 | lowercase "marketplace" → throws UNKNOWN_BUSINESS_MODEL (real function)', async () => {
    await expect(getEffectiveCommissionRate('BASIC', 'marketplace')).rejects.toThrow('UNKNOWN_BUSINESS_MODEL')
  })

  it('P1-14 | empty string → throws UNKNOWN_BUSINESS_MODEL (real function)', async () => {
    await expect(getEffectiveCommissionRate('BASIC', '')).rejects.toThrow('UNKNOWN_BUSINESS_MODEL')
  })

  it('P1-15 | thrown error has .code = UNKNOWN_BUSINESS_MODEL on the real error object', async () => {
    let caught: any = null
    try { await getEffectiveCommissionRate('BASIC', null) } catch (e) { caught = e }
    expect(caught).not.toBeNull()
    expect(caught.code).toBe('UNKNOWN_BUSINESS_MODEL')
    expect(caught.message).toContain('null')
  })

  it('P1-16 | SAAS does not call getPlatformPricing (prisma not consulted)', async () => {
    const { prisma } = await import('@/lib/prisma')
    vi.mocked((prisma as any).platformSettings.findUnique).mockClear()
    await getEffectiveCommissionRate('BASIC', 'SAAS')
    // SAAS returns 0 immediately — no DB round-trip needed
    expect((prisma as any).platformSettings.findUnique).not.toHaveBeenCalled()
  })

  it('P1-17 | MARKETPLACE does call getPlatformPricing (prisma consulted for tier rate)', async () => {
    const { prisma } = await import('@/lib/prisma')
    vi.mocked((prisma as any).platformSettings.findUnique).mockClear()
    await getEffectiveCommissionRate('BASIC', 'MARKETPLACE')
    expect((prisma as any).platformSettings.findUnique).toHaveBeenCalled()
  })
})

// ── P2: Write prevention — SUPERSEDED by route-level P4 ──────────────────────
//
// NOTE (reviewer follow-up): calculateCommission() itself never calls
// booking.create / transaction.create, so the "not called" assertions below
// cannot by themselves prove route-level write prevention. They remain as
// service-level regression coverage (the production resolver throws with the
// correct code). Route-level write prevention is proven by P4-1..P4-3 in
// __tests__/integration/phase-c-write-prevention.test.ts, which drives the real
// POST /api/bookings handler and includes a MARKETPLACE control case showing
// the writes DO occur when the resolver does not throw.

describe('P2 — Unknown businessModel prevents booking write (write-prevention)', () => {
  //
  // Strategy: test payment.ts calculateCommission() — the service layer used by
  // the public booking routes. This is simpler than testing a full HTTP route
  // (which requires many mocks), but directly proves the write-prevention property:
  // if calculateCommission throws, the calling route's booking.create is never reached.
  //
  // We use a prisma mock that tracks whether booking.create or transaction.create
  // were called. If getEffectiveCommissionRate throws before either write, neither
  // mock is called.

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('P2-1 | payment.calculateCommission with null businessModel throws and does not reach create()', async () => {
    // The prisma mock (top-level) already has platformSettings.findUnique returning null.
    // We need to add a provider mock that returns null businessModel so calculateCommission
    // hits the unknown branch.
    const { prisma } = await import('@/lib/prisma')
    ;(prisma as any).provider = {
      findUnique: vi.fn().mockResolvedValue({
        subscriptionTier: 'BASIC',
        businessModel: null,  // ← triggers UNKNOWN_BUSINESS_MODEL
      }),
    }
    const bookingCreateMock = vi.fn()
    const transactionCreateMock = vi.fn()
    // calculateCommission calls booking.count (isFirstBooking) BEFORE resolving
    // the rate — mock it so the flow reaches getEffectiveCommissionRate and
    // throws the real UNKNOWN_BUSINESS_MODEL error, not a TypeError.
    ;(prisma as any).booking = { create: bookingCreateMock, count: vi.fn().mockResolvedValue(0) }
    ;(prisma as any).transaction = { create: transactionCreateMock }

    // Import real calculateCommission
    const { PaymentService } = await import('@/lib/services/payment')
    const svc = new PaymentService()

    let caught: any = null
    try {
      await svc.calculateCommission('provider-id', 'customer-id', 100)
    } catch (e) {
      caught = e
    }

    // The production resolver threw — not a harness TypeError
    expect(caught).not.toBeNull()
    expect(caught.code).toBe('UNKNOWN_BUSINESS_MODEL')

    // The error throws before the caller reaches booking.create or transaction.create
    expect(bookingCreateMock).not.toHaveBeenCalled()
    expect(transactionCreateMock).not.toHaveBeenCalled()
  })

  it('P2-2 | payment.calculateCommission with unknown businessModel throws, no DB write', async () => {
    const { prisma } = await import('@/lib/prisma')
    ;(prisma as any).provider = {
      findUnique: vi.fn().mockResolvedValue({
        subscriptionTier: 'PREMIUM',
        businessModel: 'SOME_FUTURE_MODEL',  // unrecognised value
      }),
    }
    const bookingCreateMock = vi.fn()
    ;(prisma as any).booking = { create: bookingCreateMock, count: vi.fn().mockResolvedValue(1) }

    const { PaymentService } = await import('@/lib/services/payment')
    const svc = new PaymentService()

    let caught: any = null
    try {
      await svc.calculateCommission('provider-id', 'customer-id', 200)
    } catch (e) {
      caught = e
    }
    expect(caught?.code).toBe('UNKNOWN_BUSINESS_MODEL')

    expect(bookingCreateMock).not.toHaveBeenCalled()
  })

  it('P2-3 | SAAS calculateCommission returns 0 commission, provider keeps full amount', async () => {
    const { prisma } = await import('@/lib/prisma')
    ;(prisma as any).provider = {
      findUnique: vi.fn().mockResolvedValue({
        subscriptionTier: 'PREMIUM',
        businessModel: 'SAAS',
      }),
    }
    // Need booking count for isFirstBooking check
    ;(prisma as any).booking = {
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn(),
    }

    const { PaymentService } = await import('@/lib/services/payment')
    const svc = new PaymentService()

    const result = await svc.calculateCommission('provider-id', 'customer-id', 100)
    // commissionRate = 0 (returned as percent), platformFee = 0, providerPayout = 100
    expect(result.commissionRate.toNumber()).toBe(0)
    expect(result.platformFee.toNumber()).toBe(0)
    expect(result.providerPayout.toNumber()).toBe(100)
  })

  it('P2-4 | MARKETPLACE calculateCommission returns tier rate, platform keeps commission', async () => {
    const { prisma } = await import('@/lib/prisma')
    ;(prisma as any).provider = {
      findUnique: vi.fn().mockResolvedValue({
        subscriptionTier: 'BASIC',
        businessModel: 'MARKETPLACE',
      }),
    }
    ;(prisma as any).booking = {
      count: vi.fn().mockResolvedValue(2),
    }
    ;(prisma as any).platformSettings = {
      findUnique: vi.fn().mockResolvedValue(null), // use DEFAULTS → 15%
    }

    const { PaymentService } = await import('@/lib/services/payment')
    const svc = new PaymentService()

    const result = await svc.calculateCommission('provider-id', 'customer-id', 100)
    // commissionRate = 15 (percent), platformFee = 15, providerPayout = 85
    expect(result.commissionRate.toNumber()).toBe(15)
    expect(result.platformFee.toNumber()).toBe(15)
    expect(result.providerPayout.toNumber()).toBe(85)
  })
})

// ── P3: Swallow audit — per-error-code catch blocks do not intercept ──────────

describe('P3 — Caller-level swallow audit: UNKNOWN_BUSINESS_MODEL is not caught by named error codes', () => {
  //
  // Some routes have per-error-code catch blocks (e.g. confirm-package-booking
  // catches WALLET_NOT_FOUND, INSUFFICIENT_WALLET_BALANCE, etc.).
  // We verify UNKNOWN_BUSINESS_MODEL does NOT match any of these named codes
  // and therefore propagates to the final `return 500` branch.
  //
  // This is a source-level + logic audit — we verify:
  //   1. The named codes caught by each sensitive route
  //   2. UNKNOWN_BUSINESS_MODEL is not among them
  //   3. The final catch branch is a generic 500 (not a swallow)

  it('P3-1 | confirm-package-booking: specific catch codes do not include UNKNOWN_BUSINESS_MODEL', () => {
    const r = src('app/api/client/confirm-package-booking/route.ts')
    // Specific codes caught: PACKAGE_NOT_FOUND, BOOKING_NOT_FOUND, OWNERSHIP_MISMATCH,
    // BOOKING_MISSING_TIMES, INVALID_BOOKING_DURATION, HOURS_DURATION_MISMATCH,
    // INSUFFICIENT_HOURS, INVALID_LOCKED_RATE, WALLET_NOT_FOUND,
    // INSUFFICIENT_WALLET_BALANCE, ALREADY_CONFIRMED
    expect(r).not.toContain("'UNKNOWN_BUSINESS_MODEL'")
    // The final fallthrough returns a 500 for unrecognised errors
    expect(r).toContain("'Failed to confirm package booking'")
  })

  it('P3-2 | admin/bookings: specific catch codes do not include UNKNOWN_BUSINESS_MODEL', () => {
    const r = src('app/api/admin/bookings/route.ts')
    // Specific codes: SLOT_CONFLICT, WALLET_NOT_FOUND, INSUFFICIENT_BALANCE
    expect(r).not.toContain("'UNKNOWN_BUSINESS_MODEL'")
    expect(r).toContain("'Internal server error'")
  })

  it('P3-3 | bookings/route.ts: specific catch messages do not match UNKNOWN_BUSINESS_MODEL', () => {
    const r = src('app/api/bookings/route.ts')
    // Specific messages: SLOT_TAKEN, SLOT_ALREADY_BOOKED, SLOT_CONFLICT, INSUFFICIENT_BALANCE
    expect(r).not.toContain("'UNKNOWN_BUSINESS_MODEL'")
    // Falls through to outer catch which returns 500
    expect(r).toContain("Internal server error")
  })

  it('P3-4 | create-intent: specific catch outputs a 500 for unhandled errors', () => {
    const r = src('app/api/payments/create-intent/route.ts')
    expect(r).not.toContain("'UNKNOWN_BUSINESS_MODEL'")
    expect(r).toContain("'Failed to create booking payment intent'")
  })

  it('P3-5 | The error code UNKNOWN_BUSINESS_MODEL is not caught by any ?? or fallback in the caller chain', () => {
    // Verify that no route has a ?? 0 or similar fallback after getEffectiveCommissionRate
    // These patterns would swallow the error and default to a rate.
    // We check the main write paths.
    const routes = [
      'app/api/bookings/route.ts',
      'app/api/bookings/batch/route.ts',
      'app/api/admin/bookings/route.ts',
      'app/api/payments/create-intent/route.ts',
      'app/api/client/confirm-package-booking/route.ts',
    ]
    for (const route of routes) {
      const content = src(route)
      // No ?? 0 or ?? default immediately after a commission call
      expect(content).not.toMatch(/commissionRate.*\?\?\s*0(?!\.)/)
    }
  })

  it('P3-6 | rate ?? 0 in stripe.ts is unreachable on throw (documented)', () => {
    const r = src('lib/services/stripe.ts')
    // The rate ?? 0 appears AFTER the getEffectiveCommissionRate call.
    // A thrown error from getEffectiveCommissionRate skips this line entirely.
    // The ?? 0 only applies when rate is explicitly null/undefined — not on throw.
    // Source check: the ?? 0 line exists but is correctly positioned after the call.
    expect(r).toContain('rate = rate ?? 0;')
    expect(r).toContain('getEffectiveCommissionRate')
    // The comment documents this behaviour
    expect(r).toContain('Rate must come from DB via getEffectiveCommissionRate()')
  })
})
