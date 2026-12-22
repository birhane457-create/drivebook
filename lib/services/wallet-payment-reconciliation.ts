import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { requireStripePaymentIntentId } from '@/lib/services/stripe-payment-intent'

export type WalletPaymentHoldStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'RETRY_WAIT'
  | 'MANUAL_REVIEW'
  | 'RESOLVED'
  | 'CLOSED_NO_PAYMENT'

export type WalletPaymentHoldSourceType = 'CHECKOUT_SESSION' | 'WALLET_TOPUP'

export const WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS = 8
export const WALLET_PAYMENT_HOLD_LEASE_MS = 5 * 60 * 1000
export const WALLET_PAYMENT_HOLD_RETRY_DELAYS_MS = [
  5 * 60 * 1000,
  15 * 60 * 1000,
  30 * 60 * 1000,
  60 * 60 * 1000,
  3 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
  12 * 60 * 60 * 1000,
] as const

const ALLOWED_TRANSITIONS: Record<WalletPaymentHoldStatus, readonly WalletPaymentHoldStatus[]> = {
  PENDING: ['PROCESSING', 'MANUAL_REVIEW'],
  PROCESSING: ['RETRY_WAIT', 'MANUAL_REVIEW', 'RESOLVED', 'CLOSED_NO_PAYMENT'],
  RETRY_WAIT: ['PROCESSING', 'MANUAL_REVIEW'],
  MANUAL_REVIEW: ['RETRY_WAIT', 'CLOSED_NO_PAYMENT'],
  RESOLVED: [],
  CLOSED_NO_PAYMENT: [],
}

export type WalletPaymentHoldInput = {
  sourceType: WalletPaymentHoldSourceType
  sourceId: string
  checkoutSessionId?: string | null
  paymentIntentId?: string | null
  userId?: string | null
  walletId?: string | null
  amountMinor?: bigint | null
  currency?: string | null
  reason: string
  snapshot: Record<string, unknown>
}

export class WalletPaymentHoldConflictError extends Error {
  readonly code = 'WALLET_PAYMENT_HOLD_SOURCE_CONFLICT'

  constructor() {
    super('A reconciliation hold already exists with different payment details')
    this.name = 'WalletPaymentHoldConflictError'
  }
}

export function canTransitionWalletPaymentHold(
  from: WalletPaymentHoldStatus,
  to: WalletPaymentHoldStatus,
) {
  return ALLOWED_TRANSITIONS[from].includes(to)
}

export function planWalletPaymentHoldFailure(input: {
  attemptCount: number
  permanent: boolean
  now?: Date
}): { status: 'RETRY_WAIT' | 'MANUAL_REVIEW'; nextAttemptAt: Date | null } {
  const { attemptCount, permanent, now = new Date() } = input
  if (
    permanent ||
    !Number.isInteger(attemptCount) ||
    attemptCount < 1 ||
    attemptCount >= WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS
  ) {
    return { status: 'MANUAL_REVIEW', nextAttemptAt: null }
  }

  const delay = WALLET_PAYMENT_HOLD_RETRY_DELAYS_MS[attemptCount - 1]
  if (delay === undefined) return { status: 'MANUAL_REVIEW', nextAttemptAt: null }
  return { status: 'RETRY_WAIT', nextAttemptAt: new Date(now.getTime() + delay) }
}

type JsonSnapshot = null | boolean | number | string | JsonSnapshot[] | { [key: string]: JsonSnapshot }

function normalizeJsonSnapshot(value: unknown, seen = new Set<object>()): JsonSnapshot {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Snapshot numbers must be finite')
    return value
  }
  if (typeof value !== 'object') throw new Error('Snapshot contains a non-JSON value')
  if (seen.has(value)) throw new Error('Snapshot cannot contain cycles')
  seen.add(value)

  if (Array.isArray(value)) {
    if (Object.getOwnPropertySymbols(value).length > 0) throw new Error('Snapshot arrays cannot contain symbol keys')
    const names = Object.getOwnPropertyNames(value)
    if (names.length !== value.length + 1 || !names.includes('length')) {
      throw new Error('Snapshot arrays cannot be sparse or contain extra properties')
    }
    const items: JsonSnapshot[] = []
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor || !('value' in descriptor) || descriptor.enumerable !== true) {
        throw new Error('Snapshot arrays must contain enumerable data elements only')
      }
      items.push(normalizeJsonSnapshot(descriptor.value, seen))
    }
    seen.delete(value)
    return items
  }

  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('Snapshot objects must be plain JSON objects')
  }
  if (Object.getOwnPropertySymbols(value).length > 0) throw new Error('Snapshot objects cannot contain symbol keys')

  const input = value as Record<string, unknown>
  const ownNames = Object.getOwnPropertyNames(value)
  const enumerableKeys = Object.keys(input)
  if (ownNames.length !== enumerableKeys.length) {
    throw new Error('Snapshot objects cannot contain non-enumerable properties')
  }
  const output: Record<string, JsonSnapshot> = Object.create(null)
  for (const key of enumerableKeys.sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key)
    if (!descriptor || !('value' in descriptor) || descriptor.enumerable !== true) {
      throw new Error('Snapshot objects must contain enumerable data properties only')
    }
    output[key] = normalizeJsonSnapshot(descriptor.value, seen)
  }
  seen.delete(value)
  return output
}

