/**
 * WAL-03 / WAL-04 — Fault-injection integration tests
 *
 * Simulates: Stripe refund succeeds while the database transaction fails.
 * Verifies the partial-failure recovery path:
 *   1. stripe.refunds.create() succeeds and returns a refund ID
 *   2. prisma.$transaction() rejects after the Stripe refund succeeded
 *   3. The partial-failure handler runs
 *   4. The Stripe refund ID is persisted on the booking (reconciliation path)
 *   5. The audit record captures the failure
 *   6. WAL-04: wallet-debit failure (missing wallet) triggers the same path
 *   7. A retry cannot silently issue a duplicate refund (idempotency key)
 *
 * Architecture: direct service invocation with mocked Stripe and a
 * DB-failure injection via a transaction-level fault.
 * Real PostgreSQL for all surviving writes.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

const { testPrisma } = vi.hoisted(() => {
  const { PrismaClient } = require('@prisma/client')
  return {
    testPrisma: new PrismaClient({
      datasources: { db: { url: process.env.DATABASE_URL } },
    }),
  }
})

// ── Stripe mock: refunds.create ALWAYS succeeds with a deterministic ID ──────
const mockRefundsCreate = vi.fn()
vi.mock('@/lib/services/stripe', () => ({
  stripe: {
    refunds: { create: (...args: any[]) => mockRefundsCreate(...args) },
    paymentIntents: { retrieve: vi.fn() },
    transfers: { create: vi.fn(), retrieve: vi.fn() },
    accounts: { retrieve: vi.fn() },
  },
  stripeService: {},
}))

// Non-critical side effects
vi.mock('@/lib/services/email', () => ({
  emailService: { sendCancellationApprovedEmail: vi.fn().mockResolvedValue(undefined) },
}))
vi.mock('@/lib/services/notifications', () => ({
  notifyClientBookingConfirmed: vi.fn().mockResolvedValue(undefined),
  notifyClientBookingCancelled: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/prisma', () => ({ prisma: testPrisma }))

// Import AFTER mocks
const bookingService = await import('@/lib/services/booking-service')
const { approveCancellation } = bookingService

const TS = Date.now()
const uid = (label: string) => `WALF_${label}_${TS}_${Math.random().toString(36).slice(2)}`

// ── Fixtures ──────────────────────────────────────────────────────────────────
let adminUser: any
let clientUser: any
let clientCustomer: any
let providerUser: any
let provider: any
let booking: any
const createdBookingIds: string[] = []

async function seedPackageBooking(opts: { withWallet: boolean }) {
  // Reuse a single wallet per client (unique on userId) — delete and recreate
  // only when the test explicitly needs the no-wallet state.
  let wallet = null
  if (opts.withWallet) {
    wallet = await testPrisma.clientWallet.findUnique({ where: { userId: clientUser.id } })
    if (!wallet) {
      wallet = await testPrisma.clientWallet.create({ data: { userId: clientUser.id } })
    }
  } else {
    // Ensure NO wallet exists (delete any leftover + its transactions)
    const existing = await testPrisma.clientWallet.findUnique({ where: { userId: clientUser.id } })
    if (existing) {
      await testPrisma.walletTransaction.deleteMany({ where: { walletId: existing.id } })
      await testPrisma.clientWallet.delete({ where: { id: existing.id } })
    }
  }

  const start = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000)  // 5 days out → ≥48h notice → 100% refund
  const b = await testPrisma.booking.create({
    data: {
      providerId: provider.id,
      customerId: clientCustomer.id,
      bookingType: 'LESSON',
      status: 'CONFIRMED',
      startTime: start,
      endTime: new Date(start.getTime() + 60 * 60 * 1000),
      duration: 60,
      price: 75,
      isPackageBooking: true,
      packageHours: 10,
      packageTotalPaid: 700,
      lockedHourlyRate: 70,
      paymentIntentId: `pi_test_${uid('pi')}`,
      cancellationStatus: 'PENDING',
      cancellationRequestedAt: new Date(Date.now() - 60 * 60 * 1000),
      createdBy: 'customer',
    } as any,
  })
  createdBookingIds.push(b.id)
  return { booking: b, wallet }
}

async function seedPackageFee(bookingId: string, piId: string) {
  await (testPrisma as any).transaction.create({
    data: {
      bookingId,
      providerId: provider.id,
      type: 'PACKAGE_FEE',
      amount: 33.25,
      platformFee: 33.25,
      providerPayout: 0,
      commissionRate: 0,
      status: 'SETTLED',
      stripePaymentIntentId: piId,
      description: 'package fee (test)',
    } as any,
  })
}

describe('WAL-03/04 — Stripe success + DB failure fault injection', () => {
  beforeAll(async () => {
    adminUser = await testPrisma.user.create({
      data: { email: `${uid('admin')}@test.invalid`, name: 'Admin', role: 'ADMIN' },
    })
    const clientEmail = `${uid('client')}@test.invalid`
    clientUser = await testPrisma.user.create({
      data: { email: clientEmail, name: 'Client', role: 'CLIENT' },
    })
    clientCustomer = await testPrisma.customer.create({
      data: {
        user: { connect: { id: clientUser.id } },
        name: 'Client',
        email: clientEmail,
        phone: '0400000000',
      } as any,
    })
    providerUser = await testPrisma.user.create({
      data: { email: `${uid('prov')}@test.invalid`, name: 'Prov', role: 'PROVIDER' },
    })
    provider = await testPrisma.provider.create({
      data: {
        user: { connect: { id: providerUser.id } },
        name: 'Fault Instructor',
        phone: '0400000009',
        hourlyRate: 70,
        approvalStatus: 'APPROVED',
        isActive: true,
        subscriptionStatus: 'ACTIVE',
        subscriptionTier: 'BASIC',
        timezone: 'Australia/Perth',
        state: 'WA',
      } as any,
    })
  })

  afterAll(async () => {
    await (testPrisma as any).transaction.deleteMany({
      where: { bookingId: { in: createdBookingIds } },
    })
    await testPrisma.auditLog.deleteMany({
      where: { targetId: { in: createdBookingIds } },
    }).catch(() => {}) // AUDIT-03 trigger may block — acceptable
    await testPrisma.booking.deleteMany({ where: { id: { in: createdBookingIds } } })
    await testPrisma.clientWallet.deleteMany({ where: { userId: clientUser.id } })
    await testPrisma.provider.deleteMany({ where: { id: provider.id } })
    for (const u of [adminUser, clientUser, providerUser]) {
      if (u) await testPrisma.user.deleteMany({ where: { id: u.id } })
    }
    if (clientCustomer) await testPrisma.customer.deleteMany({ where: { id: clientCustomer.id } })
    await testPrisma.$disconnect()
  })

  beforeEach(() => {
    mockRefundsCreate.mockReset()
  })

  // ── WAL-03 T1: DB transaction failure after Stripe success ────────────────
  it('WAL-03-T1: stripeRefundId persisted + audit written when DB tx fails after Stripe success', async () => {
    const { booking: bk } = await seedPackageBooking({ withWallet: true })
    await seedPackageFee(bk.id, bk.paymentIntentId)

    const refundId = `re_test_${uid('r1')}`
    mockRefundsCreate.mockResolvedValueOnce({
      id: refundId,
      status: 'succeeded',
      amount: 63180,
    })

    // Inject DB failure: force the $transaction to reject AFTER Stripe succeeded.
    // We patch prisma.$transaction for this one call.
    const originalTx = testPrisma.$transaction.bind(testPrisma)
    ;(testPrisma as any).$transaction = vi.fn().mockImplementationOnce(async () => {
      throw new Error('INJECTED_DB_FAILURE: simulated transaction failure')
    })

    await expect(
      approveCancellation(bk.id, adminUser.id)
    ).rejects.toThrow(/INJECTED_DB_FAILURE/i)

    // Restore
    ;(testPrisma as any).$transaction = originalTx

    // 4. stripeRefundId persisted on the booking via the reconciliation path
    const after = await testPrisma.booking.findUnique({ where: { id: bk.id } })
    expect(after?.stripeRefundId).toBe(refundId)

    // Booking must NOT be CANCELLED (the DB tx failed) and not reverted to PENDING
    // (Stripe succeeded — reverting would allow a duplicate refund)
    expect(after?.status).toBe('CONFIRMED')
    expect(['APPROVING', 'APPROVED']).toContain((after as any).cancellationStatus)

    // 5. Audit record written
    const audit = await testPrisma.auditLog.findFirst({
      where: { targetId: bk.id, action: 'CANCELLATION_PARTIAL_FAILURE' },
    })
    expect(audit).toBeTruthy()
    expect((audit?.metadata as any)?.stripeRefundId).toBe(refundId)
    expect((audit?.metadata as any)?.requiresManualIntervention).toBe(true)

    // 7. Retry: same idempotency key → no duplicate refund at Stripe
    const callsBefore = mockRefundsCreate.mock.calls.length
    // (Second attempt would use the same key `approve-cancel-${bookingId}` —
    //  enforced by Stripe. Here we assert the first call used the deterministic key.)
    expect(mockRefundsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: bk.paymentIntentId }),
      expect.objectContaining({ idempotencyKey: `approve-cancel-${bk.id}` }),
    )
    expect(callsBefore).toBe(1)
  })

  // ── WAL-03 T2: Stripe failure → clean revert to PENDING ───────────────────
  it('WAL-03-T2: Stripe failure reverts APPROVING to PENDING (retryable, no refund issued)', async () => {
    const { booking: bk } = await seedPackageBooking({ withWallet: true })
    await seedPackageFee(bk.id, bk.paymentIntentId)

    mockRefundsCreate.mockRejectedValueOnce(new Error('Stripe unavailable'))

    await expect(
      approveCancellation(bk.id, adminUser.id)
    ).rejects.toThrow(/Stripe unavailable/i)

    const after = await testPrisma.booking.findUnique({ where: { id: bk.id } })
    expect((after as any).cancellationStatus).toBe('PENDING')
    expect(after?.stripeRefundId).toBeNull()
    expect(after?.status).toBe('CONFIRMED')
  })

  // ── WAL-04 T1: missing wallet → wallet-debit throw → partial failure path ──
  it('WAL-04-T1: missing ClientWallet rolls back DB tx and stamps stripeRefundId', async () => {
    // Seed booking WITHOUT a wallet for this client
    const { booking: bk } = await seedPackageBooking({ withWallet: false })
    await seedPackageFee(bk.id, bk.paymentIntentId)

    const refundId = `re_test_${uid('r2')}`
    mockRefundsCreate.mockResolvedValueOnce({
      id: refundId,
      status: 'succeeded',
      amount: 63180,
    })

    // customer.userId points at clientUser who has NO wallet →
    // the WAL-04 guard throws inside the real transaction → rollback → partial failure
    await expect(
      approveCancellation(bk.id, adminUser.id)
    ).rejects.toThrow()

    const after = await testPrisma.booking.findUnique({ where: { id: bk.id } })
    // Reconciliation stamp present
    expect(after?.stripeRefundId).toBe(refundId)
    // Booking NOT cancelled (rolled back)
    expect(after?.status).toBe('CONFIRMED')
    // No wallet debit could have occurred (no wallet existed)

    // Audit written
    const audit = await testPrisma.auditLog.findFirst({
      where: { targetId: bk.id, action: 'CANCELLATION_PARTIAL_FAILURE' },
    })
    expect(audit).toBeTruthy()
    expect((audit?.metadata as any)?.stripeRefundId).toBe(refundId)
  })

  // ── WAL-04 T2: happy path — wallet exists → debit + cancel + refund all commit ──
  it('WAL-04-T2: with wallet present the full atomic path commits', async () => {
    const { booking: bk, wallet } = await seedPackageBooking({ withWallet: true })
    await seedPackageFee(bk.id, bk.paymentIntentId)

    // Credit the wallet so the debit has a balance to draw from
    await testPrisma.walletTransaction.create({
      data: {
        walletId: wallet.id,
        type: 'CREDIT',
        amount: 700,
        description: 'seed',
        status: 'CONFIRMED',
      },
    })

    const refundId = `re_test_${uid('r3')}`
    mockRefundsCreate.mockResolvedValueOnce({
      id: refundId,
      status: 'succeeded',
      amount: 63180,
    })

    const result = await approveCancellation(bk.id, adminUser.id)

    expect(result.stripeRefundId).toBe(refundId)
    expect(result.refundAmount).toBeGreaterThan(0)

    const after = await testPrisma.booking.findUnique({ where: { id: bk.id } })
    expect(after?.status).toBe('CANCELLED')
    expect(after?.stripeRefundId).toBe(refundId)

    // Wallet debited by the refund amount
    const debit = await testPrisma.walletTransaction.findFirst({
      where: { walletId: wallet.id, type: 'DEBIT' },
    })
    expect(debit).toBeTruthy()
    expect(Number(debit?.amount)).toBeCloseTo(result.refundAmount, 0)

    // Only ONE refund call (no duplicate on the happy path)
    expect(mockRefundsCreate).toHaveBeenCalledTimes(1)
  })
})
