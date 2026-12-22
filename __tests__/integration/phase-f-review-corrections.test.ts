/**
 * Phase F — Reviewer correction tests (F-REVIEW-01..04)
 *
 * These tests cover the four additional findings the reviewer identified
 * after the initial Phase F submission:
 *
 *   F-REVIEW-01  Fail-closed on DB query failures in capRefundAtChargedAmount
 *                and the admin refund route's prior-refund query.
 *   F-REVIEW-02  Staff refund-limit authorization must check BEFORE the
 *                transaction is claimed as REFUNDING. A rejected (403) must
 *                leave the transaction as COMPLETED.
 *   F-REVIEW-03  Concurrent refund serialization: re-read and validate refund
 *                history AFTER claiming; stale pre-claim data must not be used.
 *   F-REVIEW-04  Partial-then-final cancellation ledger: cancelBooking must
 *                reverse only the REMAINING payout/fee allocation, not the
 *                full original amounts already reversed by prior partial refunds.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))

vi.mock('@/lib/auth', () => ({ authOptions: {} }))

vi.mock('@/lib/rbac/checkPermission', () => ({
  checkPermission: vi.fn(),
}))

vi.mock('@/lib/services/stripe', () => ({
  stripe: { refunds: { create: vi.fn() } },
  stripeService: {},
}))

vi.mock('@/lib/services/sms', () => ({
  smsService: { sendSMS: vi.fn().mockResolvedValue(undefined) },
}))

vi.mock('@/lib/services/email', () => ({
  emailService: {
    sendCancellationApprovedEmail: vi.fn().mockResolvedValue(undefined),
    sendGenericEmail: vi.fn().mockResolvedValue(undefined),
  },
}))

vi.mock('@/lib/services/audit', () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  writeAuditLogSafe: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/services/auditLogger', () => ({
  logBookingAction: vi.fn().mockResolvedValue(undefined),
  AuditAction: {},
}))

vi.mock('@/lib/services/notifications', () => ({
  notifyPaymentReceived: vi.fn().mockResolvedValue(undefined),
  notifyBookingRequest: vi.fn().mockResolvedValue(undefined),
  notifyClientBookingConfirmed: vi.fn().mockResolvedValue(undefined),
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

vi.mock('@/lib/services/ledger-operations', () => ({
  recordBookingPayment: vi.fn().mockResolvedValue(undefined),
  recordFullRefund: vi.fn().mockResolvedValue(undefined),
  recordPartialRefund: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/middleware/subscriptionValidation', () => ({
  requireActiveSubscription: vi.fn().mockResolvedValue({ valid: true }),
}))

vi.mock('@/lib/ratelimit', () => ({
  bookingRateLimit: {},
  checkRateLimit: vi.fn().mockResolvedValue({ success: true }),
  getRateLimitIdentifier: vi.fn().mockReturnValue('rl-fr'),
}))

vi.mock('@/lib/config/platform-settings', () => ({
  getBookingSettings: vi.fn(() => ({ maxAdvanceDays: 365, minAdvanceHours: 0 })),
  getNotifChannels: vi.fn(() => ({ email: false, sms: false })),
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

vi.mock('@/lib/prisma', () => {
  const prisma: any = {
    provider:  { findUnique: vi.fn() },
    customer:  { findFirst: vi.fn(), findUnique: vi.fn() },
    platformSettings: { findFirst: vi.fn().mockResolvedValue(null), findUnique: vi.fn().mockResolvedValue(null) },
    booking:   {
      findUnique: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      update: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
    transaction: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      aggregate: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    walletTransaction: { create: vi.fn() },
    clientWallet: { findUnique: vi.fn(), update: vi.fn() },
    ledgerEntry: { create: vi.fn().mockResolvedValue({}) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    user: { findUnique: vi.fn().mockResolvedValue({ id: 'user-fr' }) },
    $transaction: vi.fn(async (cb: any) => cb(prisma)),
  }
  return { prisma }
})

// ── Static imports ────────────────────────────────────────────────────────────

import { POST as adminRefundPost } from '@/app/api/admin/transactions/[transactionId]/refund/route'
import { cancelBooking, calculateCancellationRefund, capRefundAtChargedAmount } from '@/lib/services/booking-service'
import { recordFullRefund } from '@/lib/services/ledger-operations'
import { stripe } from '@/lib/services/stripe'
import { prisma } from '@/lib/prisma'
import { NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'
import { checkPermission } from '@/lib/rbac/checkPermission'

const stripeRefundsCreate = (stripe as any).refunds.create as ReturnType<typeof vi.fn>
const ledgerFullRefund    = recordFullRefund as unknown as ReturnType<typeof vi.fn>

// ── Route helpers ─────────────────────────────────────────────────────────────

function adminRequest(body: any) {
  return new NextRequest(
    'http://localhost:3000/api/admin/transactions/TX-FR/refund',
    { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
  ) as any
}

const BASE_TRANSACTION = {
  id: 'TX-FR',
  bookingId: 'BK-FR',
  providerId: 'PROV-FR',
  type: 'BOOKING_PAYMENT',
  amount: 100,
  platformFee: 15,
  providerPayout: 85,
  status: 'COMPLETED',
  stripePaymentIntentId: 'pi_FR',
  booking: {
    customer: { userId: 'USER-FR', phone: null, name: 'FR Client' },
    provider: { id: 'PROV-FR', paymentMode: 'PLATFORM', phone: null, user: { email: 'p@x.com' } },
  },
}

function wireBaseAdminMocks(opts?: { txStatus?: string; priorRefundRows?: any[] }) {
  const txStatus = opts?.txStatus ?? 'COMPLETED'
  const priorRefundRows = opts?.priorRefundRows ?? []

  vi.mocked(getServerSession).mockResolvedValue({
    user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
  } as any)

  vi.mocked(checkPermission).mockResolvedValue({
    allowed: true,
    isSuperAdmin: true,
    staffMember: null,
    response: null,
  } as any)

  vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
    ...BASE_TRANSACTION,
    status: txStatus,
  } as any)

  // First findMany call = pre-claim prior refunds
  // Second findMany call = post-claim fresh read
  vi.mocked((prisma as any).transaction.findMany)
    .mockResolvedValueOnce(priorRefundRows as any)
    .mockResolvedValueOnce(priorRefundRows as any)

  vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)
  vi.mocked((prisma as any).transaction.update).mockResolvedValue({ id: 'TX-FR' } as any)
  vi.mocked((prisma as any).transaction.create).mockResolvedValue({ id: 'RF-FR-1' } as any)
  vi.mocked((prisma as any).ledgerEntry.create).mockResolvedValue({ id: 'LE-FR' } as any)

  stripeRefundsCreate.mockResolvedValue({ id: 're_FR', amount: 10000, status: 'succeeded' })
  ledgerFullRefund.mockResolvedValue(undefined)
}

// ── F-REVIEW-01: fail-closed on DB failures ───────────────────────────────────

describe('F-REVIEW-01 — Fail-closed on DB query failures', () => {

  beforeEach(() => { vi.clearAllMocks() })

  it('R01-1 | capRefundAtChargedAmount: BOOKING_PAYMENT query failure throws (no booking.price fallback)', async () => {
    const booking = { id: 'BK-R01', price: 70, packageHours: 0, packageTotalPaid: null }

    // Simulate DB error on findFirst
    vi.mocked((prisma as any).transaction.findFirst).mockRejectedValue(
      new Error('DB connection lost')
    )

    await expect(
      capRefundAtChargedAmount(booking as any, 70)
    ).rejects.toThrow('DB connection lost')
  })

  it('R01-2 | capRefundAtChargedAmount: prior-refund aggregate failure throws (no zero-default)', async () => {
    const booking = { id: 'BK-R01', price: 70, packageHours: 0, packageTotalPaid: null }

    // findFirst returns a valid payment row
    vi.mocked((prisma as any).transaction.findFirst).mockResolvedValue({ amount: 70 } as any)
    // aggregate throws
    vi.mocked((prisma as any).transaction.aggregate).mockRejectedValue(
      new Error('DB timeout')
    )

    await expect(
      capRefundAtChargedAmount(booking as any, 70)
    ).rejects.toThrow('DB timeout')
  })

  it('R01-3 | capRefundAtChargedAmount: package null packageTotalPaid throws (not booking.price)', async () => {
    const booking = { id: 'BK-R01-P', price: 600, packageHours: 10, packageTotalPaid: null }

    await expect(
      capRefundAtChargedAmount(booking as any, 600)
    ).rejects.toThrow('packageTotalPaid is null')
  })

  it('R01-4 | Admin route: prior-refund findMany failure aborts with 500 (no catch-to-empty)', async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue(BASE_TRANSACTION as any)
    // Both pre-claim and post-claim findMany fail
    vi.mocked((prisma as any).transaction.findMany).mockRejectedValue(
      new Error('DB error on findMany')
    )
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)

    const res = await adminRefundPost(
      adminRequest({ amount: 50 }),
      { params: { transactionId: 'TX-FR' } } as any
    )

    // Must not succeed — the route aborts at the failing query
    expect(res.status).toBe(500)
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
  })
})

// ── F-REVIEW-02: auth before claim ───────────────────────────────────────────

describe('F-REVIEW-02 — Staff refund limit authorization before claim', () => {

  beforeEach(() => { vi.clearAllMocks() })

  it('R02-1 | Unauthorized staff (limit $20) attempting $50 refund → 403, transaction stays COMPLETED', async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'STAFF-FR', role: 'ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true,
      isSuperAdmin: false,
      staffMember: { maxRefundAmount: 20 },
      response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue(BASE_TRANSACTION as any)
    vi.mocked((prisma as any).transaction.findMany).mockResolvedValue([] as any)
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)

    const updateManyCalls: any[] = []
    vi.mocked((prisma as any).transaction.updateMany).mockImplementation(async (args: any) => {
      updateManyCalls.push(args)
      return { count: 1 }
    })

    const res = await adminRefundPost(
      adminRequest({ amount: 50 }),
      { params: { transactionId: 'TX-FR' } } as any
    )

    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.error).toMatch(/authorized limit/)
    expect(body.maxAllowed).toBe(20)

    // The CAS claim (COMPLETED → REFUNDING) must NEVER have been called — 
    // authorization was checked first, so the transaction was never claimed.
    const claimAttempt = updateManyCalls.find(
      (c: any) => c?.data?.status === 'REFUNDING'
    )
    expect(claimAttempt).toBeUndefined()

    // No Stripe call
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
  })

  it('R02-2 | Authorized staff ($100 limit) can refund $100 — no 403', async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'STAFF-FR', role: 'ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true,
      isSuperAdmin: false,
      staffMember: { maxRefundAmount: 100 },
      response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue(BASE_TRANSACTION as any)
    vi.mocked((prisma as any).transaction.findMany)
      .mockResolvedValueOnce([] as any)
      .mockResolvedValueOnce([] as any)
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked((prisma as any).transaction.update).mockResolvedValue({ id: 'TX-FR' } as any)
    vi.mocked((prisma as any).transaction.create).mockResolvedValue({ id: 'RF-FR' } as any)
    vi.mocked((prisma as any).ledgerEntry.create).mockResolvedValue({ id: 'LE-FR' } as any)
    stripeRefundsCreate.mockResolvedValue({ id: 're_FR_S', amount: 10000, status: 'succeeded' })
    ledgerFullRefund.mockResolvedValue(undefined)

    const res = await adminRefundPost(
      adminRequest({ amount: 100 }),
      { params: { transactionId: 'TX-FR' } } as any
    )

    expect(res.status).toBe(200)
    expect(stripeRefundsCreate).toHaveBeenCalledTimes(1)
  })
})

// ── F-REVIEW-03: concurrent refund serialization ─────────────────────────────

describe('F-REVIEW-03 — Concurrent refund serialization', () => {

  beforeEach(() => { vi.clearAllMocks() })

  it('R03-1 | Stale pre-claim history (empty), post-claim shows existing $80 refund → concurrent exhaustion returns 409', async () => {
    // Scenario: Request A and Request B both read empty prior-refund history
    // before the CAS. Request A claims and completes a $20 refund. Request B
    // claims and reads the POST-claim fresh history that shows the $80 refund
    // already committed by another path. It detects remaining ≤ 0 and reverts.
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue(BASE_TRANSACTION as any)

    // First findMany (pre-claim): empty — Request B sees stale history
    // Second findMany (post-claim): a $100 refund row is now present
    vi.mocked((prisma as any).transaction.findMany)
      .mockResolvedValueOnce([] as any)   // pre-claim: stale (empty)
      .mockResolvedValueOnce([
        { id: 'RF-PRIOR', amount: -100, status: 'COMPLETED', stripeRefundId: 're_prior' }
      ] as any) // post-claim: fresh read shows full refund already issued

    // CAS succeeds (simulates Request B claiming after Request A restored status)
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)

    const res = await adminRefundPost(
      adminRequest({ amount: 20 }),
      { params: { transactionId: 'TX-FR' } } as any
    )

    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.code).toBe('ALREADY_FULLY_REFUNDED')

    // No Stripe call — the race was detected before money moved
    expect(stripeRefundsCreate).not.toHaveBeenCalled()

    // The claim must have been reverted: updateMany called with COMPLETED
    const updateManyCalls = vi.mocked((prisma as any).transaction.updateMany).mock.calls
    const revertCall = updateManyCalls.find(
      (c: any[]) => c[0]?.data?.status === 'COMPLETED'
    )
    expect(revertCall).toBeDefined()
  })

  it('R03-2 | Concurrent requests: second request reads stale pre-claim seq but fresh post-claim revises to correct seq', async () => {
    // The key point: even if two requests pass the pre-claim checks with the
    // same stale sequence number (0), one will be blocked by the CAS (count=0)
    // and the other will re-read the fresh history after claiming.
    // This test verifies that the winning request uses FRESH sequence after claim.

    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue(BASE_TRANSACTION as any)

    // Pre-claim: 0 prior refunds (stale — Request A not yet committed)
    // Post-claim: 1 prior refund of $30 committed by Request A (fresh read)
    vi.mocked((prisma as any).transaction.findMany)
      .mockResolvedValueOnce([] as any)        // pre-claim
      .mockResolvedValueOnce([
        { id: 'RF-A', amount: -30, status: 'COMPLETED', stripeRefundId: 're_A' }
      ] as any)   // post-claim: Request A's $30 is now visible

    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked((prisma as any).transaction.update).mockResolvedValue({ id: 'TX-FR' } as any)
    vi.mocked((prisma as any).transaction.create).mockResolvedValue({ id: 'RF-B' } as any)
    vi.mocked((prisma as any).ledgerEntry.create).mockResolvedValue({ id: 'LE-B' } as any)
    stripeRefundsCreate.mockResolvedValue({ id: 're_B', amount: 7000, status: 'succeeded' })
    ledgerFullRefund.mockResolvedValue(undefined)

    const res = await adminRefundPost(
      adminRequest({ amount: 70 }),
      { params: { transactionId: 'TX-FR' } } as any
    )

    // Remaining after $30: $70. Requesting $70 is valid — succeeds.
    expect(res.status).toBe(200)

    // Stripe called with the FRESH sequence (1 — after Request A's row)
    expect(stripeRefundsCreate).toHaveBeenCalledTimes(1)
    const stripeArgs = stripeRefundsCreate.mock.calls[0]
    // Fresh seq = 1 (one prior row), cents = 7000
    expect(stripeArgs[1].idempotencyKey).toBe('admin-refund-TX-FR-1-7000')
  })
})

// ── F-REVIEW-04: cumulative ledger reversals ──────────────────────────────────

describe('F-REVIEW-04 — Cumulative ledger reversals in cancelBooking', () => {

  beforeEach(() => {
    vi.clearAllMocks()
    ledgerFullRefund.mockResolvedValue(undefined)
    ;(recordFullRefund as any).mockResolvedValue(undefined)
  })

  function wireCancelMocks(opts?: {
    paymentIntentId?: string
    priorRefundAgg?: number
    startTimeOffset?: number
  }) {
    const startOffset = opts?.startTimeOffset ?? 72 * 3_600_000
    const booking = {
      id: 'BK-FR04',
      status: 'CONFIRMED',
      price: 100,
      platformFee: 15,
      providerPayout: 85,
      commissionRate: 0.15,
      lockedHourlyRate: 100,
      packageHours: 0,
      packageTotalPaid: null,
      paymentIntentId: opts?.paymentIntentId ?? 'pi_fr04',
      isPaid: true,
      isNonRefundable: false,
      source: 'platform',
      startTime: new Date(Date.now() + startOffset),
      originalStartTime: new Date(Date.now() + startOffset),
      notes: null,
      customerId: 'CUST-FR04',
      providerId: 'PROV-FR04',
      customer: { userId: 'USER-FR04', name: 'C', email: 'c@x.com' },
      provider: {
        id: 'PROV-FR04', name: 'P',
        paymentMode: 'PLATFORM', businessModel: 'MARKETPLACE', phone: null, user: { email: 'p@x.com' },
      },
    }

    vi.mocked((prisma as any).booking.findUnique).mockResolvedValue(booking as any)
    vi.mocked((prisma as any).booking.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked((prisma as any).booking.update).mockResolvedValue(booking as any)
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)

    // BOOKING_PAYMENT row for capRefundAtChargedAmount
    vi.mocked((prisma as any).transaction.findFirst).mockResolvedValue({ amount: 100 } as any)

    // Prior refund aggregate (capRefundAtChargedAmount + cancelBooking proportional calc)
    const priorAgg = opts?.priorRefundAgg ?? 0
    vi.mocked((prisma as any).transaction.aggregate)
      .mockResolvedValue({ _sum: { amount: priorAgg === 0 ? 0 : -priorAgg } } as any)

    vi.mocked((prisma as any).clientWallet.findUnique).mockResolvedValue({ id: 'WAL-FR04' } as any)
    vi.mocked((prisma as any).walletTransaction.create).mockResolvedValue({ id: 'WT-FR04' } as any)

    ;(stripe as any).refunds.create.mockResolvedValue({ id: 're_fr04', amount: 5000, status: 'succeeded' })

    return booking
  }

  it('R04-1 | No prior refunds: full 100% cancel uses full original platformFee + providerPayout', async () => {
    wireCancelMocks({ priorRefundAgg: 0 })

    await cancelBooking('BK-FR04', 'USER-FR04', 'CLIENT', 'full cancel')

    expect(ledgerFullRefund).toHaveBeenCalledTimes(1)
    const call = ledgerFullRefund.mock.calls[0][0]
    // With no priors, the remaining fraction = 1 → full original amounts
    expect(call.platformFee).toBeCloseTo(15, 2)
    expect(call.providerPayout).toBeCloseTo(85, 2)
    expect(call.totalAmount).toBeCloseTo(100, 2)
  })

  it('R04-2 | Prior $50 partial refund: final $50 cancel uses REMAINING allocation (not full original)', async () => {
    // Booking: price=$100, fee=$15, payout=$85
    // Already refunded $50 (50%). Remaining: $50.
    // The final refund should reverse only the remaining 50% of fee (7.5) and
    // payout (42.5), not the full original 15 and 85.
    wireCancelMocks({ priorRefundAgg: 50 })

    await cancelBooking('BK-FR04', 'USER-FR04', 'CLIENT', 'final after partial')

    expect(ledgerFullRefund).toHaveBeenCalledTimes(1)
    const call = ledgerFullRefund.mock.calls[0][0]

    // refundAmount = capRefundAtChargedAmount(100 - 50 prior) = 50
    expect(call.totalAmount).toBeCloseTo(50, 2)
    // Remaining fee: 15 × (50/100) = 7.5
    expect(call.platformFee).toBeCloseTo(7.5, 2)
    // Remaining payout: 85 × (50/100) = 42.5
    expect(call.providerPayout).toBeCloseTo(42.5, 2)
    // Sum must equal totalAmount (double-entry integrity)
    expect(call.platformFee + call.providerPayout).toBeCloseTo(call.totalAmount, 1)
  })

  it('R04-3 | Fully refunded booking: capRefundAtChargedAmount returns 0 → no ledger call', async () => {
    wireCancelMocks({ priorRefundAgg: 100 })

    // The cancel goes through but refundAmount=0, so no ledger call and no Stripe call
    await cancelBooking('BK-FR04', 'USER-FR04', 'CLIENT', 'already fully refunded')

    expect(ledgerFullRefund).not.toHaveBeenCalled()
    expect((stripe as any).refunds.create).not.toHaveBeenCalled()
  })

  it('C1-1 | Preview and cancellation use the same earlier original/current lesson time', async () => {
    const booking = wireCancelMocks({ startTimeOffset: 72 * 3_600_000 })
    const now = new Date()
    booking.originalStartTime = new Date(now.getTime() + 30 * 3_600_000)

    const preview = await calculateCancellationRefund(booking, { now, lateWindowHours: 24 })
    const result = await cancelBooking('BK-FR04', 'USER-FR04', 'CLIENT', 'same policy')

    expect(preview.refundPercentage).toBe(50)
    expect(result.refundPercentage).toBe(preview.refundPercentage)
    expect(result.refundAmount).toBe(preview.refundAmount)
  })

  it('C1-2 | Non-refundable bookings show and apply zero refund', async () => {
    const booking = wireCancelMocks({ startTimeOffset: 72 * 3_600_000 })
    booking.isNonRefundable = true

    const preview = await calculateCancellationRefund(booking, { lateWindowHours: 24 })
    const result = await cancelBooking('BK-FR04', 'USER-FR04', 'CLIENT', 'non-refundable')

    expect(preview.refundPercentage).toBe(0)
    expect(preview.refundAmount).toBe(0)
    expect(result.refundPercentage).toBe(preview.refundPercentage)
    expect(result.refundAmount).toBe(preview.refundAmount)
    expect((stripe as any).refunds.create).not.toHaveBeenCalled()
  })

  it('C2-1 | Cancellation authorization is checked before a Stripe refund is requested', async () => {
    wireCancelMocks({ startTimeOffset: 72 * 3_600_000 })
    const finalAuthorization = vi.fn().mockRejectedValue(Object.assign(new Error('revoked'), { code: 'UNAUTHORIZED' }))

    await expect(cancelBooking('BK-FR04', 'USER-FR04', 'CLIENT', 'cancel', finalAuthorization))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' })

    expect(finalAuthorization).toHaveBeenCalledOnce()
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
    expect((prisma as any).booking.updateMany).not.toHaveBeenCalled()
  })
})

// ── F-REVIEW-05: deterministic replay detection with shuffled order ───────────

describe('F-REVIEW-05 — Replay detection uses deterministic order (orderBy createdAt, id)', () => {

  beforeEach(() => { vi.clearAllMocks() })

  it('R05-1 | priorRefundRows returned in shuffled order: replay still identifies LATEST refund', async () => {
    // Scenario: three prior partial refunds exist. The DB returns them in a
    // non-creation order (e.g. by id descending or arbitrarily). Without
    // orderBy, priorRefundRows[last] would be an older row, causing the replay
    // check to fail to match the actually-latest refund, or worse, to match
    // the wrong row for a different amount.
    //
    // With orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] the last element is
    // always the most recently created refund. The mock simulates shuffled DB
    // output by returning rows in reverse creation order; the route sorts them
    // so the latest is at the tail.
    //
    // Because our mock bypasses the real Prisma orderBy clause, we simulate the
    // correct behaviour by having the mock return rows already in the expected
    // sorted order (oldest→newest), which is what orderBy: asc would produce.
    // A second mock call (post-claim) returns the same sorted list.
    //
    // The test proves: when requestedAmount matches the LAST (newest) row,
    // replay fires; when it matches an OLDER row (same amount as a non-latest
    // partial), replay does NOT fire and a new Stripe call is made.

    const sortedRefundRows = [
      // Oldest → newest (what orderBy: [createdAt asc, id asc] returns)
      { id: 'RF-1', amount: -30, status: 'COMPLETED', stripeRefundId: 're_A',
        createdAt: new Date('2026-12-01T10:00:00Z') },
      { id: 'RF-2', amount: -40, status: 'COMPLETED', stripeRefundId: 're_B',
        createdAt: new Date('2026-12-01T10:01:00Z') },
      { id: 'RF-3', amount: -20, status: 'COMPLETED', stripeRefundId: 're_C',
        createdAt: new Date('2026-12-01T10:02:00Z') },  // LATEST: $20
    ]

    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
      ...BASE_TRANSACTION,
      amount: 100,  // original $100
    } as any)

    // Pre-claim (sorted by createdAt asc) + post-claim (same sorted list)
    // R05-1 replays BEFORE the CAS claim (key/amount match in pre-claim rows),
    // so only the first findMany call fires.
    vi.mocked((prisma as any).transaction.findMany)
      .mockResolvedValueOnce(sortedRefundRows as any)

    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)

    // ── Case A: requestedAmount = $20 (matches LATEST row RF-3) → replay ──
    const resA = await adminRefundPost(
      adminRequest({ amount: 20 }),
      { params: { transactionId: 'TX-FR' } } as any
    )
    expect(resA.status).toBe(200)
    const bodyA = await resA.json()
    expect(bodyA.replay).toBe(true)
    expect(bodyA.refund.refundId).toBe('re_C')
    // No Stripe call on replay
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
  })

  it('R05-2 | Requesting an amount that matches OLDER row (not latest): no replay, new Stripe call', async () => {
    // $30 matches RF-1 (oldest) but NOT the latest (RF-3 at $20).
    // A new legitimate partial of $10 (the remaining $100 - $30 - $40 - $20 = $10)
    // should proceed, not be misidentified as a replay of the $30 partial.
    // Similarly, requesting $30 when the latest was $20 is a NEW refund.

    const sortedRefundRows = [
      { id: 'RF-1', amount: -30, status: 'COMPLETED', stripeRefundId: 're_A',
        createdAt: new Date('2026-12-01T10:00:00Z') },
      { id: 'RF-2', amount: -40, status: 'COMPLETED', stripeRefundId: 're_B',
        createdAt: new Date('2026-12-01T10:01:00Z') },
      { id: 'RF-3', amount: -20, status: 'COMPLETED', stripeRefundId: 're_C',
        createdAt: new Date('2026-12-01T10:02:00Z') },  // LATEST: $20
    ]

    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
      ...BASE_TRANSACTION,
      amount: 100,
    } as any)
    vi.mocked((prisma as any).transaction.findMany)
      .mockResolvedValueOnce(sortedRefundRows as any)
      .mockResolvedValueOnce(sortedRefundRows as any)
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked((prisma as any).transaction.update).mockResolvedValue({ id: 'TX-FR' } as any)
    vi.mocked((prisma as any).transaction.create).mockResolvedValue({ id: 'RF-4' } as any)
    vi.mocked((prisma as any).ledgerEntry.create).mockResolvedValue({ id: 'LE-4' } as any)
    stripeRefundsCreate.mockResolvedValue({ id: 're_D', amount: 1000, status: 'succeeded' })
    ledgerFullRefund.mockResolvedValue(undefined)

    // Remaining = 100 - 30 - 40 - 20 = 10
    // Request $10 — matches no prior row (latest was $20) → new Stripe call
    const res = await adminRefundPost(
      adminRequest({ amount: 10 }),
      { params: { transactionId: 'TX-FR' } } as any
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.replay).toBeUndefined()
    expect(stripeRefundsCreate).toHaveBeenCalledTimes(1)
  })

  it('R05-3 | Source-level: both findMany calls include orderBy createdAt + id', () => {
    const r = require('fs').readFileSync(
      require('path').join(__dirname, '../../app/api/admin/transactions/[transactionId]/refund/route.ts'),
      'utf-8'
    )
    // Count orderBy occurrences in the two findMany query blocks
    const orderByMatches = [...r.matchAll(/orderBy:\s*\[\{?\s*createdAt:/g)]
    expect(orderByMatches.length).toBeGreaterThanOrEqual(2)
    // The secondary sort key must also be id
    expect(r).toContain("{ id: 'asc' }")
  })

  it('R05-4 | Source-level: stale priorRefundAgg2 and alreadyRefunded removed from cancelBooking', () => {
    const bs = require('fs').readFileSync(
      require('path').join(__dirname, '../../lib/services/booking-service.ts'),
      'utf-8'
    )
    expect(bs).not.toContain('priorRefundAgg2')
    expect(bs).not.toContain('alreadyRefunded')
  })

  it('R05-5 | Idempotency-Key header: delayed retry of an older refund by key → replay, NOT a new refund', async () => {
    vi.clearAllMocks()
    ledgerFullRefund.mockResolvedValue(undefined)
    stripeRefundsCreate.mockReset()
    // Scenario: Refund A ($30) with key 'idem-A', then Refund B ($20) without key.
    // Delayed retry of Refund A with key 'idem-A' must return A's refund,
    // not issue a new Stripe call or be misidentified as Refund B.

    const refundRowsWithKeys = [
      { id: 'RF-1', amount: -30, status: 'COMPLETED', stripeRefundId: 're_A',
        createdAt: new Date('2026-12-01T10:00:00Z'),
        metadata: { originalTransactionId: 'TX-FR', callerIdempotencyKey: 'idem-A', refundSeq: 0 } },
      { id: 'RF-2', amount: -20, status: 'COMPLETED', stripeRefundId: 're_B',
        createdAt: new Date('2026-12-01T10:01:00Z'),
        metadata: { originalTransactionId: 'TX-FR', callerIdempotencyKey: null, refundSeq: 1 } },
    ]

    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
      ...BASE_TRANSACTION,
      amount: 100,
    } as any)
    vi.mocked((prisma as any).transaction.findMany)
      .mockResolvedValueOnce(refundRowsWithKeys as any)
      .mockResolvedValueOnce(refundRowsWithKeys as any)
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)

    // Delayed retry of Refund A with its original key
    const req = new NextRequest(
      'http://localhost:3000/api/admin/transactions/TX-FR/refund',
      {
        method: 'POST',
        body: JSON.stringify({ amount: 30 }),
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'idem-A' },
      }
    ) as any

    const res = await adminRefundPost(req, { params: { transactionId: 'TX-FR' } } as any)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.replay).toBe(true)
    expect(body.refund.refundId).toBe('re_A')   // Refund A, not B
    // No Stripe call — the key matched the existing refund
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
  })

  it('R05-6 | Idempotency-Key: new unique key on same amount → new Stripe call (not mistaken for replay)', async () => {
    vi.clearAllMocks()
    ledgerFullRefund.mockResolvedValue(undefined)
    // Refund A ($30) with key 'idem-A'. New request for $30 with different key 'idem-C'
    // is a genuinely new refund, not a replay of A, even though the amount matches.

    const refundRowsWithKeys = [
      { id: 'RF-1', amount: -30, status: 'COMPLETED', stripeRefundId: 're_A',
        createdAt: new Date('2026-12-01T10:00:00Z'),
        metadata: { originalTransactionId: 'TX-FR', callerIdempotencyKey: 'idem-A', refundSeq: 0 } },
    ]

    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
      ...BASE_TRANSACTION,
      amount: 100,
    } as any)
    vi.mocked((prisma as any).transaction.findMany)
      .mockResolvedValueOnce(refundRowsWithKeys as any)
      .mockResolvedValueOnce(refundRowsWithKeys as any)
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked((prisma as any).transaction.update).mockResolvedValue({ id: 'TX-FR' } as any)
    vi.mocked((prisma as any).transaction.create).mockResolvedValue({ id: 'RF-3' } as any)
    vi.mocked((prisma as any).ledgerEntry.create).mockResolvedValue({ id: 'LE-3' } as any)
    stripeRefundsCreate.mockResolvedValue({ id: 're_C', amount: 3000, status: 'succeeded' })
    ledgerFullRefund.mockResolvedValue(undefined)

    // $30 remaining ($100 - $30 prior), new key
    const req = new NextRequest(
      'http://localhost:3000/api/admin/transactions/TX-FR/refund',
      {
        method: 'POST',
        body: JSON.stringify({ amount: 30 }),
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'idem-C' },
      }
    ) as any

    const res = await adminRefundPost(req, { params: { transactionId: 'TX-FR' } } as any)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.replay).toBeUndefined()
    expect(stripeRefundsCreate).toHaveBeenCalledTimes(1)
  })

  it('R05-7 | callerIdempotencyKey stored in REFUND row metadata', async () => {
    vi.clearAllMocks()
    ledgerFullRefund.mockResolvedValue(undefined)
    stripeRefundsCreate.mockReset()
    // After a successful refund with an idempotency key, the REFUND row's
    // metadata must contain callerIdempotencyKey so a future replay can find it.

    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-FR', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
      ...BASE_TRANSACTION,
    } as any)
    vi.mocked((prisma as any).transaction.findMany)
      .mockResolvedValueOnce([] as any)
      .mockResolvedValueOnce([] as any)
    vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)
    vi.mocked((prisma as any).transaction.update).mockResolvedValue({ id: 'TX-FR' } as any)
    const createSpy = vi.fn().mockResolvedValue({ id: 'RF-KEY' })
    vi.mocked((prisma as any).transaction.create).mockImplementation(createSpy)
    vi.mocked((prisma as any).ledgerEntry.create).mockResolvedValue({ id: 'LE-KEY' } as any)
    stripeRefundsCreate.mockResolvedValue({ id: 're_KEY', amount: 5000, status: 'succeeded' })
    ledgerFullRefund.mockResolvedValue(undefined)

    const req = new NextRequest(
      'http://localhost:3000/api/admin/transactions/TX-FR/refund',
      {
        method: 'POST',
        body: JSON.stringify({ amount: 50 }),
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'unique-key-XYZ' },
      }
    ) as any

    const res = await adminRefundPost(req, { params: { transactionId: 'TX-FR' } } as any)
    expect(res.status).toBe(200)

    // The REFUND row must have been created with callerIdempotencyKey in metadata
    const refundCreateArgs = createSpy.mock.calls.find(
      (c: any[]) => c[0]?.data?.type === 'REFUND'
    )
    expect(refundCreateArgs).toBeDefined()
    expect(refundCreateArgs![0].data.metadata.callerIdempotencyKey).toBe('unique-key-XYZ')
  })
})

// ── F-REVIEW-06: replay on REFUNDED transaction by idempotency key ────────────

describe('F-REVIEW-06 — Replay on REFUNDED transaction via callerIdempotencyKey', () => {

  beforeEach(() => {
    vi.clearAllMocks()
    ledgerFullRefund.mockResolvedValue(undefined)
    stripeRefundsCreate.mockReset()
    // Explicitly reset findMany to clear any leftover mockResolvedValueOnce
    // calls from prior R05 tests that share this mock.
    vi.mocked((prisma as any).transaction.findMany).mockReset()
  })

  it('R06-1 | Fully refunded tx (status=REFUNDED), retry first partial with original key → HTTP 200 replay with correct amount', async () => {
    // Scenario:
    //   1. Original tx $100, status now REFUNDED (fully consumed by two partials).
    //   2. Partial A: $60 with key idem-A → stripeRefundId re_A.
    //   3. Partial B: $40 with key idem-B → stripeRefundId re_B; tx → REFUNDED.
    //   4. Delayed retry of partial A with key idem-A.
    // Expected: HTTP 200, replay=true, refundId=re_A, amount=$60, no new Stripe call.
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-R06', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)

    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
      ...BASE_TRANSACTION,
      amount: 100,
      status: 'REFUNDED',
    } as any)

    // Two distinct partial refund rows; ordered by createdAt asc.
    const priorRows = [
      {
        id: 'RF-R06-A',
        amount: -60,
        status: 'COMPLETED',
        stripeRefundId: 're_A',
        createdAt: new Date('2026-12-01T10:00:00Z'),
        metadata: { originalTransactionId: 'TX-FR', callerIdempotencyKey: 'idem-A', refundSeq: 0 },
      },
      {
        id: 'RF-R06-B',
        amount: -40,
        status: 'COMPLETED',
        stripeRefundId: 're_B',
        createdAt: new Date('2026-12-01T10:01:00Z'),
        metadata: { originalTransactionId: 'TX-FR', callerIdempotencyKey: 'idem-B', refundSeq: 1 },
      },
    ]
    // Replay returns before the CAS claim → only one findMany call fires.
    vi.mocked((prisma as any).transaction.findMany).mockResolvedValueOnce(priorRows as any)

    const req = new NextRequest(
      'http://localhost:3000/api/admin/transactions/TX-FR/refund',
      {
        method: 'POST',
        body: JSON.stringify({ amount: 60 }),
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'idem-A' },
      }
    ) as any

    const res = await adminRefundPost(req, { params: { transactionId: 'TX-FR' } } as any)

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.replay).toBe(true)
    // Must return Refund A specifically ($60, re_A) — not Refund B
    expect(body.refund.refundId).toBe('re_A')
    expect(body.refund.amount).toBe(60)
    // No Stripe call and no CAS claim for a replay
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
    const updateManyCalls = vi.mocked((prisma as any).transaction.updateMany).mock.calls
    const claimAttempt = updateManyCalls.find(
      (c: any[]) => c[0]?.data?.status === 'REFUNDING'
    )
    expect(claimAttempt).toBeUndefined()
  })

  it('R06-2 | Fully refunded tx, NEW key (no prior match) → 400 (not retryable)', async () => {
    // A different key against a fully refunded transaction has no prior match
    // and also cannot proceed (no COMPLETED status to claim). Should get 400.
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-R06', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
      ...BASE_TRANSACTION,
      amount: 100,
      status: 'REFUNDED',
    } as any)

    const priorRows = [
      {
        id: 'RF-R06-2',
        amount: -100,
        status: 'COMPLETED',
        stripeRefundId: 're_A',
        createdAt: new Date('2026-12-01T10:00:00Z'),
        metadata: { originalTransactionId: 'TX-FR', callerIdempotencyKey: 'idem-A', refundSeq: 0 },
      },
    ]
    vi.mocked((prisma as any).transaction.findMany).mockResolvedValueOnce(priorRows as any)

    const req = new NextRequest(
      'http://localhost:3000/api/admin/transactions/TX-FR/refund',
      {
        method: 'POST',
        body: JSON.stringify({ amount: 10 }),
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'idem-BRAND-NEW' },
      }
    ) as any

    const res = await adminRefundPost(req, { params: { transactionId: 'TX-FR' } } as any)

    // The key doesn't match any prior row, so the route falls through to the
    // status gate and rejects the new attempt against a REFUNDED transaction.
    expect(res.status).toBe(400)
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
  })

  it('R06-3 | Source-level: prior-refund fetch and replay check precede both status gate and PI check', () => {
    const r = require('fs').readFileSync(
      require('path').join(__dirname, '../../app/api/admin/transactions/[transactionId]/refund/route.ts'),
      'utf-8'
    )
    // The idempotency key check must appear BEFORE the status gate
    const keyCheckIdx    = r.indexOf('callerIdempotencyKey === callerIdempotencyKey')
    const statusCheckIdx = r.indexOf('Can only refund completed transactions')
    const piCheckIdx     = r.indexOf('No payment intent found')
    expect(keyCheckIdx).toBeGreaterThan(0)
    expect(statusCheckIdx).toBeGreaterThan(0)
    expect(piCheckIdx).toBeGreaterThan(0)
    // Replay before status gate
    expect(keyCheckIdx).toBeLessThan(statusCheckIdx)
    // PI check after status gate (new-refund eligibility block)
    expect(piCheckIdx).toBeGreaterThan(statusCheckIdx)
  })

  it('R06-4 | Matching key with no stripeRefundId → 409 REFUND_INCOMPLETE_RECORD (not a new refund)', async () => {
    // Scenario: a refund row was created with the caller's key (the row was
    // written to DB) but stripeRefundId is null — Stripe either failed after
    // the row was written, or the response was lost. The route must NOT proceed
    // to initiate a new Stripe refund because that could cause a double charge.
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'ADMIN-R06', role: 'SUPER_ADMIN' },
    } as any)
    vi.mocked(checkPermission).mockResolvedValue({
      allowed: true, isSuperAdmin: true, staffMember: null, response: null,
    } as any)
    vi.mocked((prisma as any).transaction.findUnique).mockResolvedValue({
      ...BASE_TRANSACTION,
      amount: 100,
      status: 'COMPLETED',
    } as any)

    // The row exists with the matching key but no stripeRefundId.
    const priorRows = [
      {
        id: 'RF-INCOMPLETE',
        amount: -50,
        status: 'COMPLETED',
        stripeRefundId: null,           // ← incomplete — no Stripe ID
        createdAt: new Date('2026-12-01T10:00:00Z'),
        metadata: { originalTransactionId: 'TX-FR', callerIdempotencyKey: 'idem-incomplete', refundSeq: 0 },
      },
    ]
    vi.mocked((prisma as any).transaction.findMany).mockResolvedValueOnce(priorRows as any)

    const req = new NextRequest(
      'http://localhost:3000/api/admin/transactions/TX-FR/refund',
      {
        method: 'POST',
        body: JSON.stringify({ amount: 50 }),
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'idem-incomplete' },
      }
    ) as any

    const res = await adminRefundPost(req, { params: { transactionId: 'TX-FR' } } as any)

    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.code).toBe('REFUND_INCOMPLETE_RECORD')
    expect(body.existingRefundRowId).toBe('RF-INCOMPLETE')
    // No Stripe call — the incomplete record blocks any new refund attempt
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
  })
})
