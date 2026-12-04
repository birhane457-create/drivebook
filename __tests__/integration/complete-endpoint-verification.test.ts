/**
 * Manual booking completion endpoint — verification tests
 *
 * Covers the six review cases for POST /api/bookings/[id]/complete:
 *   1. SETTLED payment        → completion succeeds; hasConfirmedPaymentEvidence true
 *   2. Missing transaction    → completion succeeds; evidence false
 *   3. FAILED / REFUNDED tx   → completion succeeds; evidence false
 *   4. No permission          → 403; booking unchanged; BOOKING_COMPLETION_DENIED audit
 *   5. SETTLED, inside buffer → completion succeeds; evidence true (endpoint makes
 *                                no payable claim — buffer is the payout builder's rule)
 *   6. Offline booking        → completion succeeds; no platform payment evidence
 *
 * Plus guard tests: not-ended lesson (422), non-CONFIRMED status (422).
 *
 * Architecture: direct route-handler invocation (no live server).
 * Real Prisma + PostgreSQL. Mocked: session, ratelimit, notifications.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PrismaClient } from '@prisma/client'

// Test database client — created lazily after env is resolved by vitest
// The vi.hoisted block must not read process.env at declaration time;
// vitest injects TEST_DATABASE_URL into the config's env map which
// overwrites DATABASE_URL for the child process, so we read it inside
// the factory and let require('@prisma/client') pick up the env.
const { testPrisma } = vi.hoisted(() => {
  // DATABASE_URL is overridden to TEST_DATABASE_URL by vitest.config.ts
  // at this point the env is already set for this forked process.
  const { PrismaClient } = require('@prisma/client')
  return {
    testPrisma: new PrismaClient(),
  }
})

// ── Mocks (before route imports) ──────────────────────────────────────────────
vi.mock('next-auth/next', () => ({ getServerSession: vi.fn() }))
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))  // complete/route uses 'next-auth' not 'next-auth/next'
vi.mock('@/lib/ratelimit', () => ({
  bookingActionRateLimit: {},
  checkRateLimit: vi.fn().mockResolvedValue({ success: true, headers: {} }),
  getRateLimitIdentifier: vi.fn().mockReturnValue('test-id'),
}))
vi.mock('@/lib/services/notifications', () => ({
  notifyClientBookingConfirmed: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/prisma', () => ({ prisma: testPrisma }))

import { POST as completePOST } from '@/app/api/bookings/[id]/complete/route'
import { getServerSession } from 'next-auth'

// ── Helpers ────────────────────────────────────────────────────────────────────
const TS = Date.now()
const uid = (label: string) => `CMP_${label}_${TS}_${Math.random().toString(36).slice(2)}`

function makeRequest(body?: unknown): NextRequest {
  return new NextRequest('http://localhost/api/bookings/x/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : '{}',
  })
}

function mockInstructorSession(user: { id: string; email: string; providerId: string }) {
  vi.mocked(getServerSession).mockResolvedValue({
    user: { id: user.id, email: user.email, role: 'provider', providerId: user.providerId },
  } as any)
}
function mockAdminSession(user: { id: string; email: string }) {
  vi.mocked(getServerSession).mockResolvedValue({
    user: { id: user.id, email: user.email, role: 'ADMIN' },
  } as any)
}

async function seedInstructor(opts: {
  approvalStatus?: string
  subscriptionStatus?: string
  trialEndsAt?: Date | null
}) {
  const email = `${uid('inst')}@test.invalid`
  const user = await testPrisma.user.create({
    data: { email, name: 'Instructor', role: 'PROVIDER' },
  })
  const provider = await testPrisma.provider.create({
    data: {
      user: { connect: { id: user.id } },
      name: 'Instructor',
      phone: '0400000001',
      hourlyRate: 75,
      isActive: true,
      approvalStatus: opts.approvalStatus ?? 'APPROVED',
      subscriptionStatus: opts.subscriptionStatus ?? 'ACTIVE',
      subscriptionTier: 'BASIC',
      timezone: 'Australia/Perth',
      state: 'WA',
      trialEndsAt: opts.trialEndsAt ?? null,
    } as any,
  })
  return { user, provider }
}

async function seedClient() {
  const email = `${uid('client')}@test.invalid`
  const user = await testPrisma.user.create({
    data: { email, name: 'Client', role: 'CLIENT' },
  })
  const customer = await testPrisma.customer.create({
    data: {
      user: { connect: { id: user.id } },
      name: 'Client',
      email,
      phone: '0400000000',
    } as any,
  })
  return { user, customer }
}

/** Elapsed 1-hour lesson that ended 2 hours ago. */
async function seedElapsedBooking(providerId: string, customerId: string, source?: string) {
  const start = new Date(Date.now() - 3 * 60 * 60 * 1000)
  const end = new Date(Date.now() - 2 * 60 * 60 * 1000)
  return testPrisma.booking.create({
    data: {
      providerId,
      customerId,
      bookingType: 'LESSON',
      status: 'CONFIRMED',
      startTime: start,
      endTime: end,
      duration: 60,
      price: 75,
      createdBy: 'customer',
      ...(source ? { source } : {}),
    } as any,
  })
}

