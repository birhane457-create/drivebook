import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  bookingFindFirst: vi.fn(),
  transaction: vi.fn(),
  txBookingFindUnique: vi.fn(),
  txBookingUpdateMany: vi.fn(),
  txUserFindUnique: vi.fn(),
  txAuditCreate: vi.fn(),
  checkRateLimit: vi.fn(),
  validateBookingSubmission: vi.fn(),
  rescheduleBooking: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    booking: { findFirst: mocks.bookingFindFirst },
    $transaction: mocks.transaction,
  },
}))
vi.mock('@/lib/ratelimit', () => ({
  bookingActionRateLimit: {},
  checkRateLimit: mocks.checkRateLimit,
  getRateLimitIdentifier: () => 'actor:booking-edit',
}))
vi.mock('@/lib/services/googleCalendar', () => ({ googleCalendarService: { updateCalendarEvent: vi.fn() } }))
vi.mock('@/lib/services/auditLogger', () => ({ logBookingAction: vi.fn(), AuditAction: {}, ActorRole: {} }))
vi.mock('@/lib/services/audit', () => ({ writeAuditLog: vi.fn() }))
vi.mock('@/lib/services/email', () => ({ emailService: { sendGenericEmail: vi.fn() } }))
vi.mock('@/lib/email/senders', () => ({ getProviderBookingsSender: vi.fn() }))
vi.mock('@/lib/utils/timezone', () => ({
  DEFAULT_TIMEZONE: 'Australia/Perth',
  resolveTimezone: (timezone: string) => timezone,
  timezoneFromState: () => 'Australia/Perth',
}))
vi.mock('@/lib/booking/validateBookingSubmission', () => ({
  validateBookingSubmission: mocks.validateBookingSubmission,
}))
vi.mock('@/lib/services/booking-service', () => ({
  rescheduleBooking: mocks.rescheduleBooking,
}))

import { PATCH } from '@/app/api/bookings/[id]/route'

const session = {
  user: { id: 'provider-user-1', role: 'provider', providerId: 'provider-1' },
}

