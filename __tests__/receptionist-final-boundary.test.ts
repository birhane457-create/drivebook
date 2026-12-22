import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  bookingFindUnique: vi.fn(),
  transaction: vi.fn(),
  txBookingUpdateMany: vi.fn(),
  txBookingFindUnique: vi.fn(),
  bindCustomerProof: vi.fn(),
  consumeCustomerProof: vi.fn(),
  authorizeFinalProvider: vi.fn(),
  validateBookingSubmission: vi.fn(),
  calculateCancellationRefund: vi.fn(),
  rescheduleService: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    booking: { findUnique: mocks.bookingFindUnique },
    platformSettings: { findFirst: vi.fn().mockResolvedValue({ lateCancellationWindowHours: 24 }) },
    $transaction: mocks.transaction,
  },
}))
vi.mock('@/lib/booking/verification', () => ({
  bindCustomerBookingLifecycleProof: mocks.bindCustomerProof,
  consumeCustomerBookingLifecycleProof: mocks.consumeCustomerProof,
}))
vi.mock('@/lib/voice/final-receptionist-authorization', () => ({
  authorizeFinalReceptionistProvider: mocks.authorizeFinalProvider,
}))
vi.mock('@/lib/booking/validateBookingSubmission', () => ({
  validateBookingSubmission: mocks.validateBookingSubmission,
}))
vi.mock('@/lib/services/booking-service', () => ({
  calculateCancellationRefund: mocks.calculateCancellationRefund,
  rescheduleBooking: mocks.rescheduleService,
}))

import { POST as cancelBooking } from '@/app/api/public/bookings/[id]/cancel/route'
import { POST as rescheduleBooking } from '@/app/api/public/bookings/[id]/reschedule/route'

const booking = {
  id: 'booking-1',
  providerId: 'provider-1',
  status: 'CONFIRMED',
  startTime: new Date(Date.now() + 48 * 60 * 60 * 1000),
  endTime: new Date(Date.now() + 49 * 60 * 60 * 1000),
  duration: 60,
  price: 100,
  isPaid: false,
  isPackageBooking: false,
  rescheduleCount: 0,
  notes: '',
  customer: {
    userId: 'customer-1',
    phone: '0400111222',
    user: { id: 'customer-1', email: 'customer@example.test' },
  },
  provider: { timezone: 'Australia/Perth', state: 'WA', user: { id: 'provider-user' } },
}

const tx = {
  booking: {
    updateMany: mocks.txBookingUpdateMany,
    findUnique: mocks.txBookingFindUnique,
  },
}

function request(path: string, body: Record<string, unknown>) {
  return new NextRequest('https://drivebook.test' + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': 'r4-service-key',
      'x-receptionist-called-number': '+61412345678',
    },
    body: JSON.stringify(body),
  })
}

