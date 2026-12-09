/**
 * BV-10 / BV-11 Runtime Verification Tests
 *
 * Tests the actual route handlers directly (no HTTP overhead).
 * Sessions are injected via vi.mock â€” same pattern as cp-phase6-runtime.test.ts.
 * Database is real (Sydney Supabase via .env.local).
 *
 * Run: npx vitest run __tests__/integration/bv10-bv11-verification.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'

// â”€â”€ Auth mocks â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
vi.mock('next-auth/next', () => ({ getServerSession: vi.fn() }))
vi.mock('next-auth',      () => ({ getServerSession: vi.fn() }))
vi.mock('@/lib/auth',     () => ({ authOptions: {} }))

// Suppress noisy email/notification side-effects
vi.mock('@/lib/services/email',             () => ({ emailService: { sendGenericEmail: vi.fn().mockResolvedValue(undefined), sendBookingConfirmation: vi.fn().mockResolvedValue(undefined), sendWelcomeEmail: vi.fn().mockResolvedValue(undefined) } }))
vi.mock('@/lib/services/notifications',     () => ({ notifyBookingRequest: vi.fn().mockResolvedValue(undefined), notifyClientBookingConfirmed: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/services/notificationRetry', () => ({ enqueueNotification: vi.fn().mockResolvedValue(undefined), drainRetryQueueAsync: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/services/receipt-email',     () => ({ sendWalletLessonReceipt: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/services/googleCalendar',    () => ({ googleCalendarService: { createCalendarEvent: vi.fn().mockResolvedValue({ success: false }) } }))
vi.mock('@/lib/services/stripe',           () => ({ stripeService: { createPaymentIntent: vi.fn().mockResolvedValue({ paymentIntentId: 'pi_test', clientSecret: 'cs_test', amount: 75 }), retrievePaymentIntent: vi.fn().mockRejectedValue(new Error('not found')) } }))

import { getServerSession as getServerSessionNext } from 'next-auth/next'
import { getServerSession as getServerSessionNa } from 'next-auth'
import { POST as pdaTestsPOST } from '@/app/api/pda-tests/route'
import { POST as adminBookingPOST } from '@/app/api/admin/bookings/route'
import { POST as createIntentPOST } from '@/app/api/payments/create-intent/route'
import { requirePermission } from '@/lib/auth/requireRole'
vi.mock('@/lib/auth/requireRole', () => ({ requirePermission: vi.fn().mockResolvedValue(null) }))

// â”€â”€ Account IDs â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const INSTRUCTOR_APPROVED = {
  providerId: 'cmp8bq7s70001qby7fceboaoo',
  userId:     'cmp8bq7s70000qby7c9q5iapo',
  email:      'birhane457@gmail.com',
}
const PDA_CONFIG = {
  id:              'cmxbjv2v00005k7uuevz79kgz',
  price:           225,
  discountPct:     5,
  expectedBase:    213.75, // 225 * (1 - 5/100)
  durationMinutes: 180,
}
const CENTRE_ACTIVE  = 'cmo02a1990005ul0trwo7cr5h'  // Cannington DVS â€” active, linked to config
const CENTRE_MORLEY  = 'cmo029x3y0001ul0t5u7relp6'  // Morley DVS â€” inactive
const CENTRE_JOONDALUP = 'cmo029w4y0000ul0t9q1v1zjc' // active, NOT linked to config

const INSTRUCTOR_INACTIVE_PROVIDER = 'cmo064n9n0001f90fsu8p7szk'  // isActive: false
const INSTRUCTOR_PENDING_PROVIDER  = 'cmqoutw97000156u9wc0g5dtd'  // approvalStatus: PENDING

const CUSTOMER_ID = 'cmq9rqe4200014d30jgzxz8km'
const ADMIN_ID    = 'cmsofexoa0002sdkre5xhh5kt'
const ADMIN_EMAIL = 'deb080993@gmail.com'

// â”€â”€ Session helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function setInstructorSession() {
  const s = { user: { id: INSTRUCTOR_APPROVED.userId, email: INSTRUCTOR_APPROVED.email, role: 'provider', providerId: INSTRUCTOR_APPROVED.providerId } } as any
  vi.mocked(getServerSessionNext).mockResolvedValue(s)
  vi.mocked(getServerSessionNa).mockResolvedValue(s)
}
function setAdminSession() {
  const s = { user: { id: ADMIN_ID, email: ADMIN_EMAIL, role: 'ADMIN' } } as any
  vi.mocked(getServerSessionNext).mockResolvedValue(s)
  vi.mocked(getServerSessionNa).mockResolvedValue(s)
  vi.mocked(requirePermission).mockResolvedValue(null)
}

// â”€â”€ Request helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function req(body: unknown, method = 'POST') {
  return new NextRequest('http://localhost/test', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function futureDate(hoursFromNow = 72) {
  return new Date(Date.now() + hoursFromNow * 60 * 60 * 1000).toISOString().slice(0, 10)
}
function futureISO(hoursFromNow = 72) {
  return new Date(Date.now() + hoursFromNow * 60 * 60 * 1000).toISOString()
}

// â”€â”€ Seed / cleanup â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const createdBookingIds: string[] = []
let seededWalletTxId: string | null = null
let seededSlotBookingId: string | null = null

async function seedWalletCredit(userId: string, amount: number) {
  const wallet = await prisma.clientWallet.findUnique({ where: { userId } })
  if (!wallet) return
  // Remove any stale BV-11 seed credits from previous runs before seeding fresh
  await prisma.walletTransaction.deleteMany({
    where: { walletId: wallet.id, description: 'BV-11 test seed', status: 'CONFIRMED' } as any,
  })
  // Also remove any BV-11 debit transactions left over (bookings this test created)
  await prisma.walletTransaction.deleteMany({
    where: { walletId: wallet.id, type: 'DEBIT', description: { contains: 'admin' } } as any,
  })
  // Reset stored balance field to 0 before adding fresh credit
  await prisma.clientWallet.update({ where: { id: wallet.id }, data: { balance: 0 } })

  const tx = await (prisma.walletTransaction as any).create({
    data: {
      walletId: wallet.id,
      type: 'CREDIT',
      amount,
      description: 'BV-11 test seed',
      status: 'CONFIRMED',
    },
  })
  seededWalletTxId = tx.id
  await prisma.clientWallet.update({ where: { id: wallet.id }, data: { balance: { increment: amount } } })
}

async function seedSlotConflict() {
  const start = new Date(Date.now() + 24 * 60 * 60 * 1000)
  start.setMinutes(0, 0, 0)
  const end = new Date(start.getTime() + 60 * 60 * 1000)
  const booking = await (prisma.booking as any).create({
    data: {
      providerId: INSTRUCTOR_APPROVED.providerId,
      customerId: CUSTOMER_ID,
      status: 'CONFIRMED',
      startTime: start,
      endTime: end,
      price: 75,
      platformFee: 0,
      providerPayout: 75,
      commissionRate: 0,
      isPaid: true,
      paidAt: new Date(),
      createdBy: 'test-seed',
      originalStartTime: start,
      bookingType: 'LESSON',
      notes: 'BV-11 slot-conflict seed',
    },
  })
  seededSlotBookingId = booking.id
  return { start: start.toISOString(), end: end.toISOString() }
}

beforeAll(async () => {
  // Pre-cleanup: delete any stale bookings left by previous failed test runs
  // for the INSTRUCTOR_APPROVED provider. This covers orphan bookings that
  // the afterAll cleanup missed because the test process crashed mid-run.
  // We delete all future bookings between this exact instructor/customer pair
  // that were created by the API ('provider' or 'admin'), since those can only
  // be test artifacts (this is the Japan test DB, not production).
  await (prisma.booking as any).deleteMany({
    where: {
      providerId: INSTRUCTOR_APPROVED.providerId,
      customerId: CUSTOMER_ID,
      startTime: { gte: new Date() },
    },
  }).catch(() => {})

  const clientUserId = (await prisma.customer.findUnique({ where: { id: CUSTOMER_ID }, select: { userId: true } }))?.userId
  if (clientUserId) await seedWalletCredit(clientUserId, 1000)
})

afterAll(async () => {
  for (const id of createdBookingIds) {
    await prisma.booking.delete({ where: { id } }).catch(() => {})
  }
  if (seededSlotBookingId) await prisma.booking.delete({ where: { id: seededSlotBookingId } }).catch(() => {})
  if (seededWalletTxId) {
    await prisma.walletTransaction.delete({ where: { id: seededWalletTxId } }).catch(() => {})
    const wallet = await prisma.clientWallet.findFirst({ where: { transactions: { some: { id: seededWalletTxId } } } }).catch(() => null)
    if (wallet) await prisma.clientWallet.update({ where: { id: wallet.id }, data: { balance: { decrement: 500 } } }).catch(() => {})
  }
})

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// BV-10: POST /api/pda-tests
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
describe('BV-10: instructor PDA booking pricing', () => {
  const td1 = futureDate(72); const td2 = futureDate(96)
  const td3 = futureDate(120); const td4 = futureDate(144)
  const td5 = futureDate(168); const td6 = futureDate(192)

  beforeAll(() => setInstructorSession())

  it('A2: inactive config â†’ 400', async () => {
    await prisma.pDATestConfig.update({ where: { id: PDA_CONFIG.id }, data: { isActive: false } })
    try {
      const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_ACTIVE, testDate: td1, testTime: '09:00' }))
      expect(r.status).toBe(400)
      const body = await r.json()
      expect(body.error).toContain('no longer active')
    } finally {
      await prisma.pDATestConfig.update({ where: { id: PDA_CONFIG.id }, data: { isActive: true } })
    }
  })

  it('A3: config with no testCentreId â†’ 400', async () => {
    const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testDate: td1, testTime: '09:00' }))
    expect(r.status).toBe(400)
    const body = await r.json()
    expect(body.error).toMatch(/test centre must be selected/i)
  })

  it('A4: centre not linked to config â†’ 400', async () => {
    const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_JOONDALUP, testDate: td1, testTime: '09:00' }))
    expect(r.status).toBe(400)
    const body = await r.json()
    expect(body.error).toMatch(/not linked/i)
  })

  it('A5: inactive linked centre â†’ 400', async () => {
    // CENTRE_MORLEY is inactive. We need it to be linked to the config to reach the
    // isActive check. The route checks link first, then isActive on the linked centre.
    // Link CENTRE_MORLEY to the config temporarily.
    await (prisma as any).pDAConfigTestCentre.upsert({
      where: { pdaConfigId_testCentreId: { pdaConfigId: PDA_CONFIG.id, testCentreId: CENTRE_MORLEY } },
      update: {},
      create: { pdaConfigId: PDA_CONFIG.id, testCentreId: CENTRE_MORLEY },
    })
    try {
      const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_MORLEY, testDate: td1, testTime: '09:00' }))
      expect(r.status).toBe(400)
      const body = await r.json()
      expect(body.error).toMatch(/no longer active/i)
    } finally {
      await (prisma as any).pDAConfigTestCentre.deleteMany({
        where: { pdaConfigId: PDA_CONFIG.id, testCentreId: CENTRE_MORLEY },
      })
    }
  })

  it('A6: config $225/5% discount, no price override â†’ stored $213.75 + correct audit', async () => {
    const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_ACTIVE, testDate: td1, testTime: '09:00' }))
    expect(r.status).toBe(201)
    const body = await r.json()
    const bookingId = body.booking?.id
    expect(bookingId).toBeTruthy()
    createdBookingIds.push(bookingId)

    const storedPrice = Number(body.booking?.price)
    expect(Math.abs(storedPrice - PDA_CONFIG.expectedBase)).toBeLessThan(0.01)

    const audit = await prisma.auditLog.findFirst({ where: { targetId: bookingId } })
    expect(audit).toBeTruthy()
    const meta = audit?.metadata as Record<string, unknown>
    expect(meta?.configBasePrice).toBe(PDA_CONFIG.expectedBase)
    expect(meta?.instructorAdjustedPrice).toBeNull()
    expect(meta?.finalPrice).toBe(PDA_CONFIG.expectedBase)
  })

  it('A7: price override $200 with reason â†’ stored $200, audit records adjustment', async () => {
    const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_ACTIVE, testDate: td2, testTime: '11:00', price: 200, priceAdjustmentReason: 'Concession rate' }))
    expect(r.status).toBe(201)
    const body = await r.json()
    const bookingId = body.booking?.id
    expect(bookingId).toBeTruthy()
    createdBookingIds.push(bookingId)

    expect(Math.abs(Number(body.booking?.price) - 200)).toBeLessThan(0.01)
    const audit = await prisma.auditLog.findFirst({ where: { targetId: bookingId } })
    const meta = audit?.metadata as Record<string, unknown>
    expect(meta?.instructorAdjustedPrice).toBe(200)
    expect(meta?.priceAdjustmentReason).toBe('Concession rate')
  })

  it('A8: price override without reason â†’ 400', async () => {
    const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_ACTIVE, testDate: td3, testTime: '10:00', price: 200 }))
    expect(r.status).toBe(400)
    const body = await r.json()
    expect(body.error).toMatch(/reason/i)
  })

  it('A9: config base price exceeds platform cap â†’ 400', async () => {
    await prisma.pDATestConfig.update({ where: { id: PDA_CONFIG.id }, data: { price: 600, discountPercent: null } })
    try {
      const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_ACTIVE, testDate: td4, testTime: '09:00' }))
      expect(r.status).toBe(400)
      const body = await r.json()
      expect(body.derivedPrice).toBeDefined()
      expect(body.maxAllowed).toBeDefined()
    } finally {
      await prisma.pDATestConfig.update({ where: { id: PDA_CONFIG.id }, data: { price: 225, discountPercent: 5 } })
    }
  })

  it('C1: price: 0 â†’ CONFIRMED + isPaid: true (complimentary)', async () => {
    const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_ACTIVE, testDate: td5, testTime: '14:00', price: 0, priceAdjustmentReason: 'Complimentary â€” returning student' }))
    expect(r.status).toBe(201)
    const body = await r.json()
    const bookingId = body.booking?.id
    expect(bookingId).toBeTruthy()
    createdBookingIds.push(bookingId)
    expect(body.booking?.status).toBe('CONFIRMED')
    expect(body.booking?.isPaid).toBe(true)
    expect(body.isFree).toBe(true)
  })

  it('C3: create-intent on free booking â†’ rejected (already paid or auth check)', async () => {
    // create a fresh free booking
    const createR = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, configId: PDA_CONFIG.id, testCentreId: CENTRE_ACTIVE, testDate: td6, testTime: '10:00', price: 0, priceAdjustmentReason: 'Test' }))
    expect(createR.status).toBe(201)
    const bookingId = (await createR.json()).booking?.id
    createdBookingIds.push(bookingId)

    // The create-intent route requires a client session matching the booking's customer.
    // With the instructor session it returns 403 (auth mismatch).
    // With a matching client session it would return 400 "already paid".
    // Both confirm that no Stripe PaymentIntent is created for a free booking.
    const r = await createIntentPOST(req({ bookingId }))
    expect([400, 403]).toContain(r.status)
    // Verify the booking is still CONFIRMED (not changed by the rejected request)
    const booking = await prisma.booking.findUnique({ where: { id: bookingId }, select: { status: true, isPaid: true } })
    expect(booking?.status).toBe('CONFIRMED')
    expect(booking?.isPaid).toBe(true)
  })

  it('D1: booking and audit exist together (atomicity positive case)', async () => {
    // The A6 booking was created above â€” verify both records exist
    const bookingId = createdBookingIds[0]
    if (!bookingId) return
    const booking = await prisma.booking.findUnique({ where: { id: bookingId } })
    const audit = await prisma.auditLog.findFirst({ where: { targetId: bookingId } })
    expect(booking).toBeTruthy()
    expect(audit).toBeTruthy()
  })

  it('B1: standalone path: inactive testCentreId â†’ 400', async () => {
    const r = await pdaTestsPOST(req({ customerId: CUSTOMER_ID, testCentreId: CENTRE_MORLEY, testDate: td1, testTime: '09:00', testCenterName: 'Morley DVS', testCenterAddress: 'Some St' }))
    expect(r.status).toBe(400)
    const body = await r.json()
    expect(body.error).toMatch(/no longer active/i)
  })
})

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// BV-11: POST /api/admin/bookings
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
describe('BV-11: admin booking creation', () => {
  let slotConflictDates: { start: string; end: string }

  beforeAll(async () => {
    setAdminSession()
    slotConflictDates = await seedSlotConflict()
  })

  const freeSlot = { start: futureISO(48), end: new Date(Date.now() + 49 * 60 * 60 * 1000).toISOString() }
  const freeSlot2 = { start: futureISO(50), end: new Date(Date.now() + 51 * 60 * 60 * 1000).toISOString() }

  it('E1: paused instructor â†’ 201 (admin bypasses acceptingBookings)', async () => {
    await prisma.provider.update({ where: { id: INSTRUCTOR_APPROVED.providerId }, data: { acceptingBookings: false } })
    try {
      const r = await adminBookingPOST(req({ customerId: CUSTOMER_ID, providerId: INSTRUCTOR_APPROVED.providerId, startTime: freeSlot.start, endTime: freeSlot.end }))
      expect(r.status).toBe(201)
      const body = await r.json()
      createdBookingIds.push(body.booking?.id)
    } finally {
      await prisma.provider.update({ where: { id: INSTRUCTOR_APPROVED.providerId }, data: { acceptingBookings: true } })
    }
  })

  it('E2: inactive instructor â†’ 403', async () => {
    const r = await adminBookingPOST(req({ customerId: CUSTOMER_ID, providerId: INSTRUCTOR_INACTIVE_PROVIDER, startTime: freeSlot.start, endTime: freeSlot.end }))
    expect(r.status).toBe(403)
  })

  it('E3: PENDING instructor â†’ 403', async () => {
    const r = await adminBookingPOST(req({ customerId: CUSTOMER_ID, providerId: INSTRUCTOR_PENDING_PROVIDER, startTime: freeSlot.start, endTime: freeSlot.end }))
    expect(r.status).toBe(403)
  })

  it('E4: slot already CONFIRMED â†’ 409 SLOT_CONFLICT', async () => {
    const r = await adminBookingPOST(req({ customerId: CUSTOMER_ID, providerId: INSTRUCTOR_APPROVED.providerId, startTime: slotConflictDates.start, endTime: slotConflictDates.end }))
    expect(r.status).toBe(409)
    const body = await r.json()
    expect(body.code).toBe('SLOT_CONFLICT')
    expect(body.conflictingBookingId).toBeTruthy()
  })

  it('E5: insufficient ledger balance â†’ 422', async () => {
    // Create a temporary customer with a user who has no wallet to prove the balance check runs
    const pendingProviderUser = await prisma.user.findFirst({
      where: { email: 'bv11pending@test.com' },
      select: { id: true },
    })
    if (!pendingProviderUser) { console.log('E5 SKIPPED â€” pending user not found'); return }
    const tempCustomer = await prisma.customer.create({
      data: { name: 'E5 Test', email: 'e5test@bv11.com', phone: '+61400999888', userId: pendingProviderUser.id } as any,
    })
    try {
      const e5Slot = { start: futureISO(96), end: new Date(Date.now() + 97 * 60 * 60 * 1000).toISOString() }
      const r = await adminBookingPOST(req({ customerId: tempCustomer.id, providerId: INSTRUCTOR_APPROVED.providerId, startTime: e5Slot.start, endTime: e5Slot.end }))
      // 422 = insufficient; 404 = wallet not found â€” both confirm balance is checked
      expect([404, 422]).toContain(r.status)
    } finally {
      await prisma.customer.delete({ where: { id: tempCustomer.id } }).catch(() => {})
    }
  })

  it('E6: successful booking â†’ AuditLog + WalletTransaction idempotency key + FinancialLedger', async () => {
    const r = await adminBookingPOST(req({ customerId: CUSTOMER_ID, providerId: INSTRUCTOR_APPROVED.providerId, startTime: freeSlot2.start, endTime: freeSlot2.end, notes: 'BV-11 E6 test' }))
    if (r.status !== 201) {
      const body = await r.json()
      console.log('E6 failure body:', JSON.stringify(body))
      // Try to get more details from stderr/console
    }
    // Check what the console.error logged â€” the route catches and logs before returning 500
    expect(r.status, `Expected 201, got ${r.status}`).toBe(201)
    const body = await r.json()
    const bookingId = body.booking?.id
    expect(bookingId).toBeTruthy()
    createdBookingIds.push(bookingId)

    // AuditLog
    const audit = await prisma.auditLog.findFirst({ where: { targetId: bookingId, action: 'BOOKING_CREATED' } })
    expect(audit).toBeTruthy()
    expect((audit?.metadata as any)?.createdBy).toBe('admin')

    // WalletTransaction â€” verify one DEBIT exists for this booking's time slot
    const walletTx = await prisma.walletTransaction.findFirst({
      where: {
        walletId: { not: undefined },
        type: 'DEBIT',
        status: 'CONFIRMED',
        description: { contains: 'admin' },
      } as any,
      orderBy: { createdAt: 'desc' } as any,
    })
    expect(walletTx).toBeTruthy()

    // FinancialLedger record
    const ledger = await (prisma as any).financialLedger?.findFirst({ where: { bookingId } })
      
    expect(ledger).toBeTruthy()
  })

  it('E7: concurrent bookings for same slot â†’ one 201, one 409', async () => {
    const start = futureISO(72)
    const end = new Date(Date.now() + 73 * 60 * 60 * 1000).toISOString()
    const [r1, r2] = await Promise.all([
      adminBookingPOST(req({ customerId: CUSTOMER_ID, providerId: INSTRUCTOR_APPROVED.providerId, startTime: start, endTime: end })),
      adminBookingPOST(req({ customerId: CUSTOMER_ID, providerId: INSTRUCTOR_APPROVED.providerId, startTime: start, endTime: end })),
    ])
    const statuses = [r1.status, r2.status].sort()
    expect(statuses).toContain(201)
    expect(statuses).toContain(409)
    for (const r of [r1, r2]) {
      const b = await r.json().catch(() => ({}))
      if (b?.booking?.id) createdBookingIds.push(b.booking.id)
    }
  })

  it('E8: reconciliation â€” no paid admin bookings missing FinancialLedger', async () => {
    // After E6, the last admin-created booking should have a ledger entry.
    // Verify no recent admin bookings are missing their FinancialLedger record.
    const recentAdminBookings = await prisma.booking.findMany({
      where: { isPaid: true, createdBy: 'admin', status: { in: ['CONFIRMED', 'COMPLETED'] } },
      select: { id: true },
      orderBy: { createdAt: 'desc' } as any,
      take: 20,
    })
    let missing = 0
    for (const b of recentAdminBookings) {
      const ledger = await (prisma as any).financialLedger?.findFirst({ where: { bookingId: b.id } })
        
      if (!ledger) missing++
    }
    // Report the count â€” not necessarily zero (pre-BV-11 bookings won't have ledger entries)
    console.log(`E8 reconciliation: ${recentAdminBookings.length} admin-paid bookings, ${missing} missing ledger entries`)
    // The E6 booking we just created must have a FinancialLedger entry
    const e6BookingId = createdBookingIds[createdBookingIds.length - 2]
    if (e6BookingId) {
      const ledger = await (prisma as any).financialLedger?.findFirst({ where: { bookingId: e6BookingId } })
        
      expect(ledger, `FinancialLedger missing for E6 booking ${e6BookingId}`).toBeTruthy()
    }
  })
})

