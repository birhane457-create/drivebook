import { createHash } from 'node:crypto'
import { prisma } from '@/lib/prisma'

export type BookingLifecycleAction = 'cancel' | 'reschedule'
export type BookingLifecycleProofDatabase = any

export type BoundBookingLifecycleProof = {
  proofId: string
  tokenHash: string
  customerUserId: string
  bookingId: string
  action: BookingLifecycleAction
  expiresAt: Date
}

function hashVerificationToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function matchesBinding(record: any, expected: Omit<BoundBookingLifecycleProof, 'proofId' | 'tokenHash'>) {
  return Boolean(record) &&
    record.customerUserId === expected.customerUserId &&
    record.bookingId === expected.bookingId &&
    record.action === expected.action &&
    new Date(record.expiresAt).getTime() === expected.expiresAt.getTime() &&
    new Date(record.expiresAt).getTime() > Date.now() &&
    record.consumedAt === null
}

/**
 * Persist an OTP proof's booking/action binding before mutation. The source
 * token is stored only as a SHA-256 hash; its 256-bit random secret is never
 * written to PostgreSQL. A unique hash makes binding idempotent for the same
 * request and prevents one OTP proof from being attached to another booking.
 */
export async function bindBookingLifecycleProof(input: {
  verificationToken: string
  customerUserId: string
  bookingId: string
  action: BookingLifecycleAction
  expiresAt: Date
}, db: BookingLifecycleProofDatabase = prisma): Promise<BoundBookingLifecycleProof | null> {
  const { verificationToken, customerUserId, bookingId, action, expiresAt } = input
  if (
    !/^(cancel|reschedule)\.[a-f0-9]{64}$/i.test(verificationToken) ||
    verificationToken.split('.', 1)[0].toLowerCase() !== action ||
    !customerUserId.trim() || customerUserId.length > 128 ||
    !bookingId.trim() || bookingId.length > 128 ||
    !(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime()) ||
    expiresAt.getTime() <= Date.now()
  ) return null

  const tokenHash = hashVerificationToken(verificationToken)
  const expected = { customerUserId, bookingId, action, expiresAt }

  try {
    const now = new Date()
    // Expired rows no longer authorize anything; the indexed sweep keeps this
    // short-lived proof table from accumulating indefinitely during normal use.
    await db.bookingLifecycleProof.deleteMany({ where: { expiresAt: { lte: now } } })
    const record = await db.bookingLifecycleProof.create({
      data: { tokenHash, ...expected },
      select: { id: true, tokenHash: true, customerUserId: true, bookingId: true, action: true, expiresAt: true },
    })
    return {
      proofId: record.id,
      tokenHash: record.tokenHash,
      customerUserId: record.customerUserId,
      bookingId: record.bookingId,
      action: record.action,
      expiresAt: new Date(record.expiresAt),
    }
  } catch (error) {
    if ((error as any)?.code !== 'P2002') throw error

    // A lost response or concurrent same-binding request may retry. Only return
    // the existing proof when every binding claim is identical and unconsumed.
    const record = await db.bookingLifecycleProof.findUnique({
      where: { tokenHash },
      select: { id: true, tokenHash: true, customerUserId: true, bookingId: true, action: true, expiresAt: true, consumedAt: true },
    })
    if (!matchesBinding(record, expected)) return null
    return {
      proofId: record.id,
      tokenHash: record.tokenHash,
      customerUserId: record.customerUserId,
      bookingId: record.bookingId,
      action: record.action,
      expiresAt: new Date(record.expiresAt),
    }
  }
}

/**
 * Atomically consume a previously bound proof inside the same PostgreSQL
 * transaction as the booking mutation. A later transaction failure rolls this
 * update back, leaving the proof bound but retryable until its original expiry.
 */
export async function consumeBookingLifecycleProof(input: BoundBookingLifecycleProof, tx: BookingLifecycleProofDatabase) {
  if (input.expiresAt.getTime() <= Date.now()) return false
  const result = await tx.bookingLifecycleProof.updateMany({
    where: {
      id: input.proofId,
      tokenHash: input.tokenHash,
      customerUserId: input.customerUserId,
      bookingId: input.bookingId,
      action: input.action,
      expiresAt: { gt: new Date() },
      consumedAt: null,
    },
    data: { consumedAt: new Date() },
  })
  return result.count === 1
}