export function canonicalizeWalletPaymentSnapshot(value: unknown) {
  const normalized = normalizeJsonSnapshot(value)
  if (normalized === null || Array.isArray(normalized) || typeof normalized !== 'object') {
    throw new Error('Wallet payment snapshot must be a JSON object')
  }
  return { normalized, canonical: JSON.stringify(normalized) }
}

function sameHoldIdentity(existing: any, input: WalletPaymentHoldInput, inputSnapshot: string) {
  let existingSnapshot: string
  try {
    existingSnapshot = canonicalizeWalletPaymentSnapshot(existing.snapshot).canonical
  } catch {
    return false
  }
  return existing.sourceType === input.sourceType &&
    existing.sourceId === input.sourceId &&
    (existing.checkoutSessionId ?? null) === (input.checkoutSessionId ?? null) &&
    (existing.paymentIntentId ?? null) === (input.paymentIntentId ?? null) &&
    (existing.userId ?? null) === (input.userId ?? null) &&
    (existing.walletId ?? null) === (input.walletId ?? null) &&
    (existing.amountMinor == null ? null : String(existing.amountMinor)) ===
      (input.amountMinor == null ? null : String(input.amountMinor)) &&
    (existing.currency ?? null) === (input.currency ?? null) &&
    existing.reason === input.reason &&
    existingSnapshot === inputSnapshot
}

function holdModel(db: any) {
  const model = db.walletPaymentReconciliationHold
  if (!model) throw new Error('Wallet payment reconciliation migration is not applied')
  return model
}

/**
 * Create one durable hold per stable source. A P2002 is accepted only if the
 * existing row has the exact same immutable payment snapshot. Webhook event IDs
 * remain in WebhookEvent and are intentionally not the hold identity.
 */
export async function createOrGetWalletPaymentHold(
  input: WalletPaymentHoldInput,
  db: any = prisma,
) {
  if (
    typeof input.sourceId !== 'string' ||
    !input.sourceId.trim() ||
    input.sourceId !== input.sourceId.trim() ||
    typeof input.reason !== 'string' ||
    !input.reason.trim()
  ) {
    throw new Error('Hold source and reason are required')
  }
  if (input.sourceType !== 'CHECKOUT_SESSION' && input.sourceType !== 'WALLET_TOPUP') {
    throw new Error('Unsupported wallet payment hold source type')
  }
  if (input.sourceType === 'CHECKOUT_SESSION') {
    if (
      typeof input.checkoutSessionId !== 'string' ||
      !input.checkoutSessionId.trim() ||
      input.checkoutSessionId !== input.checkoutSessionId.trim() ||
      input.sourceId !== input.checkoutSessionId
    ) {
      throw new Error('Checkout Session holds must use the Checkout Session ID as their canonical source ID')
    }
  } else if (input.checkoutSessionId != null) {
    throw new Error('Wallet top-up holds cannot use a Checkout Session ID')
  }
  if (input.paymentIntentId != null) requireStripePaymentIntentId(input.paymentIntentId)
  if (input.amountMinor != null && input.amountMinor.toString().startsWith('-')) {
    throw new Error('Hold amount cannot be negative')
  }
  const snapshot = canonicalizeWalletPaymentSnapshot(input.snapshot)

  const model = holdModel(db)
  // createMany(skipDuplicates) reports a uniqueness collision without raising
  // P2002. That matters when this helper runs inside a PostgreSQL transaction:
  // catching P2002 there would leave the transaction aborted, so the following
  // identity read could not safely run. The subsequent read accepts a collision
  // only when the complete immutable source snapshot is identical.
  const inserted = await model.createMany({
    data: [{
      ...input,
      status: 'PENDING',
      attemptCount: 0,
      nextAttemptAt: new Date(),
      snapshot: snapshot.normalized as any,
    }],
    skipDuplicates: true,
  })
  const existing = await model.findUnique({
    where: { sourceType_sourceId: { sourceType: input.sourceType, sourceId: input.sourceId } },
  })
  if (inserted.count === 1) {
    if (!existing || !sameHoldIdentity(existing, input, snapshot.canonical)) {
      throw new WalletPaymentHoldConflictError()
    }
    return existing
  }
  if (!existing || !sameHoldIdentity(existing, input, snapshot.canonical)) {
    throw new WalletPaymentHoldConflictError()
  }
  return existing
}

