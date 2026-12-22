import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  bookingFindUnique: vi.fn(),
  slotReservationFindFirst: vi.fn(),
  validateReadProof: vi.fn(),
  providerAuthorization: vi.fn(),
  calculateCancellationRefund: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    booking: { findUnique: mocks.bookingFindUnique },
    slotReservation: { findFirst: mocks.slotReservationFindFirst },
    platformSettings: { findFirst: vi.fn().mockResolvedValue({ lateCancellationWindowHours: 24 }) },
  },
}))

vi.mock('@/lib/booking/verification', () => ({
  validateCustomerBookingReadProof: mocks.validateReadProof,
}))

vi.mock('@/lib/voice/final-receptionist-authorization', () => ({
  authorizeFinalReceptionistProvider: mocks.providerAuthorization,
}))

vi.mock('@/lib/services/booking-service', () => ({
  calculateCancellationRefund: mocks.calculateCancellationRefund,
}))

import { GET as getBookingDetails } from '@/app/api/public/bookings/[id]/route'
import { GET as getBookingTimeline } from '@/app/api/public/bookings/[id]/timeline/route'
import { GET as getPaymentSummary } from '@/app/api/public/bookings/[id]/payment-summary/route'
import { GET as getPaymentStatus } from '@/app/api/public/bookings/[id]/payment-status/route'
import { GET as getCancellationPolicy } from '@/app/api/public/bookings/[id]/cancellation-policy/route'

const validReadToken = 'login.' + 'd'.repeat(64)

function readProof(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    userId: 'customer-1',
    bookingId: 'booking-1',
    purpose: 'read',
    sourcePurpose: 'login',
    expiresAt: Date.now() + 60_000,
    ...overrides,
  }
}

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    status: 'CONFIRMED',
    providerId: 'provider-1',
    customerId: 'customer-row-1',
    customerName: 'Customer One',
    customerPhone: '0400111222',
    pickupAddress: '1 Example Street',
    price: 80,
    packageTotalPaid: null,
    isPackageBooking: false,
    packageHours: null,
    packageHoursRemaining: null,
    isPaid: false,
    isNonRefundable: false,
    startTime: new Date(Date.now() + 24 * 60 * 60_000),
    endTime: new Date(Date.now() + 25 * 60 * 60_000),
    createdAt: new Date(Date.now() - 60_000),
    updatedAt: new Date(),
    paidAt: null,
    cancelledAt: null,
    checkInTime: null,
    checkOutTime: null,
    rescheduleCount: 0,
    paymentToken: 'payment-token-1',
    duration: 1,
    expiresAt: null,
    provider: {
      id: 'provider-1',
      name: 'Instructor One',
      phone: '0400999888',
      hourlyRate: 80,
      timezone: 'Australia/Perth',
      state: 'WA',
      profileImage: null,
      averageRating: 5,
      totalReviews: 1,
      businessName: 'Instructor One',
      user: { email: 'instructor@example.test' },
    },
    customer: {
      id: 'customer-row-1',
      name: 'Customer One',
      phone: '0400111222',
      userId: 'customer-1',
      user: { id: 'customer-1', email: 'customer@example.test' },
    },
    ...overrides,
  }
}