const booking = {
  id: 'booking-1',
  providerId: 'provider-1',
  customerId: 'customer-1',
  status: 'CONFIRMED',
  startTime: new Date('2027-03-01T02:00:00.000Z'),
  endTime: new Date('2027-03-01T03:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  deletedAt: null,
  notes: 'Initial notes',
  pickupAddress: '1 Test St',
  dropoffAddress: '2 Test St',
  price: 60,
  customer: { id: 'customer-1', userId: 'customer-user-1', name: 'Customer', phone: '0400000000' },
  provider: { id: 'provider-1', userId: 'provider-user-1', syncGoogleCalendar: false, timezone: 'Australia/Perth', state: 'WA' },
}

const tx = {
  booking: {
    findUnique: mocks.txBookingFindUnique,
    updateMany: mocks.txBookingUpdateMany,
  },
  user: { findUnique: mocks.txUserFindUnique },
  auditLog: { create: mocks.txAuditCreate },
}

function request(body: Record<string, unknown>) {
  return new NextRequest('https://drivebook.test/api/bookings/booking-1', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('generic booking PATCH authorization boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getServerSession.mockResolvedValue(session)
    mocks.bookingFindFirst.mockResolvedValue(booking)
    mocks.checkRateLimit.mockResolvedValue({ success: true, headers: {} })
    mocks.txBookingFindUnique
      .mockResolvedValueOnce(booking)
      .mockResolvedValue(booking)
    mocks.txBookingUpdateMany.mockResolvedValue({ count: 1 })
    mocks.txUserFindUnique.mockResolvedValue({ id: 'provider-user-1', role: 'provider', providerId: 'provider-1' })
    mocks.txAuditCreate.mockResolvedValue({ id: 'audit-1' })
    mocks.transaction.mockImplementation((callback: (client: typeof tx) => Promise<unknown>) => callback(tx))
    mocks.validateBookingSubmission.mockResolvedValue({ ok: true })
    mocks.rescheduleBooking.mockImplementation(async (...args: any[]) => {
      const finalAuthorization = args[4]
      if (finalAuthorization) await finalAuthorization(tx, booking)
      return { ...booking, startTime: new Date('2027-03-02T02:00:00.000Z') }
    })
  })

  it('requires an authenticated session', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)

    const response = await PATCH(request({ notes: 'Changed' }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(401)
    expect(mocks.bookingFindFirst).not.toHaveBeenCalled()
  })

  it('rejects a signed-in customer without provider or administrator permission', async () => {
    mocks.getServerSession.mockResolvedValueOnce({ user: { id: 'customer-user-1', role: 'CLIENT', providerId: null } })

    const response = await PATCH(request({ notes: 'Changed' }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(403)
    expect(mocks.bookingFindFirst).not.toHaveBeenCalled()
  })

  it.each([
    ['status', 'CANCELLED'],
    ['status', 'COMPLETED'],
    ['status', 'CONFIRMED'],
    ['price', 1],
    ['isPaid', true],
    ['paymentIntentId', 'pi_forged'],
    ['providerId', 'provider-2'],
    ['customerId', 'customer-2'],
    ['stripeRefundId', 're_forged'],
    ['rescheduleCount', 0],
    ['verificationToken', 'forged-proof'],
    ['isNonRefundable', true],
    ['cancelledAt', '2026-12-17T00:00:00.000Z'],
  ])('rejects client-supplied %s changes without writing', async (field, value) => {
    const response = await PATCH(request({ [field]: value }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(400)
    expect(mocks.bookingFindFirst).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.rescheduleBooking).not.toHaveBeenCalled()
  })

  it('rejects a provider whose booking was reassigned after the initial lookup', async () => {
    mocks.txBookingFindUnique.mockReset()
    mocks.txBookingFindUnique.mockResolvedValue({
      ...booking,
      providerId: 'provider-2',
      provider: { ...booking.provider, id: 'provider-2', userId: 'provider-user-2' },
    })

    const response = await PATCH(request({ notes: 'Changed' }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(403)
    expect(mocks.txUserFindUnique).toHaveBeenCalledWith({
      where: { id: 'provider-user-1' },
      select: { id: true, role: true, providerId: true },
    })
    expect(mocks.txBookingUpdateMany).not.toHaveBeenCalled()
  })

  it('rejects role or provider assignment revocation between preflight and the final boundary', async () => {
    mocks.txUserFindUnique.mockResolvedValueOnce({ id: 'provider-user-1', role: 'CLIENT', providerId: null })

    const response = await PATCH(request({ pickupAddress: 'New address' }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(403)
    expect(mocks.txBookingUpdateMany).not.toHaveBeenCalled()
  })

  it('uses a compare-and-set update so stale concurrent booking edits fail', async () => {
    mocks.txBookingUpdateMany.mockResolvedValueOnce({ count: 0 })

    const response = await PATCH(request({ notes: 'Changed' }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(409)
    expect(mocks.txBookingUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'booking-1',
        providerId: 'provider-1',
        status: 'CONFIRMED',
        updatedAt: booking.updatedAt,
        deletedAt: null,
      }),
    }))
  })

  it('updates permitted details only after rechecking current session ownership in the transaction', async () => {
    const updated = { ...booking, notes: 'Changed' }
    mocks.txBookingFindUnique.mockReset()
    mocks.txBookingFindUnique.mockResolvedValueOnce(booking).mockResolvedValueOnce(updated)

    const response = await PATCH(request({ notes: 'Changed' }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(200)
    expect(mocks.txBookingUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ notes: 'Changed' }),
    }))
    expect(mocks.txAuditCreate).toHaveBeenCalledOnce()
  })

  it('routes time changes through the shared reschedule service and its final authorization callback', async () => {
    const startTime = '2027-03-02T02:00:00.000Z'
    const endTime = '2027-03-02T03:00:00.000Z'

    const response = await PATCH(request({ startTime, endTime, notes: 'Rescheduled note' }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(200)
    expect(mocks.validateBookingSubmission).toHaveBeenCalledWith(expect.objectContaining({
      providerId: 'provider-1',
      profile: 'PROVIDER',
    }))
    expect(mocks.rescheduleBooking).toHaveBeenCalledWith(
      'booking-1',
      expect.objectContaining({
        newStartTime: new Date(startTime),
        newEndTime: new Date(endTime),
        notes: 'Rescheduled note',
      }),
      'provider-user-1',
      'provider',
      expect.any(Function),
    )
    expect(mocks.txBookingUpdateMany).not.toHaveBeenCalled()
  })
})