/**
 * Claim one eligible hold with an atomic compare-and-set. Expired PROCESSING
 * rows can be reclaimed; each claim gets a fresh fencing token.
 */
export async function claimWalletPaymentHold(
  id: string,
  db: any = prisma,
) {
  const model = holdModel(db)
  const leaseToken = randomUUID()
  const eligibleAt = (time: Date) => [
    { status: 'PENDING', nextAttemptAt: { lte: time } },
    { status: 'RETRY_WAIT', nextAttemptAt: { lte: time } },
    { status: 'PROCESSING', leaseExpiresAt: { lte: time } },
  ]

  // A crashed worker still consumes an automatic attempt. Escalate an expired
  // eighth attempt instead of reclaiming it for an unintended ninth try.
  const escalationTime = new Date()
  await model.updateMany({
    where: {
      id,
      attemptCount: { gte: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS },
      OR: eligibleAt(escalationTime),
    },
    data: {
      status: 'MANUAL_REVIEW',
      leaseToken: null,
      leaseExpiresAt: null,
      lastErrorCode: 'AUTO_ATTEMPTS_EXHAUSTED',
      lastErrorAt: escalationTime,
    },
  })

  const now = new Date()
  const leaseExpiresAt = new Date(now.getTime() + WALLET_PAYMENT_HOLD_LEASE_MS)
  const claimed = await model.updateMany({
    where: {
      id,
      attemptCount: { lt: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS },
      OR: eligibleAt(now),
    },
    data: {
      status: 'PROCESSING',
      leaseToken,
      leaseExpiresAt,
      lastAttemptAt: now,
      attemptCount: { increment: 1 },
    },
  })
  if (claimed.count !== 1) return null

  const hold = await model.findUnique({ where: { id } })
  if (!hold || hold.leaseToken !== leaseToken || hold.status !== 'PROCESSING') return null
  return hold
}

/** Claim a bounded batch of due holds. Each candidate is re-claimed by the CAS above. */
export async function claimNextWalletPaymentHolds(db: any = prisma, limit = 20) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Wallet hold batch size must be from 1 to 100')
  const model = holdModel(db)
  const now = new Date()
  const candidates = await model.findMany({
    where: {
      OR: [
        { status: 'PENDING', nextAttemptAt: { lte: now } },
        { status: 'RETRY_WAIT', nextAttemptAt: { lte: now } },
        { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
      ],
    },
    orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
    take: limit,
    select: { id: true },
  })
  const claimed = []
  for (const candidate of candidates) {
    const hold = await claimWalletPaymentHold(candidate.id, db)
    if (hold) claimed.push(hold)
  }
  return claimed
}

