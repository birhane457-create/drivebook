/**
 * Phase C — Route-level write-prevention test (final reviewer requirement)
 *
 * Reviewer finding: the earlier P2 tests asserted that booking.create /
 * transaction.create mocks were untouched after PaymentService.calculateCommission()
 * threw — but calculateCommission() never calls those methods itself, so the
 * assertions were vacuous. Write prevention must be proven around an ACTUAL
 * booking-creation route.
 *
 * This file drives the real POST handler from app/api/bookings/route.ts with:
 *   - session, prisma, subscription, rate-limit, validation, and post-commit
 *     side-effect services mocked;
 *   - the REAL production getEffectiveCommissionRate() (only @/lib/prisma is
 *     mocked, so the throw comes from production code);
 *   - a full happy-path MARKETPLACE control case proving the harness reaches
 *     booking.create / transaction.create / walletTransaction.create when the
 *     resolver does NOT throw. That control defeats the vacuous-assertion
 *     objection: if the null/unknown cases show zero write calls while the
 *     MARKETPLACE case shows the writes, the difference is caused by the throw.
 *
 * Cases:
 *   P4-1  businessModel: null             -> HTTP 500, zero financial writes
 *   P4-2  businessModel: 'SOME_FUTURE_MODEL' (unknown) -> HTTP 500, zero writes
 *   P4-3  businessModel: 'MARKETPLACE' (control)      -> 2xx, writes DO occur
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── Top-level mocks (hoisted before imports) ─────────────────────────────────

vi.mock('next-auth', () => ({
  getServerSession: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ authOptions: {} }))

vi.mock('@/lib/middleware/subscriptionValidation', () => ({
  requireActiveSubscription: vi.fn().mockResolvedValue({ valid: true }),
  checkSubscriptionAccess: vi.fn().mockResolvedValue({ valid: true, readOnly: false }),
}))

vi.mock('@/lib/ratelimit', () => ({
  bookingRateLimit: {},
  checkRateLimit: vi.fn().mockResolvedValue({ success: true }),
  getRateLimitIdentifier: vi.fn().mockReturnValue('rl-test'),
}))

vi.mock('@/lib/config/platform-settings', () => ({
  getBookingSettings: vi.fn(() => ({ maxAdvanceDays: 365, minAdvanceHours: 0 })),
  getNotifChannels: vi.fn(() => ({ email: true, sms: false })),
}))

vi.mock('@/lib/booking/validateBookingSubmission', () => ({
  validateBookingSubmission: vi.fn().mockResolvedValue({ ok: true, warnings: [] }),
}))

vi.mock('@/lib/booking/checkBufferConflict', () => ({
  checkBufferConflict: vi.fn().mockResolvedValue(null),
}))

vi.mock('@/lib/services/wallet-helpers', () => ({
  getWalletBalance: vi.fn().mockResolvedValue({ balance: 1_000_000 }),
}))

vi.mock('@/lib/services/availability', () => ({
  invalidateAvailabilityCache: vi.fn(),
  availabilityService: { checkDoubleBooking: vi.fn().mockResolvedValue(false) },
}))

vi.mock('@/lib/services/audit', () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  writeAuditLogSafe: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/services/auditLogger', () => ({
  logBookingAction: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/services/ledger-operations', () => ({
  recordBookingPayment: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/services/notifications', () => ({
  notifyPaymentReceived: vi.fn().mockResolvedValue(undefined),
  notifyBookingRequest: vi.fn().mockResolvedValue(undefined),
  notifyClientBookingConfirmed: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/services/email', () => ({
  emailService: {
    sendGenericEmail: vi.fn().mockResolvedValue(undefined),
    sendBookingConfirmation: vi.fn().mockResolvedValue(undefined),
  },
}))

vi.mock('@/lib/services/sms', () => ({
  smsService: { sendSMS: vi.fn().mockResolvedValue(undefined) },
}))

vi.mock('@/lib/services/notificationRetry', () => ({
  enqueueNotification: vi.fn().mockResolvedValue(undefined),
  drainRetryQueueAsync: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/services/receipt-email', () => ({
  sendWalletLessonReceipt: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/services/googleCalendar', () => ({
  googleCalendarService: { createCalendarEvent: vi.fn().mockResolvedValue({ success: false }) },
}))

vi.mock('@/lib/services/alert-service', () => ({
  sendAlert: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/email/senders', () => ({
  getProviderBookingsSender: vi.fn().mockReturnValue('DriveBook Bookings <bookings@drivebook.com.au>'),
}))

// The prisma mock. platformSettings.findUnique -> null makes the REAL
// platform-pricing module fall back to its DEFAULTS (15/12/11/10, 3.6%).
// Every write method is a spy so we can assert call counts.
vi.mock('@/lib/prisma', () => {
  const bookingCreate = vi.fn()
  const transactionCreate = vi.fn()
  const walletTxCreate = vi.fn()
  const walletUpdate = vi.fn()
  const auditCreate = vi.fn()
  const bookingFindFirst = vi.fn().mockResolvedValue(null) // no slot conflict
  const bookingUpdate = vi.fn()
  const providerFindUnique = vi.fn()
  const customerFindFirst = vi.fn()
  const clientWalletFindUnique = vi.fn()
  const settingsFindUnique = vi.fn().mockResolvedValue(null)
  const prisma = {
    provider:  { findUnique: providerFindUnique },
    customer:  { findFirst: customerFindFirst },
    platformSettings: { findFirst: vi.fn().mockResolvedValue(null), findUnique: settingsFindUnique },
    booking:   { create: bookingCreate, findFirst: bookingFindFirst, findMany: vi.fn(), count: vi.fn().mockResolvedValue(0), update: bookingUpdate },
    transaction: { create: transactionCreate },
    walletTransaction: { create: walletTxCreate, aggregate: vi.fn(async (args: any) =>
      ({ _sum: { amount: args?.where?.type === 'DEBIT' ? 0 : 5_000 } })) },
    clientWallet: { update: walletUpdate, findUnique: clientWalletFindUnique },
    auditLog: { create: auditCreate },
    user: { findUnique: vi.fn().mockResolvedValue({ id: 'user-phase-c' }) },
    $transaction: vi.fn(async (cb: any) => cb(prisma)),
    __mocks: {
      bookingCreate, transactionCreate, walletTxCreate,
      walletUpdate, auditCreate, providerFindUnique, customerFindFirst,
      clientWalletFindUnique,
    },
  }
  return { prisma }
})

// ── Static imports (after mocks) ─────────────────────────────────────────────

import { POST as bookingsPost } from '@/app/api/bookings/route'
import { getServerSession } from 'next-auth'
import { prisma } from '@/lib/prisma'
import { NextRequest } from 'next/server'

const mocks = (prisma as any).__mocks as {
  bookingCreate: ReturnType<typeof vi.fn>
  transactionCreate: ReturnType<typeof vi.fn>
  walletTxCreate: ReturnType<typeof vi.fn>
  walletUpdate: ReturnType<typeof vi.fn>
  auditCreate: ReturnType<typeof vi.fn>
  providerFindUnique: ReturnType<typeof vi.fn>
  customerFindFirst: ReturnType<typeof vi.fn>
  clientWalletFindUnique: ReturnType<typeof vi.fn>
}

// ── Shared fixtures ───────────────────────────────────────────────────────────

const PROVIDER_ID = 'provider-phase-c'
const CLIENT_ID = 'client-phase-c'
const USER_ID = 'user-phase-c'

function makeProvider(businessModel: string | null) {
  return {
    id: PROVIDER_ID,
    name: 'Phase C Provider',
    approvalStatus: 'APPROVED',
    isActive: true,
    subscriptionStatus: 'ACTIVE',
    subscriptionTier: 'BASIC',
    syncGoogleCalendar: false,
    businessName: null,
    businessModel,              // ← the variable under test
    paymentMode: 'PLATFORM',    // saas-gate passes for MARKETPLACE/null alike
    hourlyRate: 60,
    timezone: 'Australia/Perth',
    state: 'WA',
    bookingBufferMinutes: 0,
    enableTravelTime: false,
    travelTimeMinutes: 0,
    userId: 'provider-user-1',
  }
}

const CLIENT = {
  id: CLIENT_ID,
  name: 'Phase C Client',
  phone: '+61400000000',
  status: 'ACTIVE',
  userId: USER_ID,
  user: { email: 'client@example.com' },
  defaultPickupAddress: null,
  defaultPickupLat: null,
  defaultPickupLng: null,
}

function validRequestBody() {
  const start = new Date(Date.now() + 24 * 60 * 60 * 1000) // tomorrow
  const end = new Date(start.getTime() + 60 * 60 * 1000)  // 1h lesson
  return {
    customerId: CLIENT_ID,
    startTime: start.toISOString(),
    endTime: end.toISOString(),
    bookingType: 'LESSON',
    pickupAddress: '125 St Georges Terrace, Perth',
    notes: 'phase-c write-prevention test',
  }
}

function makeRequest(body: unknown) {
  return new NextRequest('http://localhost:3000/api/bookings', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  }) as any
}

async function driveRoute(businessModel: string | null) {
  vi.mocked(getServerSession).mockResolvedValue({
    user: { id: USER_ID, providerId: PROVIDER_ID, role: 'INSTRUCTOR', email: 'prov@example.com' },
  } as any)

  mocks.providerFindUnique.mockReset()
  mocks.providerFindUnique.mockResolvedValue(makeProvider(businessModel) as any)

  mocks.customerFindFirst.mockReset()
  mocks.customerFindFirst.mockResolvedValue(CLIENT as any)

  mocks.bookingCreate.mockReset()
  mocks.transactionCreate.mockReset()
  mocks.walletTxCreate.mockReset()
  mocks.walletUpdate.mockReset()
  mocks.auditCreate.mockReset()
  mocks.clientWalletFindUnique.mockReset()
  // Funded wallet so the CONTROL case reaches the confirmed-booking write path:
  // the route re-reads the wallet inside the transaction and aggregates
  // CONFIRMED transactions for the authoritative balance.
  mocks.clientWalletFindUnique.mockResolvedValue({
    id: 'wallet-phase-c',
    userId: USER_ID,
    balance: 5_000,
    transactions: [
      { type: 'CREDIT', status: 'CONFIRMED', amount: 5_000, expiresAt: null },
    ],
  } as any)
  mocks.bookingCreate.mockResolvedValue({
    id: 'booking-phase-c',
    price: 60,
    platformFee: 2.16,
    providerPayout: 51,
    commissionRate: 0.15,
    startTime: new Date(Date.now() + 24 * 60 * 60 * 1000),
    endTime: new Date(Date.now() + 25 * 60 * 60 * 1000),
    customer: { name: CLIENT.name, phone: CLIENT.phone, email: CLIENT.user.email, userId: USER_ID },
    provider: { ...makeProvider(businessModel), user: { email: 'prov@example.com' } },
  } as any)
  mocks.transactionCreate.mockResolvedValue({ id: 'tx-phase-c' } as any)
  mocks.walletTxCreate.mockResolvedValue({ id: 'wtx-phase-c' } as any)

  const res = await bookingsPost(makeRequest(validRequestBody()))
  return res
}

// ── P4: Route-level write prevention ──────────────────────────────────────────

describe('P4 — POST /api/bookings write prevention on invalid businessModel', () => {

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('P4-1 | businessModel null -> HTTP 500 and zero financial writes', async () => {
    const res = await driveRoute(null)

    // The production resolver threw UNKNOWN_BUSINESS_MODEL; the route's outer
    // catch converted it to a 500. No booking exists.
    expect(res.status).toBe(500)

    expect(mocks.bookingCreate).not.toHaveBeenCalled()
    expect(mocks.transactionCreate).not.toHaveBeenCalled()
    expect(mocks.walletTxCreate).not.toHaveBeenCalled()
    expect(mocks.walletUpdate).not.toHaveBeenCalled()
    // No audit/ledger financial side effects either
    expect(mocks.auditCreate).not.toHaveBeenCalled()
  })

  it('P4-2 | businessModel unknown value -> HTTP 500 and zero financial writes', async () => {
    const res = await driveRoute('SOME_FUTURE_MODEL')

    expect(res.status).toBe(500)

    expect(mocks.bookingCreate).not.toHaveBeenCalled()
    expect(mocks.transactionCreate).not.toHaveBeenCalled()
    expect(mocks.walletTxCreate).not.toHaveBeenCalled()
    expect(mocks.walletUpdate).not.toHaveBeenCalled()
    expect(mocks.auditCreate).not.toHaveBeenCalled()
  })

  it('P4-3 | MARKETPLACE control case -> 2xx and the financial writes DO occur', async () => {
    // This control proves the harness reaches the write path when the resolver
    // does not throw. Without it, the zero-call assertions above could pass
    // vacuously (e.g. if a mock short-circuited the route earlier).
    const res = await driveRoute('MARKETPLACE')

    expect([200, 201]).toContain(res.status)

    expect(mocks.bookingCreate).toHaveBeenCalledTimes(1)
    expect(mocks.transactionCreate).toHaveBeenCalledTimes(1)
    // Confirmed wallet-funded path writes the ledger debit
    expect(mocks.walletTxCreate).toHaveBeenCalledTimes(1)
    // Note: this route derives wallet balance from the ledger, so
    // clientWallet.update may legitimately be skipped — no assertion on it.
  })
})
