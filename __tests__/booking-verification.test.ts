import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getOtpProof: vi.fn(),
  bindReadProof: vi.fn(),
  bindLifecycleRecord: vi.fn(),
  consumeLifecycleRecord: vi.fn(),
}))

vi.mock('@/lib/otp/challenges', () => ({
  bindPublicBookingReadVerificationToken: mocks.bindReadProof,
  getPublicBookingVerificationToken: mocks.getOtpProof,
}))
vi.mock('@/lib/booking/lifecycle-proofs', () => ({
  bindBookingLifecycleProof: mocks.bindLifecycleRecord,
  consumeBookingLifecycleProof: mocks.consumeLifecycleRecord,
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import {
  bindCustomerBookingLifecycleProof,
  consumeCustomerBookingLifecycleProof,
  validateCustomerBookingReadProof,
} from '@/lib/booking/verification'

const token = 'cancel.' + 'a'.repeat(64)
const rescheduleToken = 'reschedule.' + 'b'.repeat(64)
const bookingId = 'booking-owner-1'
const userId = 'customer-1'

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: bookingId,
    providerId: 'provider-1',
    customer: {
      userId,
      phone: '0400 111 222',
      user: { id: userId, email: 'owner@example.test' },
    },
    ...overrides,
  }
}

function boundProof(overrides: Record<string, unknown> = {}) {
  return {
    proofId: 'proof-1',
    tokenHash: 'f'.repeat(64),
    customerUserId: userId,
    bookingId,
    action: 'cancel',
    expiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  }
}

describe('customer booking verification and durable lifecycle binding', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getOtpProof.mockResolvedValue({ userId, purpose: 'cancel', expiresAt: Date.now() + 60_000 })
    mocks.bindReadProof.mockResolvedValue({
      userId,
      bookingId,
      purpose: 'read',
      sourcePurpose: 'cancel',
      expiresAt: Date.now() + 60_000,
    })
    mocks.bindLifecycleRecord.mockResolvedValue(boundProof())
    mocks.consumeLifecycleRecord.mockResolvedValue(true)
  })

  it('allows reusable read verification only for the verified booking owner', async () => {
    await expect(validateCustomerBookingReadProof({ booking: booking(), verificationToken: token }))
      .resolves.toEqual({ ok: true, userId })
    expect(mocks.bindReadProof).toHaveBeenCalledWith({ verificationToken: token, bookingId, userId })
  })

  it('rejects missing, malformed, expired and wrong-customer read proof', async () => {
    await expect(validateCustomerBookingReadProof({ booking: booking() }))
      .resolves.toMatchObject({ ok: false, status: 401 })
    await expect(validateCustomerBookingReadProof({ booking: booking(), verificationToken: 'bad' }))
      .resolves.toMatchObject({ ok: false, status: 403 })

    mocks.bindReadProof.mockResolvedValueOnce(null)
    await expect(validateCustomerBookingReadProof({ booking: booking(), verificationToken: token }))
      .resolves.toMatchObject({ ok: false, status: 403 })

    await expect(validateCustomerBookingReadProof({
      booking: booking({ customer: { userId: 'another-user', phone: '', user: { id: 'another-user' } } }),
      verificationToken: token,
    })).resolves.toMatchObject({ ok: false, status: 403 })
    await expect(validateCustomerBookingReadProof({ booking: booking(), verificationToken: token, email: 'other@example.test' }))
      .resolves.toMatchObject({ ok: false, status: 403 })
  })

  it('binds lifecycle proof to verified customer, exact booking, action and expiry without consuming it', async () => {
    const result = await bindCustomerBookingLifecycleProof({ booking: booking(), action: 'cancel', verificationToken: token })
    expect(result).toMatchObject({ ok: true, userId, bookingId, action: 'cancel', proof: { proofId: 'proof-1' } })
    expect(mocks.getOtpProof).toHaveBeenCalledWith(token)
    expect(mocks.bindLifecycleRecord).toHaveBeenCalledWith(expect.objectContaining({
      verificationToken: token,
      customerUserId: userId,
      bookingId,
      action: 'cancel',
    }), expect.anything())
    expect(mocks.consumeLifecycleRecord).not.toHaveBeenCalled()
  })

  it('rejects wrong customer, wrong booking binding, wrong action and expired OTP proof', async () => {
    await expect(bindCustomerBookingLifecycleProof({
      booking: booking({ customer: { userId: 'other', phone: '', user: { id: 'other' } } }),
      action: 'cancel',
      verificationToken: token,
    })).resolves.toMatchObject({ ok: false, status: 403 })
    // The booking's owner is internally consistent but differs from the OTP's
    // verified user, so the token claim must be checked before refusing to bind.
    expect(mocks.getOtpProof).toHaveBeenCalledWith(token)
    expect(mocks.bindLifecycleRecord).not.toHaveBeenCalled()

    await expect(bindCustomerBookingLifecycleProof({
      booking: booking(), action: 'reschedule', verificationToken: token,
    })).resolves.toMatchObject({ ok: false, status: 403 })

    mocks.bindLifecycleRecord.mockResolvedValueOnce(null)
    await expect(bindCustomerBookingLifecycleProof({
      booking: booking({ id: 'booking-owner-2' }), action: 'cancel', verificationToken: token,
    })).resolves.toMatchObject({ ok: false, status: 403 })

    mocks.getOtpProof.mockResolvedValueOnce({ userId, purpose: 'cancel', expiresAt: Date.now() - 1 })
    await expect(bindCustomerBookingLifecycleProof({
      booking: booking(), action: 'cancel', verificationToken: token,
    })).resolves.toMatchObject({ ok: false, status: 403 })
  })

  it('requires the same owner, booking and action when consuming inside the transaction', async () => {
    const proof = boundProof()
    await expect(consumeCustomerBookingLifecycleProof({
      booking: booking(), action: 'cancel', userId, proof,
    }, { bookingLifecycleProof: {} })).resolves.toEqual({ ok: true, userId })
    expect(mocks.consumeLifecycleRecord).toHaveBeenCalledWith(proof, { bookingLifecycleProof: {} })

    await expect(consumeCustomerBookingLifecycleProof({
      booking: booking({ id: 'booking-owner-2' }), action: 'cancel', userId, proof,
    }, {})).resolves.toMatchObject({ ok: false, status: 403 })
    await expect(consumeCustomerBookingLifecycleProof({
      booking: booking(), action: 'reschedule', userId, proof,
    }, {})).resolves.toMatchObject({ ok: false, status: 403 })
    await expect(consumeCustomerBookingLifecycleProof({
      booking: booking(), action: 'cancel', userId: 'wrong-user', proof,
    }, {})).resolves.toMatchObject({ ok: false, status: 403 })
  })

  it('rejects a replay when PostgreSQL reports that the proof is already consumed', async () => {
    mocks.consumeLifecycleRecord.mockResolvedValueOnce(false)
    await expect(consumeCustomerBookingLifecycleProof({
      booking: booking(), action: 'cancel', userId, proof: boundProof(),
    }, {})).resolves.toMatchObject({ ok: false, status: 403 })
  })
})
