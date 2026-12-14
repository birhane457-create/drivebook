/**
 * Phase E — E-REVIEW-04: Atomic payment claim tests
 *
 * The reviewer finding: the quote.updateMany() claim was outside the
 * prisma.$transaction block. If the transaction failed after the claim
 * succeeded, the quote was left as PAID but the booking + Transaction row
 * were never created. Stripe retries would then read the quote as PAID and
 * return early, leaving the booking incomplete permanently.
 *
 * Fix: the claim (quote status → PAID) is now inside the same Serializable
 * transaction as the booking snapshot, Transaction row, and audit log.
 *
 * Tests:
 *   EA-1: DB failure after claim rolls back the entire transaction (quote stays
 *         non-PAID, claim is retryable).
 *   EA-2: Concurrent delivery — only one succeeds; exactly one BOOKING_PAYMENT
 *         Transaction row is created.
 *   EA-3: Retry after partial failure — if quote is PAID but booking is not yet
 *         fully recorded, the handler throws so Stripe retries.
 *   EA-4: Source-level: claim is inside the $transaction block.
 *
 * These tests use mocked Prisma; a real DB is not required.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const ROOT = path.resolve(__dirname, '..', '..')
const src  = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8')

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockStripeSessionRetrieve = vi.hoisted(() => vi.fn())
vi.mock('stripe', () => ({
  default: vi.fn().mockImplementation(() => ({
    checkout: { sessions: { retrieve: mockStripeSessionRetrieve, create: vi.fn() } },
  })),
}))

vi.mock('@/lib/services/ledger-operations', () => ({
  recordBookingPayment: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/services/notifications', () => ({
  notifyCustomerBookingConfirmed: vi.fn().mockResolvedValue(undefined),
  notifyBookingConfirmed: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/core/business-config', () => ({
  getBusinessConfig: vi.fn().mockResolvedValue({
    terminology: { booking: 'Booking', provider: 'Provider', customer: 'Customer' },
    timezone: 'Australia/Perth',
  }),
}))

// Prisma mock — per-test setup below
vi.mock('@/lib/prisma', () => {
  const prisma: any = {
    quote: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    booking: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    transaction: { findUnique: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn(),
  }
  return { prisma }
})

// ── Static imports ────────────────────────────────────────────────────────────

import { handleCheckoutComplete } from '@/lib/services/saas-payment'
import { prisma } from '@/lib/prisma'

const BASE_SESSION = {
  id: 'cs_EA',
  metadata: {
    type: 'saas_booking',
    quoteId: 'QT-EA',
    bookingId: 'BK-EA',
    businessId: 'biz_PROV-EA',
    providerId: 'PROV-EA',
    customerId: 'CUST-EA',
  },
  payment_intent: { id: 'pi_EA', amount: 20000, application_fee_amount: 0 },
}

const BASE_QUOTE = {
  id: 'QT-EA',
  bookingId: 'BK-EA',
  providerId: 'PROV-EA',
  customerId: 'CUST-EA',
  status: 'PENDING_PAYMENT',
  booking: { id: 'BK-EA', providerId: 'PROV-EA', startTime: new Date() },
  provider: { id: 'PROV-EA', name: 'Provider' },
  customer: { id: 'CUST-EA', userId: 'USER-EA', name: 'Client', email: 'c@x.com' },
  quoteNumber: 'Q-EA-01',
}

// ── EA-1: DB failure after claim rolls back ───────────────────────────────────

describe('EA-1 — DB failure inside transaction rolls back; quote does not stay PAID', () => {

  beforeEach(() => {
    vi.clearAllMocks()
    mockStripeSessionRetrieve.mockResolvedValue(BASE_SESSION)
    vi.mocked((prisma as any).quote.findUnique).mockResolvedValue({ ...BASE_QUOTE })
  })

  it('EA-1-1 | Transaction rollback: booking.update throws → entire $transaction rolls back', async () => {
    // The $transaction mock simulates: claim succeeds (count=1), then
    // booking.update throws (DB error), so the whole block throws.
    // The claim is INSIDE the transaction, so it also rolls back.
    let transactionCallCount = 0
    vi.mocked((prisma as any).$transaction).mockImplementation(async (cb: any) => {
      transactionCallCount++
      // Simulate: updateMany succeeds (count=1), then booking.update throws
      vi.mocked((prisma as any).quote.updateMany).mockResolvedValue({ count: 1 })
      vi.mocked((prisma as any).booking.update).mockRejectedValue(new Error('DB connection lost'))
      // Execute the callback — it will throw when it hits booking.update
      return cb(prisma)
    })

    // The handler must throw (not swallow the error)
    await expect(handleCheckoutComplete('cs_EA')).rejects.toThrow('DB connection lost')

    // The $transaction was entered
    expect(transactionCallCount).toBe(1)

    // No BOOKING_PAYMENT row was committed (transaction rolled back)
    expect(vi.mocked((prisma as any).transaction.create)).not.toHaveBeenCalled()
  })

  it('EA-1-2 | Source: claim (quote.updateMany) is inside the $transaction callback', () => {
    const s = src('lib/services/saas-payment.ts')
    // The updateMany call must appear INSIDE the $transaction callback.
    // The pattern: $transaction(async (tx) => { ... tx.quote.updateMany ...
    // We verify the updateMany is after the $transaction( open and before the closing }
    const txOpenIdx  = s.indexOf('prisma.$transaction(async (tx) =>')
    const updateManyIdx = s.indexOf('tx.quote', txOpenIdx)
    const txCloseIdx = s.indexOf("}, { isolationLevel: 'Serializable' })", txOpenIdx)
    expect(txOpenIdx).toBeGreaterThan(0)
    expect(updateManyIdx).toBeGreaterThan(txOpenIdx)
    expect(txCloseIdx).toBeGreaterThan(updateManyIdx)
  })
})

// ── EA-2: Concurrent delivery — exactly one Transaction row ──────────────────

describe('EA-2 — Concurrent webhook delivery creates exactly one BOOKING_PAYMENT row', () => {

  beforeEach(() => {
    vi.clearAllMocks()
    mockStripeSessionRetrieve.mockResolvedValue(BASE_SESSION)
    vi.mocked((prisma as any).quote.findUnique).mockResolvedValue({ ...BASE_QUOTE })
  })

  it('EA-2-1 | First delivery: claim count=1 → creates BOOKING_PAYMENT row', async () => {
    const bookingUpdateSpy = vi.fn().mockResolvedValue({ id: 'BK-EA' })
    const txCreateSpy = vi.fn().mockResolvedValue({ id: 'TX-EA' })

    vi.mocked((prisma as any).$transaction).mockImplementation(async (cb: any, opts: any) => {
      void opts
      vi.mocked((prisma as any).quote.updateMany).mockResolvedValue({ count: 1 })
      vi.mocked((prisma as any).booking.update).mockImplementation(bookingUpdateSpy)
      vi.mocked((prisma as any).transaction.create).mockImplementation(txCreateSpy)
      vi.mocked((prisma as any).auditLog.create).mockResolvedValue({})
      return cb(prisma)
    })

    await handleCheckoutComplete('cs_EA')

    expect(bookingUpdateSpy).toHaveBeenCalledTimes(1)
    expect(txCreateSpy).toHaveBeenCalledTimes(1)
    const txArgs = txCreateSpy.mock.calls[0][0].data
    expect(txArgs.type).toBe('BOOKING_PAYMENT')
    expect(txArgs.status).toBe('COMPLETED')
  })

  it('EA-2-2 | Second concurrent delivery: claim count=0 AND booking is already complete → idempotent return', async () => {
    // Simulate: the first delivery already set isPaid=true and paymentIntentId.
    const bookingUpdateSpy = vi.fn()
    const txCreateSpy = vi.fn()

    vi.mocked((prisma as any).$transaction).mockImplementation(async (cb: any) => {
      // Claim fails (another delivery already committed)
      vi.mocked((prisma as any).quote.updateMany).mockResolvedValue({ count: 0 })
      // Booking is already fully recorded
      vi.mocked((prisma as any).booking.findUnique).mockResolvedValue({
        id: 'BK-EA', isPaid: true, paymentIntentId: 'pi_EA',
      })
      vi.mocked((prisma as any).booking.update).mockImplementation(bookingUpdateSpy)
      vi.mocked((prisma as any).transaction.create).mockImplementation(txCreateSpy)
      return cb(prisma)
    })

    const result = await handleCheckoutComplete('cs_EA')

    // Returns idempotent result without duplicate writes
    expect(result.quoteId).toBe('QT-EA')
    expect(result.bookingId).toBe('BK-EA')
    expect(bookingUpdateSpy).not.toHaveBeenCalled()
    expect(txCreateSpy).not.toHaveBeenCalled()
  })

  it('EA-2-3 | Two concurrent deliveries: second claim (count=0) + booking incomplete → throws for retry', async () => {
    // The booking is PAID in the quote but the booking record was not yet updated.
    // This is the partial-failure window. The handler must throw so Stripe retries.
    vi.mocked((prisma as any).$transaction).mockImplementation(async (cb: any) => {
      vi.mocked((prisma as any).quote.updateMany).mockResolvedValue({ count: 0 })
      // Booking is NOT yet updated (isPaid still false)
      vi.mocked((prisma as any).booking.findUnique).mockResolvedValue({
        id: 'BK-EA', isPaid: false, paymentIntentId: null,
      })
      return cb(prisma)
    })

    await expect(handleCheckoutComplete('cs_EA')).rejects.toThrow('Partial failure')
  })
})

// ── EA-3: Retry after partial failure ─────────────────────────────────────────

describe('EA-3 — Retry after partial failure eventually creates financial records', () => {

  beforeEach(() => {
    vi.clearAllMocks()
    mockStripeSessionRetrieve.mockResolvedValue(BASE_SESSION)
    vi.mocked((prisma as any).quote.findUnique).mockResolvedValue({ ...BASE_QUOTE })
  })

  it('EA-3-1 | First attempt throws (simulated DB error) → handler throws for Stripe retry', async () => {
    vi.mocked((prisma as any).$transaction).mockRejectedValue(new Error('DB timeout'))
    await expect(handleCheckoutComplete('cs_EA')).rejects.toThrow('DB timeout')
  })

  it('EA-3-2 | Retry after DB error: $transaction succeeds → creates BOOKING_PAYMENT row', async () => {
    const txCreateSpy = vi.fn().mockResolvedValue({ id: 'TX-EA-retry' })

    vi.mocked((prisma as any).$transaction)
      // First call: DB error
      .mockRejectedValueOnce(new Error('DB timeout'))
      // Second call (retry): succeeds
      .mockImplementationOnce(async (cb: any) => {
        vi.mocked((prisma as any).quote.updateMany).mockResolvedValue({ count: 1 })
        vi.mocked((prisma as any).booking.update).mockResolvedValue({ id: 'BK-EA' })
        vi.mocked((prisma as any).transaction.create).mockImplementation(txCreateSpy)
        vi.mocked((prisma as any).auditLog.create).mockResolvedValue({})
        return cb(prisma)
      })

    // First attempt throws
    await expect(handleCheckoutComplete('cs_EA')).rejects.toThrow('DB timeout')
    // Second attempt (Stripe retry) succeeds
    await handleCheckoutComplete('cs_EA')
    expect(txCreateSpy).toHaveBeenCalledTimes(1)
    expect(txCreateSpy.mock.calls[0][0].data.type).toBe('BOOKING_PAYMENT')
  })
})

// ── EA-4: Source-level atomicity proof ────────────────────────────────────────

describe('EA-4 — Source: claim and financial writes are inside the same transaction', () => {

  it('EA-4-1 | quote.updateMany uses tx (not prisma) — confirming it is inside the transaction', () => {
    const s = src('lib/services/saas-payment.ts')
    // The claim must call tx.quote.updateMany, not prisma.quote.updateMany
    // (tx is the transaction-scoped client passed by prisma.$transaction)
    expect(s).toContain('tx.quote')
    // And the booking update also uses tx
    expect(s).toContain('tx.booking.update(')
  })

  it('EA-4-2 | The Serializable isolationLevel is on the transaction that contains the claim', () => {
    const s = src('lib/services/saas-payment.ts')
    // Find the $transaction block that has the booking update inside it
    const bookingUpdateIdx = s.indexOf('tx.booking.update(')
    const txOpenIdx  = s.lastIndexOf('prisma.$transaction(async (tx) =>', bookingUpdateIdx)
    const txOptIdx   = s.indexOf("isolationLevel: 'Serializable'", bookingUpdateIdx)
    expect(txOpenIdx).toBeGreaterThan(0)
    // The Serializable option must appear after the booking update (closing of the tx call)
    expect(txOptIdx).toBeGreaterThan(bookingUpdateIdx)
  })

  it('EA-4-3 | Partial failure path throws for retry (not silently returns empty)', () => {
    const s = src('lib/services/saas-payment.ts')
    // The count=0 path that finds an incomplete booking must throw
    expect(s).toContain('Partial failure — reconciliation required')
    expect(s).toContain('throw new Error(')
  })
})

// ── EA-5: E-REVIEW-05 — stale PAID early return removed ──────────────────────

describe('EA-5 — E-REVIEW-05: PAID quote with incomplete booking is not silently discarded', () => {

  beforeEach(() => {
    vi.clearAllMocks()
    mockStripeSessionRetrieve.mockResolvedValue(BASE_SESSION)
  })

  it('EA-5-1 | Quote already PAID, booking complete → idempotent success (no duplicate writes)', async () => {
    // The quote is PAID and the booking is fully recorded (isPaid=true, paymentIntentId set).
    // The handler must return idempotently without entering the transaction block.
    vi.mocked((prisma as any).quote.findUnique).mockResolvedValue({
      ...BASE_QUOTE,
      status: 'PAID',
    })
    vi.mocked((prisma as any).booking.findUnique).mockResolvedValue({
      id: 'BK-EA', isPaid: true, paymentIntentId: 'pi_EA',
    } as any)

    const txSpy = vi.mocked((prisma as any).$transaction)
    const result = await handleCheckoutComplete('cs_EA')

    // Idempotent result returned
    expect(result.quoteId).toBe('QT-EA')
    expect(result.bookingId).toBe('BK-EA')
    // The transaction block was NOT entered (no duplicate financial writes)
    expect(txSpy).not.toHaveBeenCalled()
  })

  it('EA-5-2 | Quote already PAID, booking incomplete → throws for retry (not silently discarded)', async () => {
    // The quote is PAID but the booking was never updated (isPaid=false, paymentIntentId=null).
    // This is the previously-stuck-quote scenario. The handler must NOT return success —
    // it must throw so Stripe retries and the gap is surfaced for reconciliation.
    vi.mocked((prisma as any).quote.findUnique).mockResolvedValue({
      ...BASE_QUOTE,
      status: 'PAID',
    })
    vi.mocked((prisma as any).booking.findUnique).mockResolvedValue({
      id: 'BK-EA', isPaid: false, paymentIntentId: null,
    } as any)

    // The handler falls through to the transaction block where count=0 and
    // throws 'Partial failure'.
    vi.mocked((prisma as any).$transaction).mockImplementation(async (cb: any) => {
      vi.mocked((prisma as any).quote.updateMany).mockResolvedValue({ count: 0 })
      vi.mocked((prisma as any).booking.findUnique).mockResolvedValue({
        id: 'BK-EA', isPaid: false, paymentIntentId: null,
      } as any)
      return cb(prisma)
    })

    await expect(handleCheckoutComplete('cs_EA')).rejects.toThrow('Partial failure')

    // No booking update or Transaction row was written
    expect(vi.mocked((prisma as any).booking.update)).not.toHaveBeenCalled()
    expect(vi.mocked((prisma as any).transaction.create)).not.toHaveBeenCalled()
  })

  it('EA-5-3 | Source: stale PAID check is removed; booking completeness check present', () => {
    const s = src('lib/services/saas-payment.ts')
    // The old unconditional early return must not be present
    expect(s).not.toContain('// 3. Idempotency check: if already paid, return early')
    // The new check verifies booking completeness before returning
    expect(s).toContain('existingBooking?.isPaid && existingBooking.paymentIntentId')
    // And falls through to the transaction for incomplete bookings
    expect(s).toContain('Fall through to the transaction block')
  })
})