/** Move due/crashed eighth attempts to Finance/Admin review and return new IDs for alerting. */
export async function escalateExhaustedWalletPaymentHolds(db: any = prisma) {
  const model = holdModel(db)
  const now = new Date()
  const candidates = await model.findMany({
    where: {
      attemptCount: { gte: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS },
      OR: [
        { status: 'PENDING', nextAttemptAt: { lte: now } },
        { status: 'RETRY_WAIT', nextAttemptAt: { lte: now } },
        { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
      ],
    },
    select: { id: true },
    take: 100,
  })
  const escalated: string[] = []
  for (const candidate of candidates) {
    const result = await model.updateMany({
      where: {
        id: candidate.id,
        attemptCount: { gte: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS },
        OR: [
          { status: 'PENDING', nextAttemptAt: { lte: now } },
          { status: 'RETRY_WAIT', nextAttemptAt: { lte: now } },
          { status: 'PROCESSING', leaseExpiresAt: { lte: now } },
        ],
      },
      data: {
        status: 'MANUAL_REVIEW',
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: 'AUTO_ATTEMPTS_EXHAUSTED',
        lastErrorAt: now,
      },
    })
    if (result.count === 1) escalated.push(candidate.id)
  }
  return escalated
}

/**
 * Must run in the same PostgreSQL transaction as wallet posting. A false result
 * means the caller must throw so those financial writes roll back.
 */
export async function completeWalletPaymentHoldInTx(input: {
  id: string
  leaseToken: string
  resolution?: Record<string, unknown>
}, tx: any) {
  const now = new Date()
  const resolution = input.resolution === undefined
    ? undefined
    : canonicalizeWalletPaymentSnapshot(input.resolution).normalized
  const result = await holdModel(tx).updateMany({
    where: {
      id: input.id,
      status: 'PROCESSING',
      leaseToken: input.leaseToken,
      leaseExpiresAt: { gt: now },
    },
    data: {
      status: 'RESOLVED',
      resolvedAt: now,
      ...(resolution === undefined ? {} : { resolvedMetadata: resolution as any }),
      leaseToken: null,
      leaseExpiresAt: null,
    },
  })
  return result.count === 1
}

/** Close a fenced hold only after Stripe confirms the Checkout Session was not paid. */
export async function closeWalletPaymentHoldNoPaymentInTx(input: {
  id: string
  leaseToken: string
  resolution?: Record<string, unknown>
}, tx: any) {
  const now = new Date()
  const resolution = canonicalizeWalletPaymentSnapshot(input.resolution ?? { result: 'NO_PAYMENT' }).normalized
  const result = await holdModel(tx).updateMany({
    where: {
      id: input.id,
      status: 'PROCESSING',
      leaseToken: input.leaseToken,
      leaseExpiresAt: { gt: now },
    },
    data: {
      status: 'CLOSED_NO_PAYMENT',
      resolvedAt: now,
      resolvedMetadata: resolution as any,
      leaseToken: null,
      leaseExpiresAt: null,
    },
  })
  return result.count === 1
}

/**
 * Release a currently owned lease after a non-successful resolution attempt.
 * Permanent errors and the eighth automatic attempt are escalated for finance
 * review; no unverified event is silently marked resolved.
 */
export async function deferWalletPaymentHold(input: {
  id: string
  leaseToken: string
  errorCode: string
  permanent?: boolean
}, db: any = prisma) {
  const model = holdModel(db)
  const now = new Date()
  const ownedLease = await model.findFirst({
    where: {
      id: input.id,
      status: 'PROCESSING',
      leaseToken: input.leaseToken,
      leaseExpiresAt: { gt: now },
    },
    select: { attemptCount: true },
  })
  if (!ownedLease) return null

  const decision = planWalletPaymentHoldFailure({
    attemptCount: ownedLease.attemptCount,
    permanent: input.permanent ?? false,
    now,
  })
  const errorCode = /^[A-Z0-9_:-]{1,64}$/.test(input.errorCode) ? input.errorCode : 'UNCLASSIFIED'
  const updateTime = new Date()
  const result = await model.updateMany({
    where: {
      id: input.id,
      status: 'PROCESSING',
      leaseToken: input.leaseToken,
      leaseExpiresAt: { gt: updateTime },
      attemptCount: ownedLease.attemptCount,
    },
    data: {
      status: decision.status,
      nextAttemptAt: decision.nextAttemptAt ?? updateTime,
      lastErrorCode: errorCode,
      lastErrorAt: updateTime,
      leaseToken: null,
      leaseExpiresAt: null,
    },
  })
  return result.count === 1 ? decision : null
}

/** Caller must authenticate the actor and verify Finance/Admin authorization. */
export async function requeueWalletPaymentHoldAfterReview(input: {
  id: string
  actorUserId: string
  actorRole: 'ADMIN' | 'FINANCE'
  reason: string
  now?: Date
}, db: any = prisma) {
  if (!input.actorUserId.trim() || !input.reason.trim()) throw new Error('Reviewer and resolution reason are required')
  if (input.actorRole !== 'ADMIN' && input.actorRole !== 'FINANCE') throw new Error('Finance/Admin authorization required')
  const now = input.now ?? new Date()
  return db.$transaction(async (tx: any) => {
    const result = await holdModel(tx).updateMany({
      where: { id: input.id, status: 'MANUAL_REVIEW' },
      data: {
        status: 'RETRY_WAIT',
        attemptCount: 0,
        nextAttemptAt: now,
        leaseToken: null,
        leaseExpiresAt: null,
        reviewedByUserId: input.actorUserId,
        reviewReason: input.reason.trim(),
        reviewedAt: now,
      },
    })
    if (result.count !== 1) return false

    await tx.walletPaymentHoldReview.create({
      data: {
        holdId: input.id,
        reviewerUserId: input.actorUserId,
        action: 'REQUEUE_FOR_RETRY',
        reason: input.reason.trim(),
        fromStatus: 'MANUAL_REVIEW',
        toStatus: 'RETRY_WAIT',
        createdAt: now,
      },
    })
    return true
  })
}
