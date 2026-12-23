import { beforeEach, describe, expect, it, vi } from 'vitest'

const otp = vi.hoisted(() => ({ getToken: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/otp/challenges', () => ({
  bindPublicBookingReadVerificationToken: vi.fn(),
  getPublicBookingVerificationToken: (...args: unknown[]) => otp.getToken(...args),
}))

import {
  bindCustomerBookingLifecycleProof,
  consumeCustomerBookingLifecycleProof,
} from '../verification'

const cancelToken = `cancel.${'d'.repeat(64)}`
const rescheduleToken = `reschedule.${'e'.repeat(64)}`
const expiresAt = new Date(Date.now() + 60_000)

function ownedBooking(overrides: { id?: string; userId?: string } = {}) {
  const userId = overrides.userId ?? 'customer-user-1'
  return {
    id: overrides.id ?? 'booking-1',
    customer: {
      userId,
      phone: '+61400000000',
      user: { id: userId, email: 'customer@example.test' },
    },
  }
}

describe('customer lifecycle proof binding and consumption', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects a missing proof and a legacy resetToken value', async () => {
    const db = { bookingLifecycleProof: { deleteMany: vi.fn(), create: vi.fn() } }

    await expect(bindCustomerBookingLifecycleProof({ booking: ownedBooking(), action: 'cancel' }, db))
      .resolves.toMatchObject({ ok: false, status: 401 })
    await expect(bindCustomerBookingLifecycleProof({
      booking: ownedBooking(), action: 'cancel', verificationToken: 'legacy-reset-token',
    }, db)).resolves.toMatchObject({ ok: false, status: 403 })

    expect(otp.getToken).not.toHaveBeenCalled()
    expect(db.bookingLifecycleProof.create).not.toHaveBeenCalled()
  })

  it('binds a valid OTP purpose token to the account owner, booking and action', async () => {
    otp.getToken.mockResolvedValue({
      userId: 'customer-user-1', purpose: 'cancel', expiresAt: expiresAt.getTime(),
    })
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'proof-valid', ...data,
    }))
    const db = { bookingLifecycleProof: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create } }

    const result = await bindCustomerBookingLifecycleProof({
      booking: ownedBooking(), action: 'cancel', verificationToken: cancelToken,
    }, db)

    expect(result).toMatchObject({ ok: true, userId: 'customer-user-1', bookingId: 'booking-1', action: 'cancel' })
    expect(create.mock.calls[0][0].data).toMatchObject({
      customerUserId: 'customer-user-1', bookingId: 'booking-1', action: 'cancel', expiresAt,
    })
    expect(create.mock.calls[0][0].data.tokenHash).not.toBe(cancelToken)
  })

  it.each([
    ['cancel', cancelToken],
    ['reschedule', rescheduleToken],
  ] as const)('rejects a syntactically valid never-issued %s token before creating a lifecycle proof', async (action, token) => {
    otp.getToken.mockResolvedValue(null)
    const create = vi.fn()
    const db = { bookingLifecycleProof: { deleteMany: vi.fn(), create } }

    await expect(bindCustomerBookingLifecycleProof({
      booking: ownedBooking(), action, verificationToken: token,
    }, db)).resolves.toMatchObject({ ok: false, status: 403 })

    expect(otp.getToken).toHaveBeenCalledWith(token)
    expect(db.bookingLifecycleProof.create).not.toHaveBeenCalled()
  })

  it('rejects a proof for the wrong action, customer or expiry', async () => {
    const create = vi.fn()
    const db = { bookingLifecycleProof: { deleteMany: vi.fn(), create } }

    await expect(bindCustomerBookingLifecycleProof({
      booking: ownedBooking(), action: 'reschedule', verificationToken: cancelToken,
    }, db)).resolves.toMatchObject({ ok: false, status: 403 })

    otp.getToken.mockResolvedValueOnce({ userId: 'someone-else', purpose: 'cancel', expiresAt: Date.now() + 60_000 })
    await expect(bindCustomerBookingLifecycleProof({
      booking: ownedBooking(), action: 'cancel', verificationToken: cancelToken,
    }, db)).resolves.toMatchObject({ ok: false, status: 403 })

    otp.getToken.mockResolvedValueOnce({ userId: 'customer-user-1', purpose: 'cancel', expiresAt: Date.now() - 1 })
    await expect(bindCustomerBookingLifecycleProof({
      booking: ownedBooking(), action: 'cancel', verificationToken: cancelToken,
    }, db)).resolves.toMatchObject({ ok: false, status: 403 })

    expect(create).not.toHaveBeenCalled()
  })

  it('rejects a token already bound to a different booking or already consumed', async () => {
    otp.getToken.mockResolvedValue({ userId: 'customer-user-1', purpose: 'cancel', expiresAt: expiresAt.getTime() })
    const create = vi.fn().mockRejectedValue({ code: 'P2002' })
    const findUnique = vi.fn()
    const db = { bookingLifecycleProof: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }), create, findUnique } }

    findUnique.mockResolvedValueOnce({
      id: 'proof-other-booking', tokenHash: 'a'.repeat(64), customerUserId: 'customer-user-1',
      bookingId: 'booking-other', action: 'cancel', expiresAt, consumedAt: null,
    })
    await expect(bindCustomerBookingLifecycleProof({
      booking: ownedBooking(), action: 'cancel', verificationToken: cancelToken,
    }, db)).resolves.toMatchObject({ ok: false, status: 403 })

    findUnique.mockResolvedValueOnce({
      id: 'proof-used', tokenHash: 'a'.repeat(64), customerUserId: 'customer-user-1',
      bookingId: 'booking-1', action: 'cancel', expiresAt, consumedAt: new Date(),
    })
    await expect(bindCustomerBookingLifecycleProof({
      booking: ownedBooking(), action: 'cancel', verificationToken: cancelToken,
    }, db)).resolves.toMatchObject({ ok: false, status: 403 })
  })

  it.each([
    ['wrong customer', { userId: 'someone-else' }, 'cancel'],
    ['wrong booking', { id: 'booking-other' }, 'cancel'],
    ['wrong action', {}, 'reschedule'],
  ] as const)('rejects consumption for %s without updating the proof', async (_label, bookingOverride, action) => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 })
    const proof = {
      proofId: 'proof-1', tokenHash: 'a'.repeat(64), customerUserId: 'customer-user-1',
      bookingId: 'booking-1', action: 'cancel' as const, expiresAt,
    }
    const result = await consumeCustomerBookingLifecycleProof({
      booking: ownedBooking(bookingOverride),
      action,
      userId: 'customer-user-1',
      proof,
    }, { bookingLifecycleProof: { updateMany } })

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('rejects a replay when the conditional update reports the proof was already consumed', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 })
    const proof = {
      proofId: 'proof-1', tokenHash: 'a'.repeat(64), customerUserId: 'customer-user-1',
      bookingId: 'booking-1', action: 'cancel' as const, expiresAt,
    }
    const result = await consumeCustomerBookingLifecycleProof({
      booking: ownedBooking(), action: 'cancel', userId: 'customer-user-1', proof,
    }, { bookingLifecycleProof: { updateMany } })

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(updateMany).toHaveBeenCalledTimes(1)
  })
})