describe('receptionist final operation boundaries', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.bookingFindUnique.mockResolvedValue(booking)
    mocks.txBookingUpdateMany.mockResolvedValue({ count: 1 })
    mocks.txBookingFindUnique.mockResolvedValue(booking)
    mocks.transaction.mockImplementation((callback: (client: any) => Promise<unknown>) => callback(tx))
    mocks.bindCustomerProof.mockImplementation(async ({ booking, action }: any) => ({
      ok: true, userId: 'customer-1', bookingId: booking.id, action,
      proof: { proofId: 'proof-1', tokenHash: 'd'.repeat(64), customerUserId: 'customer-1', bookingId: booking.id, action, expiresAt: new Date(Date.now() + 60_000) },
    }))
    mocks.consumeCustomerProof.mockResolvedValue({ ok: true, userId: 'customer-1' })
    mocks.authorizeFinalProvider.mockResolvedValue({ ok: true, providerId: 'provider-1' })
    mocks.validateBookingSubmission.mockResolvedValue({ ok: true })
    mocks.calculateCancellationRefund.mockResolvedValue({
      calculatedAt: new Date(), refundPercentage: 0, refundAmount: 0,
      hoursNotice: 48, isPast: false, isNonRefundable: false, lateWindowHours: 24,
    })
    mocks.rescheduleService.mockImplementation(async (...args: any[]) => {
      const finalAuthorization = args[4]
      if (finalAuthorization) await finalAuthorization(tx, booking)
      return { ...booking, startTime: new Date('2027-02-11T03:00:00.000Z') }
    })
  })

  it('rejects a phone lifecycle request missing its trusted final context before consuming customer proof', async () => {
    mocks.authorizeFinalProvider.mockResolvedValueOnce({
      ok: false,
      status: 401,
      error: 'Trusted receptionist context is invalid.',
    })

    const response = await cancelBooking(
      request('/api/public/bookings/booking-1/cancel', {
        email: 'customer@example.test',
        verificationToken: 'cancel.' + 'a'.repeat(64),
      }),
      { params: { id: 'booking-1' } },
    )

    expect(response.status).toBe(401)
    expect(mocks.bindCustomerProof).not.toHaveBeenCalled()
    expect(mocks.consumeCustomerProof).not.toHaveBeenCalled()
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('rechecks cancellation authorization in the mutation transaction and rejects a reassigned line', async () => {
    mocks.authorizeFinalProvider
      .mockResolvedValueOnce({ ok: true, providerId: 'provider-1' })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        error: 'The provider line was reassigned.',
      })

    const response = await cancelBooking(
      request('/api/public/bookings/booking-1/cancel', {
        email: 'customer@example.test',
        verificationToken: 'cancel.' + 'b'.repeat(64),
      }),
      { params: { id: 'booking-1' } },
    )

    expect(response.status).toBe(403)
    expect(mocks.authorizeFinalProvider).toHaveBeenCalledTimes(2)
    expect(mocks.authorizeFinalProvider.mock.calls[1][3]).toBe(tx)
    expect(mocks.bindCustomerProof).toHaveBeenCalledOnce()
    expect(mocks.consumeCustomerProof).not.toHaveBeenCalled()
    expect(mocks.txBookingUpdateMany).not.toHaveBeenCalled()
  })

  it('rolls back proof consumption when the guarded cancellation mutation fails', async () => {
    let consumed = false
    mocks.consumeCustomerProof.mockImplementation(async (_input: any, transactionClient: any) => {
      expect(transactionClient).toBe(tx)
      consumed = true
      return { ok: true, userId: 'customer-1' }
    })
    mocks.transaction.mockImplementation(async (callback: (client: any) => Promise<unknown>) => {
      const before = consumed
      try {
        return await callback(tx)
      } catch (error) {
        consumed = before
        throw error
      }
    })
    mocks.txBookingUpdateMany.mockResolvedValueOnce({ count: 0 })

    const response = await cancelBooking(
      request('/api/public/bookings/booking-1/cancel', {
        email: 'customer@example.test',
        verificationToken: 'cancel.' + 'e'.repeat(64),
      }),
      { params: { id: 'booking-1' } },
    )

    expect(response.status).toBe(400)
    expect(mocks.consumeCustomerProof).toHaveBeenCalledOnce()
    expect(consumed).toBe(false)
    expect(mocks.transaction.mock.calls[0][1]).toMatchObject({ isolationLevel: 'Serializable' })
  })

  it('passes rescheduling authorization into the existing lifecycle service transaction and rejects revoked entitlement', async () => {
    mocks.authorizeFinalProvider
      .mockResolvedValueOnce({ ok: true, providerId: 'provider-1' })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        error: 'The receptionist entitlement was revoked.',
      })

    const response = await rescheduleBooking(
      request('/api/public/bookings/booking-1/reschedule', {
        email: 'customer@example.test',
        verificationToken: 'reschedule.' + 'c'.repeat(64),
        newDate: '2027-02-11',
        newTime: '11:00',
      }),
      { params: { id: 'booking-1' } },
    )

    expect(response.status).toBe(403)
    expect(mocks.authorizeFinalProvider).toHaveBeenCalledTimes(2)
    expect(mocks.authorizeFinalProvider.mock.calls[1][3]).toBe(tx)
    expect(mocks.bindCustomerProof).toHaveBeenCalledOnce()
    expect(mocks.consumeCustomerProof).not.toHaveBeenCalled()
    expect(mocks.rescheduleService).toHaveBeenCalledOnce()
  })
})