async function seedTransaction(
  booking: any, providerId: string, status: string,
) {
  return testPrisma.transaction.create({
    data: {
      bookingId: booking.id,
      providerId,
      type: 'BOOKING_PAYMENT',
      status,
      amount: 75,
      platformFee: 11.25,
      providerPayout: 63.75,
      commissionRate: 0.15,
      description: 'test',
    } as any,
  })
}

// ── Test suite ─────────────────────────────────────────────────────────────────
describe('POST /api/bookings/[id]/complete — review verification cases', () => {
  let good: Awaited<ReturnType<typeof seedInstructor>>
  let unapproved: Awaited<ReturnType<typeof seedInstructor>>
  let expiredTrial: Awaited<ReturnType<typeof seedInstructor>>
  let client: Awaited<ReturnType<typeof seedClient>>
  const createdBookingIds: string[] = []

  beforeAll(async () => {
    good = await seedInstructor({})
    unapproved = await seedInstructor({ approvalStatus: 'PENDING' })
    expiredTrial = await seedInstructor({ subscriptionStatus: 'TRIAL', trialEndsAt: new Date(Date.now() - 86400000) })
    client = await seedClient()
  })

  afterAll(async () => {
    await testPrisma.transaction.deleteMany({ where: { bookingId: { in: createdBookingIds } } })
    // AuditLog records are immutable (AUDIT-03 DB trigger) — cannot delete, leave as test artifacts
    await testPrisma.booking.deleteMany({ where: { id: { in: createdBookingIds } } })
    for (const inst of [good, unapproved, expiredTrial]) {
      await testPrisma.provider.deleteMany({ where: { userId: inst.user.id } })
      await testPrisma.user.deleteMany({ where: { id: inst.user.id } })
    }
    await testPrisma.customer.deleteMany({ where: { id: client.customer.id } })
    await testPrisma.user.deleteMany({ where: { id: client.user.id } })
    await testPrisma.$disconnect()
  })

  async function run(bookingId: string, who: 'instructor' | 'bad' | 'trial' | 'admin' = 'instructor') {
    if (who === 'instructor') {
      mockInstructorSession({ id: good.user.id, email: good.user.email, providerId: good.provider.id })
    } else if (who === 'bad') {
      mockInstructorSession({ id: unapproved.user.id, email: unapproved.user.email, providerId: unapproved.provider.id })
    } else if (who === 'trial') {
      mockInstructorSession({ id: expiredTrial.user.id, email: expiredTrial.user.email, providerId: expiredTrial.provider.id })
    } else {
      mockAdminSession({ id: good.user.id, email: good.user.email })
    }
    const res = await completePOST(makeRequest({}), { params: { id: bookingId } } as any)
    return { res, body: await res.json().catch(() => ({})) }
  }

  // ── Case 1: SETTLED payment ──────────────────────────────────────────────────
  it('1. SETTLED transaction: completion succeeds with confirmed evidence', async () => {
    const booking = await seedElapsedBooking(good.provider.id, client.customer.id)
    createdBookingIds.push(booking.id)
    await seedTransaction(booking, good.provider.id, 'SETTLED')

    const { res, body } = await run(booking.id)
    expect(res.status).toBe(200)
    expect(body.status).toBe('COMPLETED')
    expect(body.paymentEvidence.hasConfirmedPaymentEvidence).toBe(true)
    expect(body.paymentEvidence.transactionStatus).toBe('SETTLED')

    const db = await testPrisma.booking.findUnique({ where: { id: booking.id } })
    expect(db?.status).toBe('COMPLETED')
    expect(db?.checkOutTime).toBeTruthy()
  })

  // ── Case 2: missing transaction ──────────────────────────────────────────────
  it('2. Missing transaction: completion succeeds, evidence false', async () => {
    const booking = await seedElapsedBooking(good.provider.id, client.customer.id)
    createdBookingIds.push(booking.id)

    const { res, body } = await run(booking.id)
    expect(res.status).toBe(200)
    expect(body.status).toBe('COMPLETED')
    expect(body.paymentEvidence.hasConfirmedPaymentEvidence).toBe(false)
    expect(body.paymentEvidence.transactionStatus).toBeNull()
  })

  // ── Case 3: FAILED / REFUNDED transaction ────────────────────────────────────
  it('3a. REFUNDED transaction: completion succeeds, evidence false', async () => {
    const booking = await seedElapsedBooking(good.provider.id, client.customer.id)
    createdBookingIds.push(booking.id)
    await seedTransaction(booking, good.provider.id, 'REFUNDED')

    const { res, body } = await run(booking.id)
    expect(res.status).toBe(200)
    expect(body.paymentEvidence.hasConfirmedPaymentEvidence).toBe(false)
  })

  it('3b. FAILED transaction: completion succeeds, evidence false', async () => {
    const booking = await seedElapsedBooking(good.provider.id, client.customer.id)
    createdBookingIds.push(booking.id)
    await seedTransaction(booking, good.provider.id, 'FAILED')

    const { res, body } = await run(booking.id)
    expect(res.status).toBe(200)
    expect(body.paymentEvidence.hasConfirmedPaymentEvidence).toBe(false)
  })

  // ── Case 4: no permission (unapproved provider) ──────────────────────────────
  it('4. Unapproved instructor: 403, no completion, no checkOutTime, audit written', async () => {
    const booking = await seedElapsedBooking(unapproved.provider.id, client.customer.id)
    createdBookingIds.push(booking.id)

    const { res } = await run(booking.id, 'bad')
    expect(res.status).toBe(403)

    const db = await testPrisma.booking.findUnique({ where: { id: booking.id } })
    expect(db?.status).toBe('CONFIRMED')
    expect(db?.checkOutTime).toBeNull()

    const audit = await testPrisma.auditLog.findFirst({
      where: { targetId: booking.id, action: 'BOOKING_COMPLETION_DENIED', success: false },
    })
    expect(audit).toBeTruthy()
    expect((audit?.metadata as any)?.reason).toBe('BOOKING_ACTION_NOT_PERMITTED')
  })

  it('4b. Expired-trial instructor: 403 (canAct parity)', async () => {
    const booking = await seedElapsedBooking(expiredTrial.provider.id, client.customer.id)
    createdBookingIds.push(booking.id)

    const { res } = await run(booking.id, 'trial')
    expect(res.status).toBe(403)
    const db = await testPrisma.booking.findUnique({ where: { id: booking.id } })
    expect(db?.status).toBe('CONFIRMED')
  })

  // ── Case 5: SETTLED but inside payout buffer ────────────────────────────────
  it('5. SETTLED, recently completed: succeeds, evidence true; endpoint claims no payability', async () => {
    const booking = await seedElapsedBooking(good.provider.id, client.customer.id)
    createdBookingIds.push(booking.id)
    await seedTransaction(booking, good.provider.id, 'COMPLETED')

    const { res, body } = await run(booking.id)
    expect(res.status).toBe(200)
    expect(body.paymentEvidence.hasConfirmedPaymentEvidence).toBe(true)
    // checkOutTime is "now" → inside the payout buffer. The endpoint must NOT
    // claim the booking is payable — only that evidence exists.
    expect(body.message).toContain('payout run will apply its own')
  })

  // ── Case 6: offline booking ──────────────────────────────────────────────────
  it('6. Offline booking: completion succeeds, no platform payment evidence', async () => {
    const booking = await seedElapsedBooking(good.provider.id, client.customer.id, 'offline')
    createdBookingIds.push(booking.id)

    const { res, body } = await run(booking.id)
    expect(res.status).toBe(200)
    expect(body.status).toBe('COMPLETED')
    expect(body.paymentEvidence.hasConfirmedPaymentEvidence).toBe(false)
  })

  // ── Guard: lesson not ended ──────────────────────────────────────────────────
  it('Guard: future lesson rejected with 422', async () => {
    const booking = await testPrisma.booking.create({
      data: {
        providerId: good.provider.id,
        customerId: client.customer.id,
        bookingType: 'LESSON',
        status: 'CONFIRMED',
        startTime: new Date(Date.now() + 24 * 60 * 60 * 1000),
        endTime: new Date(Date.now() + 25 * 60 * 60 * 1000),
        duration: 60,
        price: 75,
        createdBy: 'customer',
      } as any,
    })
    createdBookingIds.push(booking.id)

    const { res } = await run(booking.id)
    expect(res.status).toBe(422)
  })

  // ── Guard: non-CONFIRMED status ──────────────────────────────────────────────
  it('Guard: NO_SHOW booking cannot be completed (422)', async () => {
    const booking = await seedElapsedBooking(good.provider.id, client.customer.id)
    createdBookingIds.push(booking.id)
    await testPrisma.booking.update({ where: { id: booking.id }, data: { status: 'NO_SHOW' } as any })

    const { res } = await run(booking.id)
    expect(res.status).toBe(422)
  })
})
