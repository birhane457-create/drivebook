import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { bindBookingLifecycleProof, consumeBookingLifecycleProof } from '../lifecycle-proofs'
import { assertSessionBookingMutationAccess } from '../session-booking-authorization'

const token = `cancel.${'a'.repeat(64)}`
const expiresAt = new Date(Date.now() + 60_000)
const binding = {
  verificationToken: token,
  customerUserId: 'customer-user-1',
  bookingId: 'booking-1',
  action: 'cancel' as const,
  expiresAt,
}

describe('booking lifecycle proof binding and consumption', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects a token whose purpose does not match the requested action', async () => {
    const create = vi.fn()
    const db = { bookingLifecycleProof: { create, deleteMany: vi.fn() } }
    await expect(bindBookingLifecycleProof({ ...binding, action: 'reschedule' }, db)).resolves.toBeNull()
    expect(create).not.toHaveBeenCalled()
  })

  it('stores only a hash of the source token and returns the exact binding', async () => {
    const record = {
      id: 'proof-1', tokenHash: 'c'.repeat(64), customerUserId: binding.customerUserId,
      bookingId: binding.bookingId, action: binding.action, expiresAt,
    }
    const create = vi.fn().mockResolvedValue(record)
    const db = { bookingLifecycleProof: { create, deleteMany: vi.fn().mockResolvedValue({ count: 0 }) } }
    await expect(bindBookingLifecycleProof(binding, db)).resolves.toEqual({
      proofId: 'proof-1', tokenHash: 'c'.repeat(64), customerUserId: binding.customerUserId,
      bookingId: binding.bookingId, action: 'cancel', expiresAt,
    })
    expect(create.mock.calls[0][0].data.tokenHash).not.toBe(token)
    expect(create.mock.calls[0][0].data).toMatchObject({
      customerUserId: binding.customerUserId, bookingId: binding.bookingId, action: 'cancel',
    })
  })

  it('accepts a duplicate only when every immutable binding matches and is unconsumed', async () => {
    const record = {
      id: 'proof-existing', tokenHash: 'd'.repeat(64), customerUserId: binding.customerUserId,
      bookingId: binding.bookingId, action: binding.action, expiresAt, consumedAt: null,
    }
    const db = { bookingLifecycleProof: {
      create: vi.fn().mockRejectedValue({ code: 'P2002' }),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      findUnique: vi.fn().mockResolvedValue(record),
    } }
    await expect(bindBookingLifecycleProof(binding, db)).resolves.toMatchObject({
      proofId: 'proof-existing', customerUserId: binding.customerUserId,
      bookingId: binding.bookingId, action: 'cancel',
    })
    await expect(bindBookingLifecycleProof({ ...binding, bookingId: 'booking-other' }, db)).resolves.toBeNull()
  })

  it('consumes a proof with a conditional single-row update and rejects replay', async () => {
    const proof = {
      proofId: 'proof-1', tokenHash: 'e'.repeat(64), customerUserId: binding.customerUserId,
      bookingId: binding.bookingId, action: 'cancel' as const, expiresAt,
    }
    const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    const tx = { bookingLifecycleProof: { updateMany } }
    await expect(consumeBookingLifecycleProof(proof, tx)).resolves.toBe(true)
    await expect(consumeBookingLifecycleProof(proof, tx)).resolves.toBe(false)
    expect(updateMany.mock.calls[0][0].where).toMatchObject({
      id: 'proof-1', tokenHash: 'e'.repeat(64), bookingId: 'booking-1', action: 'cancel', consumedAt: null,
    })
  })

  it('allows at most one concurrent consumer of the same proof', async () => {
    const proof = {
      proofId: 'proof-concurrent', tokenHash: 'b'.repeat(64), customerUserId: binding.customerUserId,
      bookingId: binding.bookingId, action: binding.action, expiresAt,
    }
    let consumed = false
    const updateMany = vi.fn(async () => {
      if (consumed) return { count: 0 }
      consumed = true
      return { count: 1 }
    })
    const tx = { bookingLifecycleProof: { updateMany } }

    const results = await Promise.all([
      consumeBookingLifecycleProof(proof, tx),
      consumeBookingLifecycleProof(proof, tx),
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
    expect(updateMany).toHaveBeenCalledTimes(2)
  })

  it('does not attempt database consumption after proof expiry', async () => {
    const updateMany = vi.fn()
    const proof = {
      proofId: 'proof-expired', tokenHash: 'f'.repeat(64), customerUserId: 'customer-user-1',
      bookingId: 'booking-1', action: 'cancel' as const, expiresAt: new Date(Date.now() - 1),
    }
    await expect(consumeBookingLifecycleProof(proof, { bookingLifecycleProof: { updateMany } })).resolves.toBe(false)
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('rechecks provider ownership against current booking and user records', async () => {
    const tx = { user: { findUnique: vi.fn().mockResolvedValue({
      id: 'provider-user-1', role: 'provider', providerId: 'provider-1',
    }) } }
    const booking = { providerId: 'provider-2', provider: { userId: 'provider-user-2' } }
    await expect(assertSessionBookingMutationAccess(tx, booking, {
      userId: 'provider-user-1', mode: 'provider', expectedProviderId: 'provider-1',
    })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })
})
