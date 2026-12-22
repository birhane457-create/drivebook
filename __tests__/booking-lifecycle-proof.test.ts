import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import {
  bindBookingLifecycleProof,
  consumeBookingLifecycleProof,
  type BoundBookingLifecycleProof,
} from '@/lib/booking/lifecycle-proofs'

const token = 'cancel.' + 'c'.repeat(64)
const expiresAt = new Date(Date.now() + 60_000)

function proof(overrides: Partial<BoundBookingLifecycleProof> = {}): BoundBookingLifecycleProof {
  return {
    proofId: 'proof-1',
    tokenHash: createHash('sha256').update(token).digest('hex'),
    customerUserId: 'customer-1',
    bookingId: 'booking-1',
    action: 'cancel',
    expiresAt,
    ...overrides,
  }
}

function makeDb() {
  const rows = new Map<string, any>()
  let nextId = 0
  const db = {
    bookingLifecycleProof: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async ({ data }: any) => {
        if (rows.has(data.tokenHash)) throw Object.assign(new Error('unique'), { code: 'P2002' })
        const row = { id: `proof-${++nextId}`, ...data, consumedAt: null }
        rows.set(data.tokenHash, row)
        return row
      }),
      findUnique: vi.fn(async ({ where }: any) => rows.get(where.tokenHash) ?? null),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const row = rows.get(where.tokenHash)
        if (
          !row || row.id !== where.id || row.customerUserId !== where.customerUserId ||
          row.bookingId !== where.bookingId || row.action !== where.action ||
          row.consumedAt !== null || row.expiresAt <= where.expiresAt.gt
        ) return { count: 0 }
        row.consumedAt = data.consumedAt
        return { count: 1 }
      }),
    },
  }
  return { db, rows }
}

describe('durable booking lifecycle proofs', () => {
  it('stores only a hash and binds the verified user, booking, action and source expiry', async () => {
    const { db, rows } = makeDb()
    const result = await bindBookingLifecycleProof({
      verificationToken: token,
      customerUserId: 'customer-1',
      bookingId: 'booking-1',
      action: 'cancel',
      expiresAt,
    }, db)

    expect(result).toMatchObject({
      proofId: 'proof-1',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      customerUserId: 'customer-1',
      bookingId: 'booking-1',
      action: 'cancel',
      expiresAt,
    })
    expect(JSON.stringify([...rows.values()])).not.toContain(token)
    expect(db.bookingLifecycleProof.deleteMany).toHaveBeenCalledOnce()
  })

  it('allows an idempotent same-binding retry but rejects rebinding to another booking/action', async () => {
    const { db } = makeDb()
    const first = await bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-1', action: 'cancel', expiresAt,
    }, db)
    const retry = await bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-1', action: 'cancel', expiresAt,
    }, db)
    const otherBooking = await bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-2', action: 'cancel', expiresAt,
    }, db)
    const otherAction = await bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-1', action: 'reschedule', expiresAt,
    }, db)

    expect(retry?.proofId).toBe(first?.proofId)
    expect(otherBooking).toBeNull()
    expect(otherAction).toBeNull()
  })

  it('rejects malformed, wrong-purpose and expired proofs without database writes', async () => {
    const { db } = makeDb()
    await expect(bindBookingLifecycleProof({
      verificationToken: 'malformed', customerUserId: 'customer-1', bookingId: 'booking-1', action: 'cancel', expiresAt,
    }, db)).resolves.toBeNull()
    await expect(bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-1', action: 'reschedule', expiresAt,
    }, db)).resolves.toBeNull()
    await expect(bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-1', action: 'cancel', expiresAt: new Date(Date.now() - 1),
    }, db)).resolves.toBeNull()
    expect(db.bookingLifecycleProof.create).not.toHaveBeenCalled()
  })

  it('lets only one concurrent conditional consume succeed and rejects replay', async () => {
    const { db } = makeDb()
    const bound = await bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-1', action: 'cancel', expiresAt,
    }, db)
    const results = await Promise.all([
      consumeBookingLifecycleProof(bound!, db),
      consumeBookingLifecycleProof(bound!, db),
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await consumeBookingLifecycleProof(bound!, db)).toBe(false)
  })

  it('rejects wrong-customer, wrong-booking, wrong-action and expired consumption attempts', async () => {
    const { db } = makeDb()
    const bound = await bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-1', action: 'cancel', expiresAt,
    }, db)

    await expect(consumeBookingLifecycleProof({ ...bound!, customerUserId: 'other-customer' }, db)).resolves.toBe(false)
    await expect(consumeBookingLifecycleProof({ ...bound!, bookingId: 'other-booking' }, db)).resolves.toBe(false)
    await expect(consumeBookingLifecycleProof({ ...bound!, action: 'reschedule' }, db)).resolves.toBe(false)
    await expect(consumeBookingLifecycleProof({ ...bound!, expiresAt: new Date(Date.now() - 1) }, db)).resolves.toBe(false)
    expect(db.bookingLifecycleProof.updateMany).toHaveBeenCalledTimes(3)
  })

  it('rolls proof consumption back with a failed mutation and permits a same-action retry', async () => {
    const { db, rows } = makeDb()
    const bound = await bindBookingLifecycleProof({
      verificationToken: token, customerUserId: 'customer-1', bookingId: 'booking-1', action: 'cancel', expiresAt,
    }, db)
    const transaction = async <T>(work: (tx: any) => Promise<T>) => {
      const before = structuredClone([...rows.entries()])
      try {
        return await work(db)
      } catch (error) {
        rows.clear()
        for (const [key, value] of before) rows.set(key, value)
        throw error
      }
    }

    await expect(transaction(async tx => {
      expect(await consumeBookingLifecycleProof(bound!, tx)).toBe(true)
      throw new Error('booking mutation failed')
    })).rejects.toThrow('booking mutation failed')

    expect(await consumeBookingLifecycleProof(bound!, db)).toBe(true)
  })
})
