import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  bookingFindUnique: vi.fn(),
  transaction: vi.fn(),
  platformSettingsFindFirst: vi.fn(),
  bindProof: vi.fn(),
  consumeProof: vi.fn(),
  authorize: vi.fn(),
  validateSubmission: vi.fn(),
  rescheduleBooking: vi.fn(),
  notifChannels: vi.fn(),
  events: [] as string[],
  failCancelMutation: false,
  failRescheduleMutation: false,
  lastTransactionState: null as null | { proofConsumed: boolean; bookingMutated: boolean },
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    booking: { findUnique: (...args: unknown[]) => mocks.bookingFindUnique(...args) },
    platformSettings: { findFirst: (...args: unknown[]) => mocks.platformSettingsFindFirst(...args) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    $transaction: (callback: (tx: unknown) => Promise<unknown>) => mocks.transaction(callback),
  },
}))

vi.mock('@/lib/booking/verification', () => ({
  bindCustomerBookingLifecycleProof: (...args: unknown[]) => mocks.bindProof(...args),
  consumeCustomerBookingLifecycleProof: (...args: unknown[]) => mocks.consumeProof(...args),
}))

vi.mock('@/lib/voice/final-receptionist-authorization', () => ({
  authorizeFinalReceptionistProvider: (...args: unknown[]) => mocks.authorize(...args),
}))

vi.mock('@/lib/booking/validateBookingSubmission', () => ({
  validateBookingSubmission: (...args: unknown[]) => mocks.validateSubmission(...args),
}))

vi.mock('@/lib/services/booking-service', () => ({
  rescheduleBooking: (...args: unknown[]) => mocks.rescheduleBooking(...args),
}))

vi.mock('@/lib/config/platform-settings', () => ({
  getNotifChannels: (...args: unknown[]) => mocks.notifChannels(...args),
}))

vi.mock('@/lib/services/notifications', () => ({
  notifyBookingRescheduled: vi.fn(),
  notifyClientBookingRescheduled: vi.fn(),
}))

vi.mock('@/lib/services/waiting-list-notify', () => ({ notifyWaitingList: vi.fn() }))
vi.mock('@/lib/utils/timezone', () => ({
  resolveTimezone: () => 'Australia/Perth',
  timezoneFromState: () => 'Australia/Perth',
  DEFAULT_TIMEZONE: 'Australia/Perth',
  localDateTimeToUTC: (date: string, time: string) => new Date(`${date}T${time}:00.000Z`),
}))

import { NextRequest } from 'next/server'
import { POST as cancelBooking } from '@/app/api/public/bookings/[id]/cancel/route'
import { POST as rescheduleBookingRoute } from '@/app/api/public/bookings/[id]/reschedule/route'

const validCancelToken = `cancel.${'a'.repeat(64)}`
const validRescheduleToken = `reschedule.${'b'.repeat(64)}`
const proof = {
  proofId: 'proof-1', tokenHash: 'c'.repeat(64), customerUserId: 'customer-user-1',
  bookingId: 'booking-1', action: 'cancel' as const, expiresAt: new Date(Date.now() + 60_000),
}

function bookingFixture() {
  return {
    id: 'booking-1',
    providerId: 'provider-1',
    status: 'CONFIRMED',
    startTime: new Date('2099-03-01T10:00:00Z'),
    endTime: new Date('2099-03-01T11:00:00Z'),
    price: 100,
    isPaid: false,
    notes: '',
    customer: { id: 'customer-1', userId: 'customer-user-1', phone: '+61400000000', name: 'Customer', user: { id: 'customer-user-1', email: 'customer@example.test' } },
    provider: { id: 'provider-1', userId: 'provider-user-1', name: 'Provider', timezone: 'Australia/Perth', state: 'WA', user: {} },
  }
}

function makeTx() {
  const state = { proofConsumed: false, bookingMutated: false }
  mocks.lastTransactionState = state
  const tx = {
    state,
    booking: {
      findUnique: vi.fn(async () => ({
        id: 'booking-1', providerId: 'provider-1', status: 'CONFIRMED',
        customer: { userId: 'customer-user-1' },
      })),
      updateMany: vi.fn(async () => {
        mocks.events.push('booking-mutation')
        if (mocks.failCancelMutation) return { count: 0 }
        state.bookingMutated = true
        return { count: 1 }
      }),
    },
  }
  return tx
}

