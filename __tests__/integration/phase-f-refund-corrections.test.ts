/**
 * Phase F — Refund and cancellation corrections
 *
 * Section 15.5 / 15.A3 regression suite. Five reviewer requirements:
 *   F-1  Card-paid cancellations must not generate wallet credits without a
 *        corresponding Stripe refund.
 *   F-2  Admin refunds must not double-credit customers.
 *   F-3  Provider deductions must not exceed the provider's payout share.
 *   F-4  Sequential partial refunds must use distinct, correctly calculated
 *        idempotency keys.
 *   F-5  Refund bases and admin overrides must be capped at the amount
 *        actually charged.
 *
 * Coverage plan:
 *   FA — REAL admin refund route handler (mocked prisma/stripe/ledger/sms):
 *        DIRECT guard, sequential partials with distinct keys, replay,
 *        remaining-cap, wallet double-credit prevention, deduction cap.
 *   FB — REAL cancelBooking service (mocked infra, real policy code):
 *        card-paid -> Stripe refund + wallet DEBIT + ledger 'card';
 *        wallet-funded -> wallet CREDIT + ledger 'wallet';
 *        DIRECT -> fail-closed; card-paid missing PI -> fail-closed.
 *   FC — capRefundAtChargedAmount exported helper unit tests.
 *   FD — Source-level marketplace-preservation assertions.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const ROOT = path.resolve(__dirname, '..', '..')
const src  = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8')

// ── Shared mocks (hoisted) ────────────────────────────────────────────────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))

vi.mock('@/lib/auth', () => ({ authOptions: {} }))

vi.mock('@/lib/rbac/checkPermission', () => ({
  checkPermission: vi.fn().mockResolvedValue({
    allowed: true,
    isSuperAdmin: true,
    staffMember: null,
    response: null,
  }),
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
    sendGenericEmail: vi.fn().mockResolvedValue(undefined),
    sendCancellationApprovedEmail: vi.fn().mockResolvedValue(undefined),
    sendCancellationRejectedEmail: vi.fn().mockResolvedValue(undefined),
    sendBookingConfirmation: vi.fn().mockResolvedValue(undefined),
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

vi.mock('@/lib/booking/validateBookingSubmission', () => ({
  validateBookingSubmission: vi.fn().mockResolvedValue({ ok: true, warnings: [] }),
}))

vi.mock('@/lib/booking/checkBufferConflict', () => ({
  checkBufferConflict: vi.fn().mockResolvedValue(null),
}))

vi.mock('@/lib/services/wallet-helpers', () => ({
  getWalletBalance: vi.fn().mockResolvedValue({ balance: 1_000_000 }),
}))

vi.mock('@/lib/middleware/subscriptionValidation', () => ({
  requireActiveSubscription: vi.fn().mockResolvedValue({ valid: true }),
  checkSubscriptionAccess: vi.fn().mockResolvedValue({ valid: true, readOnly: false }),
}))

vi.mock('@/lib/ratelimit', () => ({
  bookingRateLimit: {},
  checkRateLimit: vi.fn().mockResolvedValue({ success: true }),
  getRateLimitIdentifier: vi.fn().mockReturnValue('rl-f'),
}))

vi.mock('@/lib/config/platform-settings', () => ({
  getBookingSettings: vi.fn(() => ({ maxAdvanceDays: 365, minAdvanceHours: 0 })),
  getNotifChannels: vi.fn(() => ({ email: true, sms: false })),
}))

// Ledger operations mocked at module level so both the admin route and
// booking-service record calls are captured here.
vi.mock('@/lib/services/ledger-operations', () => ({
  recordBookingPayment: vi.fn().mockResolvedValue(undefined),
  recordFullRefund: vi.fn().mockResolvedValue(undefined),
  recordPartialRefund: vi.fn().mockResolvedValue(undefined),
}))

// Prisma mock — one factory; per-test stores are injected through a handle.
vi.mock('@/lib/prisma', () => {
  const handle: any = {
    store: null as any,
    spies: null as any,
  }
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
    user: { findUnique: vi.fn().mockResolvedValue({ id: 'user-f' }) },
    $transaction: vi.fn(async (cb: any) => cb(prisma)),
  }
  handle.prisma = prisma
  return { prisma }
})

// ── Static imports (after mocks) ─────────────────────────────────────────────

import { POST as adminRefundPost } from '@/app/api/admin/transactions/[transactionId]/refund/route'
import { cancelBooking, capRefundAtChargedAmount } from '@/lib/services/booking-service'
import { recordFullRefund } from '@/lib/services/ledger-operations'
import { stripe } from '@/lib/services/stripe'
import { prisma } from '@/lib/prisma'
import { NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'

const prismaRefundsCreate   = (stripe as any).refunds.create as ReturnType<typeof vi.fn>
const ledgerFullRefund      = recordFullRefund as unknown as ReturnType<typeof vi.fn>

// ── Admin-route fixture store ─────────────────────────────────────────────────

function makeAdminTransactionFixture(opts?: {
  paymentMode?: string
  payout?: number
  fee?: number
}) {
  const paymentMode = opts?.paymentMode ?? 'PLATFORM'
  const payout = opts?.payout ?? 85
  const fee = opts?.fee ?? 15
  const store = {
    original: {
      id: 'TX-F1',
      bookingId: 'BK-F1',
      providerId: 'PROV-F1',
      type: 'BOOKING_PAYMENT',
      amount: 100,
      platformFee: fee,
      providerPayout: payout,
      status: 'COMPLETED',
      stripePaymentIntentId: 'pi_F1',
      booking: {
        id: 'BK-F1',
        bookingId: 'BK-F1',
        customer: { userId: 'USER-F1', phone: null, name: 'F Client' },
        provider: { id: 'PROV-F1', paymentMode, phone: null, user: { email: 'p@x.com' } },
      },
    },
    refundRows: [] as any[],
    originalStatus: 'COMPLETED',
    commissionRows: [] as any[],
    updateCalls: [] as any[],
  }
  const impl = {
    transactionFindUnique: async () => ({
      ...store.original,
      status: store.originalStatus,
    }),
    transactionFindMany: async (args: any) => {
      // Phase F route queries REFUND rows by metadata.originalTransactionId —
      // the mock store keys refund rows by that field implicitly.
      void args
      return store.refundRows
    },
    transactionCreate: async (args: any) => {
      const row = {
        id: `RF-${store.refundRows.length + 1}`,
        amount: args.data.amount,
        type: args.data.type,
        status: args.data.status,
        stripeRefundId: args.data.stripeRefundId ?? null,
        metadata: args.data.metadata,
      }
      if (args.data.type === 'REFUND') store.refundRows.push(row)
      if (args.data.type === 'COMMISSION') store.commissionRows.push(row)
      return row
    },
    transactionUpdate: async (args: any) => {
      store.updateCalls.push(args)
      if (args.where?.id === 'TX-F1') store.originalStatus = args.data.status
      return { id: args.where?.id }
    },
    transactionUpdateMany: async () => ({ count: 1 }),
    aggregateRefunds: async () =>
      ({ _sum: { amount: store.refundRows.reduce((s, r) => s + Number(r.amount ?? 0), 0) } }),
  }
  return { store, impl }
}

function wireAdminRouteMocks(fx: ReturnType<typeof makeAdminTransactionFixture>) {
  vi.mocked((prisma as any).transaction.findUnique).mockImplementation(fx.impl.transactionFindUnique)
  vi.mocked((prisma as any).transaction.findMany).mockImplementation(fx.impl.transactionFindMany)
  vi.mocked((prisma as any).transaction.create).mockImplementation(fx.impl.transactionCreate)
  vi.mocked((prisma as any).transaction.update).mockImplementation(fx.impl.transactionUpdate)
  vi.mocked((prisma as any).transaction.updateMany).mockImplementation(fx.impl.transactionUpdateMany)
  vi.mocked((prisma as any).transaction.aggregate).mockImplementation(fx.impl.aggregateRefunds)
  vi.mocked(getServerSession).mockResolvedValue({
    user: { id: 'ADMIN-F', role: 'ADMIN' },
  } as any)
}

function adminRequest(body: any, transactionId = 'TX-F1') {
  return new NextRequest(
    `http://localhost:3000/api/admin/transactions/${transactionId}/refund`,
    { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
  ) as any
}

function fakeStripeRefund(id: string, cents: number) {
  return { id, amount: cents, status: 'succeeded' }
}

// ── FA: Admin refund route (real handler) ─────────────────────────────────────

describe('FA — Admin refund route corrections', () => {

  beforeEach(() => {
    vi.clearAllMocks()
    prismaRefundsCreate.mockReset()
    ledgerFullRefund.mockReset()
    ledgerFullRefund.mockResolvedValue(undefined)
  })

  it('FA-1 | DIRECT paymentMode transaction → 503 and zero money movement', async () => {
    const fx = makeAdminTransactionFixture({ paymentMode: 'DIRECT' })
    wireAdminRouteMocks(fx)

    const res = await adminRefundPost(
      adminRequest({}),
      { params: { transactionId: 'TX-F1' } } as any
    )

    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.code).toBe('PAYMENT_MODE_NOT_IMPLEMENTED')

    expect(prismaRefundsCreate).not.toHaveBeenCalled()
    expect(fx.store.refundRows.length).toBe(0)
    expect(fx.store.commissionRows.length).toBe(0)
    expect(ledgerFullRefund).not.toHaveBeenCalled()
    // CAS never claimed the row — status untouched
    expect(fx.store.originalStatus).toBe('COMPLETED')
  })

  it('FA-2 | Sequential partial refunds: distinct keys, capped at remaining, replay-safe', async () => {
    const fx = makeAdminTransactionFixture()
    wireAdminRouteMocks(fx)
    prismaRefundsCreate
      .mockResolvedValueOnce(fakeStripeRefund('re_F1_A', 3000))
      .mockResolvedValueOnce(fakeStripeRefund('re_F1_B', 4000))
      .mockResolvedValueOnce(fakeStripeRefund('re_F1_C', 3000))

    // ── Partial #1: $30 of $100 ──
    let res = await adminRefundPost(
      adminRequest({ amount: 30, deductFromInstructor: true }),
      { params: { transactionId: 'TX-F1' } } as any
    )
    expect(res.status).toBe(200)
    expect(prismaRefundsCreate).toHaveBeenCalledTimes(1)
    expect(prismaRefundsCreate.mock.calls[0][1].idempotencyKey).toBe('admin-refund-TX-F1-0-3000')
    // Original stays COMPLETED — more remains
    expect(fx.store.originalStatus).toBe('COMPLETED')
    // REFUND row recorded at −30
    expect(fx.store.refundRows).toHaveLength(1)
    expect(Number(fx.store.refundRows[0].amount)).toBe(-30)
    // Ledger: destination card, proportional payout 85% of 30 = 25.5
    expect(ledgerFullRefund).toHaveBeenCalledTimes(1)
    expect(ledgerFullRefund.mock.calls[0][0].destination).toBe('card')
    expect(ledgerFullRefund.mock.calls[0][0].providerPayout).toBeCloseTo(25.5, 2)
    expect(ledgerFullRefund.mock.calls[0][0].platformFee).toBeCloseTo(4.5, 2)
    // Deduction capped at payout share: −25.5, NOT −30
    expect(fx.store.commissionRows).toHaveLength(1)
    expect(Number(fx.store.commissionRows[0].amount)).toBeCloseTo(-25.5, 2)

    // ── Partial #2: $40 → distinct sequence key ──
    res = await adminRefundPost(
      adminRequest({ amount: 40 }),
      { params: { transactionId: 'TX-F1' } } as any
    )
    expect(res.status).toBe(200)
    expect(prismaRefundsCreate).toHaveBeenCalledTimes(2)
    expect(prismaRefundsCreate.mock.calls[1][1].idempotencyKey).toBe('admin-refund-TX-F1-1-4000')
    expect(fx.store.originalStatus).toBe('COMPLETED') // 30 remains

    // ── Over-cap request: $100 against $30 remaining → 400 ──
    res = await adminRefundPost(
      adminRequest({ amount: 100 }),
      { params: { transactionId: 'TX-F1' } } as any
    )
    expect(res.status).toBe(400)
    const overBody = await res.json()
    expect(overBody.code).toBe('REFUND_EXCEEDS_REMAINING')
    expect(prismaRefundsCreate).toHaveBeenCalledTimes(2) // unchanged

    // ── Replay: resubmit the already-issued $40 partial → replay, no Stripe call ──
    res = await adminRefundPost(
      adminRequest({ amount: 40 }),
      { params: { transactionId: 'TX-F1' } } as any
    )
    expect(res.status).toBe(200)
    const replayBody = await res.json()
    expect(replayBody.replay).toBe(true)
    expect(prismaRefundsCreate).toHaveBeenCalledTimes(2)
    expect(fx.store.refundRows).toHaveLength(2) // no new row

    // ── Final partial: exact remaining $30 → terminal REFUNDED ──
    res = await adminRefundPost(
      adminRequest({ amount: 30 }),
      { params: { transactionId: 'TX-F1' } } as any
    )
    expect(res.status).toBe(200)
    expect(prismaRefundsCreate).toHaveBeenCalledTimes(3)
    expect(prismaRefundsCreate.mock.calls[2][1].idempotencyKey).toBe('admin-refund-TX-F1-2-3000')
    expect(fx.store.originalStatus).toBe('REFUNDED')

    // Aggregate refunded equals the original charge exactly
    const refundedTotal = fx.store.refundRows.reduce((s, r) => s + Math.abs(Number(r.amount)), 0)
    expect(refundedTotal).toBeCloseTo(100, 2)

    // Wallet untouched throughout: no wallet credit row was ever written
    expect((prisma as any).walletTransaction.create).not.toHaveBeenCalled()
    expect((prisma as any).clientWallet.update).not.toHaveBeenCalled()
  })

  it('FA-3 | Zero-payout transaction with deductFromInstructor creates NO deduction row', async () => {
    const fx = makeAdminTransactionFixture({ payout: 0, fee: 15 })
    wireAdminRouteMocks(fx)
    prismaRefundsCreate.mockResolvedValueOnce(fakeStripeRefund('re_F1_Z', 5000))

    const res = await adminRefundPost(
      adminRequest({ amount: 100, deductFromInstructor: true }),
      { params: { transactionId: 'TX-F1' } } as any
    )
    expect(res.status).toBe(200)
    expect(fx.store.commissionRows).toHaveLength(0)
    expect(fx.store.refundRows).toHaveLength(1)
    // Full remaining amount refunded → terminal REFUNDED
    expect(fx.store.originalStatus).toBe('REFUNDED')
  })

  it('FA-4 | Fully refunded transaction rejects further refunds with 409', async () => {
    const fx = makeAdminTransactionFixture()
    wireAdminRouteMocks(fx)
    fx.store.refundRows.push({ id: 'RF-pre', amount: -100, type: 'REFUND', status: 'COMPLETED', stripeRefundId: 're_pre' })

    const res = await adminRefundPost(
      adminRequest({ amount: 10 }),
      { params: { transactionId: 'TX-F1' } } as any
    )
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.code).toBe('ALREADY_FULLY_REFUNDED')
    expect(prismaRefundsCreate).not.toHaveBeenCalled()
  })
})

// ── FB: cancelBooking (real service) ──────────────────────────────────────────

function wireCancelBookingMocks(bookingOverrides: any) {
  const baseBooking = {
    id: 'BK-C1',
    status: 'CONFIRMED',
    price: 70,
    platformFee: 2.51,
    providerPayout: 59.5,
    commissionRate: 0.15,
    lockedHourlyRate: 70,
    packageHours: 0,
    packageTotalPaid: null,
    paymentIntentId: null,
    source: 'platform',
    startTime: new Date(Date.now() + 72 * 3_600_000), // 72h ahead → 100% refund
    originalStartTime: new Date(Date.now() + 72 * 3_600_000),
    notes: null,
    customerId: 'CUST-C1',
    providerId: 'PROV-C1',
    customer: { userId: 'USER-C1', name: 'C', email: 'c@x.com' },
    provider: {
      id: 'PROV-C1',
      name: 'P',
      paymentMode: 'PLATFORM',
      businessModel: 'MARKETPLACE',
      phone: null,
      user: { email: 'p@x.com' },
    },
    ...bookingOverrides,
  }

  vi.mocked((prisma as any).booking.findUnique).mockImplementation(async (args: any) => {
    // Final post-cancel re-read returns the updated booking
    void args
    return baseBooking
  })
  vi.mocked((prisma as any).booking.updateMany).mockResolvedValue({ count: 1 } as any)
  vi.mocked((prisma as any).booking.update).mockResolvedValue(baseBooking as any)
  vi.mocked((prisma as any).transaction.findFirst).mockResolvedValue({ amount: 70 } as any) // charged basis
  vi.mocked((prisma as any).transaction.aggregate).mockResolvedValue({ _sum: { amount: 0 } } as any)
  vi.mocked((prisma as any).transaction.updateMany).mockResolvedValue({ count: 1 } as any)
  vi.mocked((prisma as any).clientWallet.findUnique).mockResolvedValue({ id: 'WAL-C1' } as any)

  return baseBooking
}

describe('FB — cancelBooking destination split (real service)', () => {

  beforeEach(() => {
    vi.clearAllMocks()
    prismaRefundsCreate.mockReset()
    prismaRefundsCreate.mockResolvedValue({ id: 're_cancel_1', amount: 7000, status: 'succeeded' })
    ledgerFullRefund.mockReset()
    ledgerFullRefund.mockResolvedValue(undefined)
  })

  it('FB-1 | Card-paid booking: Stripe refund issued, wallet DEBIT (not credit), ledger destination card', async () => {
    const booking = wireCancelBookingMocks({ paymentIntentId: 'pi_cancel_1' })

    await cancelBooking('BK-C1', 'USER-C1', 'CLIENT', 'test cancel')

    // Stripe refund with amount-suffixed idempotency key
    expect(prismaRefundsCreate).toHaveBeenCalledTimes(1)
    const stripeArgs = prismaRefundsCreate.mock.calls[0]
    expect(stripeArgs[0].payment_intent).toBe('pi_cancel_1')
    expect(stripeArgs[0].amount).toBe(7000)
    expect(stripeArgs[1].idempotencyKey).toBe('cancel-refund-BK-C1-7000')

    // Wallet movement: exactly one DEBIT — never a CREDIT on a card refund
    const walletCreate = vi.mocked((prisma as any).walletTransaction.create)
    expect(walletCreate).toHaveBeenCalledTimes(1)
    expect(walletCreate.mock.calls[0][0].data.type).toBe('DEBIT')
    expect(walletCreate.mock.calls[0][0].data.amount).toBe(70)

    // Booking update stamps the Stripe refund id
    const updateMany = vi.mocked((prisma as any).booking.updateMany)
    expect(updateMany.mock.calls[0][0].data.stripeRefundId).toBe('re_cancel_1')

    // Ledger: destination 'card' — no CLIENT_WALLET credit entry
    expect(ledgerFullRefund).toHaveBeenCalledTimes(1)
    expect(ledgerFullRefund.mock.calls[0][0].destination).toBe('card')

    // REFUND-type transaction rows are excluded from cancellation flip
    const txnFlip = vi.mocked((prisma as any).transaction.updateMany)
    expect(txnFlip).toHaveBeenCalled()
    expect(txnFlip.mock.calls[0][0].where.type).toEqual({ notIn: ['REFUND'] })

    void booking
  })

  it('FB-2 | Wallet-funded booking (package_credit): wallet CREDIT, ledger destination wallet, no Stripe call', async () => {
    wireCancelBookingMocks({ source: 'package_credit', paymentIntentId: null })

    await cancelBooking('BK-C1', 'USER-C1', 'CLIENT', 'wallet-funded cancel')

    expect(prismaRefundsCreate).not.toHaveBeenCalled()

    const walletCreate = vi.mocked((prisma as any).walletTransaction.create)
    expect(walletCreate).toHaveBeenCalledTimes(1)
    expect(walletCreate.mock.calls[0][0].data.type).toBe('CREDIT')

    expect(ledgerFullRefund).toHaveBeenCalledTimes(1)
    expect(ledgerFullRefund.mock.calls[0][0].destination).toBe('wallet')
  })

  it('FB-3 | DIRECT paymentMode provider: fail-closed before any money movement', async () => {
    wireCancelBookingMocks({
      paymentIntentId: 'pi_direct',
      provider: { id: 'PROV-C1', name: 'P', paymentMode: 'DIRECT', businessModel: 'SAAS', phone: null, user: { email: 'p@x.com' } },
    })

    await expect(
      cancelBooking('BK-C1', 'USER-C1', 'CLIENT', 'direct cancel')
    ).rejects.toThrow()

    expect(prismaRefundsCreate).not.toHaveBeenCalled()
    expect((prisma as any).walletTransaction.create).not.toHaveBeenCalled()
    expect((prisma as any).booking.updateMany).not.toHaveBeenCalled()
  })

  it('FB-4 | Card-paid booking missing paymentIntentId with refund due: REFUND_INTENT_MISSING, zero writes', async () => {
    wireCancelBookingMocks({ paymentIntentId: null, source: 'platform' })

    let caught: any = null
    try {
      await cancelBooking('BK-C1', 'USER-C1', 'CLIENT', 'missing pi')
    } catch (e) { caught = e }

    expect(caught).not.toBeNull()
    expect((caught as any).code ?? (caught as any).message).toContain('REFUND_INTENT_MISSING')

    expect(prismaRefundsCreate).not.toHaveBeenCalled()
    expect((prisma as any).walletTransaction.create).not.toHaveBeenCalled()
    expect((prisma as any).booking.updateMany).not.toHaveBeenCalled()
    expect(ledgerFullRefund).not.toHaveBeenCalled()
  })

  it('FB-5 | Non-refundable window: zero refund — no Stripe, no wallet, no ledger', async () => {
    wireCancelBookingMocks({
      paymentIntentId: 'pi_late',
      startTime: new Date(Date.now() + 2 * 3_600_000), // 2h notice → 0%
      originalStartTime: new Date(Date.now() + 2 * 3_600_000),
    })

    await cancelBooking('BK-C1', 'USER-C1', 'CLIENT', 'late cancel')

    expect(prismaRefundsCreate).not.toHaveBeenCalled()
    expect((prisma as any).walletTransaction.create).not.toHaveBeenCalled()
    expect(ledgerFullRefund).not.toHaveBeenCalled()
  })
})

// ── FC: capRefundAtChargedAmount helper ───────────────────────────────────────

describe('FC — capRefundAtChargedAmount unit tests', () => {

  beforeEach(() => { vi.clearAllMocks() })

  function wireCapMocks(opts: {
    paymentTxnAmount?: number | null
    priorRefundSum?: number
    booking?: any
  }) {
    const booking = {
      id: 'BK-CAP',
      price: 70,
      packageHours: 0,
      packageTotalPaid: null,
      ...(opts.booking ?? {}),
    }
    vi.mocked((prisma as any).transaction.findFirst).mockResolvedValue(
      opts.paymentTxnAmount == null ? null : { amount: opts.paymentTxnAmount } as any
    )
    vi.mocked((prisma as any).transaction.aggregate).mockResolvedValue(
      { _sum: { amount: opts.priorRefundSum ?? 0 } } as any
    )
    return booking
  }

  it('FC-1 | Non-package: caps at BOOKING_PAYMENT amount when lower than price (deposit-only PI)', async () => {
    const booking = wireCapMocks({ paymentTxnAmount: 40, priorRefundSum: 0 })
    expect(await capRefundAtChargedAmount(booking, 70)).toBe(40)
  })

  it('FC-2 | Non-package: prior refunds net the cap', async () => {
    const booking = wireCapMocks({ paymentTxnAmount: 70, priorRefundSum: -20 })
    expect(await capRefundAtChargedAmount(booking, 50)).toBeCloseTo(50, 2)
    // prior 20 of charged 70 → remaining 50; requesting 60 caps to 50
    expect(await capRefundAtChargedAmount(booking, 60)).toBeCloseTo(50, 2)
  })

  it('FC-3 | Fully refunded non-package returns 0', async () => {
    const booking = wireCapMocks({ paymentTxnAmount: 70, priorRefundSum: -70 })
    expect(await capRefundAtChargedAmount(booking, 30)).toBe(0)
  })

  it('FC-4 | Package: cap uses packageTotalPaid, net of prior refunds', async () => {
    const booking = wireCapMocks({
      priorRefundSum: -660,
      booking: { packageHours: 10, packageTotalPaid: 665 },
    })
    expect(await capRefundAtChargedAmount(booking, 50)).toBeCloseTo(5, 2)
  })

  it('FC-5 | Package with no prior refunds passes the fee-adjusted base through', async () => {
    const booking = wireCapMocks({
      priorRefundSum: 0,
      booking: { packageHours: 10, packageTotalPaid: 665 },
    })
    expect(await capRefundAtChargedAmount(booking, 600)).toBe(600)
  })

  it('FC-6 | Zero/negative requested short-circuits without DB reads', async () => {
    const booking = wireCapMocks({})
    expect(await capRefundAtChargedAmount(booking, 0)).toBe(0)
    expect((prisma as any).transaction.findFirst).not.toHaveBeenCalled()
  })
})

// ── FD: Source-level marketplace preservation ─────────────────────────────────

describe('FD — Marketplace preservation source checks', () => {

  it('FD-1 | ledger-operations card destination routes Entry 3 to STRIPE_CLEARING, not CLIENT_WALLET', () => {
    const l = src('lib/services/ledger-operations.ts')
    expect(l).toContain("destination = 'wallet'")
    expect(l).toContain("destination === 'card'")
    expect(l).toContain('AccountType.STRIPE_CLEARING')
    expect(l).toContain('refund_client_card')
    expect(l).toContain('partial_refund_client_card')
  })

  it('FD-2 | approveCancellation caps the override path and uses an amount-suffixed key', () => {
    const b = src('lib/services/booking-service.ts')
    expect(b).toContain('REFUND_EXCEEDS_CHARGED')
    expect(b).toContain('requestedRefundAmount')
    expect(b).toContain('approve-cancel-${bookingId}-${Math.round(refundAmount * 100)}')
    expect(b).toContain("destination: 'card'")
  })

  it('FD-3 | cancelBooking: WAL-03 guard, card refund key, REFUND-row preservation', () => {
    const b = src('lib/services/booking-service.ts')
    expect(b).toContain('assertPlatformPaymentMode(booking.provider ?? {})')
    expect(b).toContain('cancel-refund-${bookingId}-${Math.round(refundAmount * 100)}')
    expect(b).toContain("type: { notIn: ['REFUND'] }")
    expect(b).toContain('REFUND_INTENT_MISSING')
    expect(b).toContain("isCardPaid ? 'DEBIT' : 'CREDIT'")
  })

  it('FD-4 | calculatePartialPackageRefund caps both branches via capRefundAtChargedAmount', () => {
    const b = src('lib/services/booking-service.ts')
    expect(b).toContain('export async function capRefundAtChargedAmount')
    // non-package branch
    expect(b).toContain('return capRefundAtChargedAmount(booking, Number(booking.price ?? 0))')
    // package branch final return
    expect(b).toContain('return capRefundAtChargedAmount(booking, parseFloat(refundableBase.toFixed(2)))')
  })

  it('FD-5 | Admin refund route: DIRECT 503, remaining cap, distinct seq keys, destination card, deduction capped', () => {
    const r = src('app/api/admin/transactions/[transactionId]/refund/route.ts')
    expect(r).toContain('PAYMENT_MODE_NOT_IMPLEMENTED')
    expect(r).toContain('remainingRefundable')
    expect(r).toContain('REFUND_EXCEEDS_REMAINING')
    expect(r).toContain('ALREADY_FULLY_REFUNDED')
    expect(r).toContain('admin-refund-${transactionId}-${refundSeq}-${Math.round(refundAmount * 100)}')
    expect(r).toContain("destination: 'card'")
    expect(r).toContain('instructorDeduction')
    expect(r).toContain('payoutShareDeducted')
  })

  it('FD-6 | Payout service untouched: still locked Transaction.providerPayout sums, no commission re-fetch', () => {
    const p = src('lib/services/payout-service.ts')
    expect(p).not.toContain('getCommissionRate')
    expect(p).not.toContain('getEffectiveCommissionRate')
    expect(p).toContain('providerPayout')
  })

  it('FD-7 | Refund and deduction rows carry no commission/payout mutation of original economics', () => {
    // Admin REFUND row keeps platformFee/providerPayout zero (reversal rows only);
    // deduction uses payout-share amount, never the full refund amount.
    const r = src('app/api/admin/transactions/[transactionId]/refund/route.ts')
    expect(r).not.toContain('providerPayout: -refundAmount')
    expect(r).toContain('providerPayout: -instructorDeduction')
  })

  it('FD-8 | Phase A gate and DIRECT booking guards unchanged', () => {
    const gate = src('lib/services/saas-gate.ts')
    expect(gate).toContain("paymentMode === 'DIRECT'")
    const bulk = src('app/api/public/bookings/bulk/route.ts')
    expect(bulk).toContain("paymentMode === 'DIRECT'")
    expect(bulk).toContain('503')
  })

  it('FD-9 | driving payment-extension selects source/paymentIntentId and passes destination', () => {
    const e = src('lib/extensions/driving/payment-extension.ts')
    expect(e).toContain('source: true')
    expect(e).toContain('paymentIntentId: true')
    expect(e).toContain("destination:")
  })
})