describe('public booking customer self-service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.bookingFindUnique.mockResolvedValue(booking())
    mocks.slotReservationFindFirst.mockResolvedValue(null)
    mocks.validateReadProof.mockResolvedValue(readProof())
    mocks.providerAuthorization.mockResolvedValue({ ok: true, providerId: null })
    mocks.calculateCancellationRefund.mockResolvedValue({
      calculatedAt: new Date(), refundPercentage: 50, refundAmount: 40,
      hoursNotice: 30, isPast: false, isNonRefundable: false, lateWindowHours: 24,
    })
  })

  it('rejects booking-ID-only and phone-only detail access before reading a record', async () => {
    const requests = [
      new NextRequest('http://localhost/api/public/bookings/booking-1'),
      new NextRequest('http://localhost/api/public/bookings/booking-1?phone=0400111222'),
    ]
    for (const request of requests) {
      const response = await getBookingDetails(request, { params: { id: 'booking-1' } })
      expect(response.status).toBe(401)
    }
    expect(mocks.bookingFindUnique).not.toHaveBeenCalled()
  })

  it('does not disclose details for malformed, expired, wrong-customer, or wrong-booking proofs', async () => {
    const cases = [
      { token: 'malformed', proof: { ok: false, status: 404 } },
      { token: validReadToken, proof: { ok: false, status: 404 } },
      { token: validReadToken, proof: { ok: false, status: 404, userId: 'customer-2' } },
      { token: validReadToken, proof: { ok: false, status: 404, bookingId: 'another-booking' } },
    ]
    for (const item of cases) {
      mocks.bookingFindUnique.mockResolvedValue(booking())
      mocks.validateReadProof.mockResolvedValue(item.proof)
      const response = await getBookingDetails(
        new NextRequest('http://localhost/api/public/bookings/booking-1', {
          headers: { 'x-verification-token': item.token },
        }),
        { params: { id: 'booking-1' } },
      )
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'Booking not found' })
    }
  })

  it('allows a valid read proof to be reused only for its bound booking', async () => {
    mocks.bookingFindUnique.mockResolvedValue(booking())
    mocks.validateReadProof.mockResolvedValue(readProof())
    const request = () => new NextRequest('http://localhost/api/public/bookings/booking-1', {
      headers: { 'x-verification-token': validReadToken },
    })

    const first = await getBookingDetails(request(), { params: { id: 'booking-1' } })
    const second = await getBookingDetails(request(), { params: { id: 'booking-1' } })
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect((await first.json()).pickupLocation).toBe('1 Example Street')
    expect(mocks.validateReadProof).toHaveBeenCalledTimes(2)
    expect(mocks.validateReadProof).toHaveBeenCalledWith({
      booking: expect.objectContaining({ id: 'booking-1' }),
      verificationToken: validReadToken,
    })
  })

  it('requires a read proof for timeline access while preserving payment-token access', async () => {
    const missing = await getBookingTimeline(
      new NextRequest('http://localhost/api/public/bookings/booking-1/timeline'),
      { params: { id: 'booking-1' } },
    )
    expect(missing.status).toBe(401)

    mocks.validateReadProof.mockResolvedValue({ ok: false, status: 404, userId: 'customer-2' })
    const wrongOwner = await getBookingTimeline(
      new NextRequest('http://localhost/api/public/bookings/booking-1/timeline', {
        headers: { 'x-verification-token': validReadToken },
      }),
      { params: { id: 'booking-1' } },
    )
    expect(wrongOwner.status).toBe(404)

    const paymentAccess = await getBookingTimeline(
      new NextRequest('http://localhost/api/public/bookings/booking-1/timeline?token=payment-token-1'),
      { params: { id: 'booking-1' } },
    )
    expect(paymentAccess.status).toBe(200)
  })

  it('preserves payment-summary and payment-status access with the booking payment token', async () => {
    mocks.bookingFindUnique.mockResolvedValue(booking({ status: 'PENDING_PAYMENT' }))
    const summary = await getPaymentSummary(
      new NextRequest('http://localhost/api/public/bookings/booking-1/payment-summary?token=payment-token-1'),
      { params: { id: 'booking-1' } },
    )
    expect(summary.status).toBe(200)
    expect((await summary.json()).total).toBe(80)

    const status = await getPaymentStatus(
      new NextRequest('http://localhost/api/public/bookings/booking-1/payment-status?token=payment-token-1'),
      { params: { id: 'booking-1' } },
    )
    expect(status.status).toBe(200)
    expect((await status.json()).paymentStatus).toBe('pending')

    const missing = await getPaymentSummary(
      new NextRequest('http://localhost/api/public/bookings/booking-1/payment-summary'),
      { params: { id: 'booking-1' } },
    )
    expect(missing.status).toBe(401)
  })

  it('uses the shared refund calculator for the cancellation-policy preview', async () => {
    mocks.bookingFindUnique.mockResolvedValue(booking({ isPaid: true, provider: { paymentMode: 'PLATFORM' } }))
    const response = await getCancellationPolicy(
      new NextRequest('http://localhost/api/public/bookings/booking-1/cancellation-policy', {
        headers: { 'x-verification-token': validReadToken },
      }),
      { params: { id: 'booking-1' } },
    )

    expect(response.status).toBe(200)
    expect(mocks.calculateCancellationRefund).toHaveBeenCalledOnce()
    expect((await response.json()).refundAmount).toBe(40)
  })
})