function request(path: string, body: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('public booking lifecycle proof routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.events = []
    mocks.failCancelMutation = false
    mocks.failRescheduleMutation = false
    mocks.lastTransactionState = null
    mocks.bookingFindUnique.mockResolvedValue(bookingFixture())
    mocks.platformSettingsFindFirst.mockResolvedValue({ lateCancellationWindowHours: 24 })
    mocks.authorize.mockImplementation(async () => {
      mocks.events.push('final-authorization')
      return { ok: true, providerId: null }
    })
    mocks.bindProof.mockResolvedValue({ ok: true, userId: 'customer-user-1', bookingId: 'booking-1', action: 'cancel', proof })
    mocks.consumeProof.mockImplementation(async (_input: unknown, tx: { state: { proofConsumed: boolean } }) => {
      mocks.events.push('proof-consumption')
      tx.state.proofConsumed = true
      return { ok: true, userId: 'customer-user-1' }
    })
    mocks.transaction.mockImplementation(async (callback: (tx: ReturnType<typeof makeTx>) => Promise<unknown>) => {
      const tx = makeTx()
      try {
        return await callback(tx)
      } catch (error) {
        // Model the database transaction contract: failed callbacks roll back
        // both proof consumption and booking changes.
        tx.state.proofConsumed = false
        tx.state.bookingMutated = false
        throw error
      }
    })
    mocks.validateSubmission.mockResolvedValue({ ok: true })
    mocks.notifChannels.mockReturnValue({ inApp: false })
    mocks.rescheduleBooking.mockImplementation(async (...args: unknown[]) => {
      const beforeMutation = args[4] as (tx: ReturnType<typeof makeTx>, booking: ReturnType<typeof bookingFixture>) => Promise<void>
      return mocks.transaction(async (tx: ReturnType<typeof makeTx>) => {
        await beforeMutation(tx, bookingFixture())
        mocks.events.push('booking-mutation')
        if (mocks.failRescheduleMutation) {
          throw Object.assign(new Error('concurrent mutation'), { code: 'CONCURRENT_RESCHEDULE' })
        }
        tx.state.bookingMutated = true
        return { ...bookingFixture(), startTime: new Date('2099-03-02T10:00:00Z') }
      })
    })
  })

  it('loads the no-database network guard before route tests', async () => {
    await expect(fetch('http://network-guard-probe.invalid'))
      .rejects.toMatchObject({ code: 'ERR_AI_NODB_NETWORK_BLOCKED' })
  })

  it('rejects a missing proof before cancellation starts', async () => {
    mocks.bindProof.mockResolvedValue({ ok: false, status: 401, error: 'A verified customer proof is required.' })
    const response = await cancelBooking(request('/api/public/bookings/booking-1/cancel', { email: 'customer@example.test' }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(401)
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('does not let a legacy resetToken-shaped value bypass purpose-proof binding', async () => {
    mocks.bindProof.mockResolvedValue({ ok: false, status: 403, error: 'Verification token is invalid or has the wrong purpose.' })
    const response = await cancelBooking(request('/api/public/bookings/booking-1/cancel', {
      email: 'customer@example.test', verificationToken: 'legacy-reset-token',
    }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(403)
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.bookingFindUnique).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['cancel', validCancelToken],
    ['reschedule', validRescheduleToken],
  ] as const)('rejects a syntactically valid never-issued %s token before any booking mutation', async (action, token) => {
    mocks.bindProof.mockResolvedValue({ ok: false, status: 403, error: 'Verification token is invalid or expired.' })
    const response = action === 'cancel'
      ? await cancelBooking(request('/api/public/bookings/booking-1/cancel', {
          email: 'customer@example.test', verificationToken: token,
        }), { params: { id: 'booking-1' } })
      : await rescheduleBookingRoute(request('/api/public/bookings/booking-1/reschedule', {
          email: 'customer@example.test', verificationToken: token,
          newDate: '2099-03-02', newTime: '10:00',
        }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(403)
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.rescheduleBooking).not.toHaveBeenCalled()
    expect(mocks.consumeProof).not.toHaveBeenCalled()
    expect(mocks.lastTransactionState).toBeNull()
    expect(mocks.events).toEqual([])
  })

  it('rechecks provider authorization, consumes the cancel proof and mutates in that order', async () => {
    const response = await cancelBooking(request('/api/public/bookings/booking-1/cancel', {
      email: 'customer@example.test', verificationToken: validCancelToken,
    }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(200)
    expect(mocks.events).toEqual(['final-authorization', 'proof-consumption', 'booking-mutation'])
    expect(mocks.lastTransactionState).toEqual({ proofConsumed: true, bookingMutated: true })
    expect(mocks.bindProof).toHaveBeenCalledWith(expect.objectContaining({ action: 'cancel', verificationToken: validCancelToken }))
  })

  it('rolls proof consumption back when the cancellation compare-and-set fails', async () => {
    mocks.failCancelMutation = true
    const response = await cancelBooking(request('/api/public/bookings/booking-1/cancel', {
      email: 'customer@example.test', verificationToken: validCancelToken,
    }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(400)
    expect(mocks.events).toEqual(['final-authorization', 'proof-consumption', 'booking-mutation'])
    expect(mocks.lastTransactionState).toEqual({ proofConsumed: false, bookingMutated: false })
  })

  it('runs reschedule authorization and proof consumption through the service transaction hook', async () => {
    mocks.bindProof.mockResolvedValue({
      ok: true, userId: 'customer-user-1', bookingId: 'booking-1', action: 'reschedule',
      proof: { ...proof, action: 'reschedule' },
    })
    const response = await rescheduleBookingRoute(request('/api/public/bookings/booking-1/reschedule', {
      email: 'customer@example.test', verificationToken: validRescheduleToken,
      newDate: '2099-03-02', newTime: '10:00',
    }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(200)
    expect(mocks.events).toEqual(['final-authorization', 'proof-consumption', 'booking-mutation'])
    expect(mocks.bindProof).toHaveBeenCalledWith(expect.objectContaining({ action: 'reschedule', verificationToken: validRescheduleToken }))
    expect(mocks.rescheduleBooking).toHaveBeenCalledWith(
      'booking-1', expect.any(Object), 'customer-user-1', 'CLIENT', expect.any(Function),
    )
  })

  it('rolls reschedule proof consumption back when the booking mutation fails', async () => {
    mocks.bindProof.mockResolvedValue({
      ok: true, userId: 'customer-user-1', bookingId: 'booking-1', action: 'reschedule',
      proof: { ...proof, action: 'reschedule' },
    })
    mocks.failRescheduleMutation = true
    const response = await rescheduleBookingRoute(request('/api/public/bookings/booking-1/reschedule', {
      email: 'customer@example.test', verificationToken: validRescheduleToken,
      newDate: '2099-03-02', newTime: '10:00',
    }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(409)
    expect(mocks.events).toEqual(['final-authorization', 'proof-consumption', 'booking-mutation'])
    expect(mocks.lastTransactionState).toEqual({ proofConsumed: false, bookingMutated: false })
  })

  it('does not consume or reschedule when final provider authorization fails', async () => {
    mocks.bindProof.mockResolvedValue({
      ok: true, userId: 'customer-user-1', bookingId: 'booking-1', action: 'reschedule',
      proof: { ...proof, action: 'reschedule' },
    })
    mocks.authorize.mockImplementation(async () => {
      mocks.events.push('final-authorization')
      return { ok: false, status: 403, error: 'Provider action disabled.' }
    })
    const response = await rescheduleBookingRoute(request('/api/public/bookings/booking-1/reschedule', {
      email: 'customer@example.test', verificationToken: validRescheduleToken,
      newDate: '2099-03-02', newTime: '10:00',
    }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(403)
    expect(mocks.events).toEqual(['final-authorization'])
    expect(mocks.lastTransactionState).toEqual({ proofConsumed: false, bookingMutated: false })
  })

  it('does not execute cancellation when final provider authorization fails', async () => {
    mocks.authorize.mockImplementation(async () => {
      mocks.events.push('final-authorization')
      return { ok: false, status: 403, error: 'Provider action disabled.' }
    })
    const response = await cancelBooking(request('/api/public/bookings/booking-1/cancel', {
      email: 'customer@example.test', verificationToken: validCancelToken,
    }), { params: { id: 'booking-1' } })

    expect(response.status).toBe(403)
    expect(mocks.consumeProof).not.toHaveBeenCalled()
    expect(mocks.lastTransactionState).toEqual({ proofConsumed: false, bookingMutated: false })
  })
})
