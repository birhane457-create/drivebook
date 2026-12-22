import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { prisma } from '@/lib/prisma'
import {
  claimWalletPaymentHold,
  completeWalletPaymentHoldInTx,
  createOrGetWalletPaymentHold,
  deferWalletPaymentHold,
  WalletPaymentHoldConflictError,
  WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS,
} from '@/lib/services/wallet-payment-reconciliation'

const EXPECTED_DATABASE = 'drivebook_test_m3_1r'
const loopbackHosts = new Set(['127.0.0.1', '::1'])
const createdHoldIds: string[] = []
let connectedAndVerified = false

function normalizedPath(value: string) {
  return path.resolve(value).replace(/\\/g, '/').toLowerCase()
}

function assertDedicatedLocalTargetBeforeConnection() {
  const rawUrl = process.env.TEST_DATABASE_URL
  const expectedDataDirectory = process.env.M3_1R_TEST_DATA_DIRECTORY
  if (!rawUrl || !expectedDataDirectory) {
    throw new Error('M3-1R persistence tests require TEST_DATABASE_URL and M3_1R_TEST_DATA_DIRECTORY.')
  }

  const url = new URL(rawUrl)
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const databaseName = decodeURIComponent(url.pathname.slice(1))
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol.toLowerCase()) ||
    !loopbackHosts.has(hostname) ||
    url.port !== '5432' ||
    databaseName !== EXPECTED_DATABASE
  ) {
    throw new Error('M3-1R persistence tests require the exact disposable localhost database drivebook_test_m3_1r.')
  }
  if (!path.isAbsolute(expectedDataDirectory)) {
    throw new Error('M3_1R_TEST_DATA_DIRECTORY must identify the preverified PostgreSQL data directory.')
  }
  return { hostname, expectedDataDirectory }
}

const holdModel = () => (prisma as any).walletPaymentReconciliationHold
const reviewModel = () => (prisma as any).walletPaymentHoldReview

function holdInput(sessionId: string) {
  return {
    sourceType: 'CHECKOUT_SESSION' as const,
    sourceId: sessionId,
    checkoutSessionId: sessionId,
    paymentIntentId: null,
    userId: null,
    walletId: null,
    amountMinor: 12500n,
    currency: 'aud',
    reason: 'MISSING_PAYMENT_INTENT',
    snapshot: { test: true, sessionId },
  }
}

async function createTestHold() {
  const sessionId = `cs_m31r_${randomUUID().replace(/-/g, '')}`
  const hold = await createOrGetWalletPaymentHold(holdInput(sessionId), prisma as any)
  createdHoldIds.push(hold.id)
  return hold
}

describe('wallet payment hold persistence and fencing', () => {
  beforeAll(async () => {
    const target = assertDedicatedLocalTargetBeforeConnection()
    await prisma.$connect()
    const rows = await (prisma as any).$queryRaw`
      SELECT current_database() AS database_name,
             inet_server_addr()::text AS server_address,
             inet_server_port() AS server_port,
             current_setting('data_directory') AS data_directory
    `
    const identity = rows[0]
    const serverAddress = String(identity?.server_address ?? '').replace(/^\[|\]$/g, '')
    const serverIsLoopback = serverAddress.toLowerCase() === target.hostname
    const identityMatches =
      identity?.database_name === EXPECTED_DATABASE &&
      Number(identity?.server_port) === 5432 &&
      serverIsLoopback &&
      normalizedPath(String(identity?.data_directory ?? '')) === normalizedPath(target.expectedDataDirectory)

    if (!identityMatches) {
      await prisma.$disconnect()
      throw new Error('M3-1R persistence tests stopped: the connected PostgreSQL identity did not match the preverified local target.')
    }
    connectedAndVerified = true
  }, 30000)

  afterAll(async () => {
    if (!connectedAndVerified) return
    if (createdHoldIds.length > 0) {
      await reviewModel().deleteMany({ where: { holdId: { in: createdHoldIds } } })
      await holdModel().deleteMany({ where: { id: { in: createdHoldIds } } })
    }
    await prisma.$disconnect()
  }, 30000)

  it('creates one canonical Checkout Session hold under concurrent duplicate delivery', async () => {
    const sessionId = `cs_m31r_${randomUUID().replace(/-/g, '')}`
    const input = holdInput(sessionId)
    const [first, second] = await Promise.all([
      createOrGetWalletPaymentHold(input, prisma as any),
      createOrGetWalletPaymentHold(input, prisma as any),
    ])
    createdHoldIds.push(first.id)

    expect(first.id).toBe(second.id)
    expect(await holdModel().count({ where: { sourceType: 'CHECKOUT_SESSION', sourceId: sessionId } })).toBe(1)
    await expect(createOrGetWalletPaymentHold({ ...input, reason: 'DIFFERENT_REASON' }, prisma as any))
      .rejects.toBeInstanceOf(WalletPaymentHoldConflictError)
    await expect(createOrGetWalletPaymentHold({ ...input, snapshot: { test: true, sessionId, amount: 1 } }, prisma as any))
      .rejects.toBeInstanceOf(WalletPaymentHoldConflictError)
  })

  it('allows only one concurrent worker to claim an eligible hold', async () => {
    const hold = await createTestHold()
    const claims = await Promise.all([
      claimWalletPaymentHold(hold.id, prisma as any),
      claimWalletPaymentHold(hold.id, prisma as any),
    ])

    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(await holdModel().count({ where: { id: hold.id, status: 'PROCESSING', attemptCount: 1 } })).toBe(1)
  })

  it('rejects expired and superseded lease tokens, and permits only the current token to defer', async () => {
    const hold = await createTestHold()
    const firstClaim = await claimWalletPaymentHold(hold.id, prisma as any)
    expect(firstClaim).toBeTruthy()

    await holdModel().update({
      where: { id: hold.id },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    })
    const expiredCompletion = await prisma.$transaction((tx) => completeWalletPaymentHoldInTx({
      id: hold.id,
      leaseToken: firstClaim!.leaseToken,
      resolution: { evidence: 'stale-worker' },
    }, tx as any))
    const expiredDeferral = await deferWalletPaymentHold({
      id: hold.id,
      leaseToken: firstClaim!.leaseToken,
      errorCode: 'STALE_WORKER',
    }, prisma as any)
    expect(expiredCompletion).toBe(false)
    expect(expiredDeferral).toBeNull()

    const secondClaim = await claimWalletPaymentHold(hold.id, prisma as any)
    expect(secondClaim).toBeTruthy()
    expect(secondClaim!.leaseToken).not.toBe(firstClaim!.leaseToken)

    const staleCompletion = await prisma.$transaction((tx) => completeWalletPaymentHoldInTx({
      id: hold.id,
      leaseToken: firstClaim!.leaseToken,
    }, tx as any))
    const staleDeferral = await deferWalletPaymentHold({
      id: hold.id,
      leaseToken: firstClaim!.leaseToken,
      errorCode: 'SUPERSEDED_WORKER',
    }, prisma as any)
    expect(staleCompletion).toBe(false)
    expect(staleDeferral).toBeNull()

    const currentDeferral = await deferWalletPaymentHold({
      id: hold.id,
      leaseToken: secondClaim!.leaseToken,
      errorCode: 'TEMPORARY_FAILURE',
    }, prisma as any)
    expect(currentDeferral?.status).toBe('RETRY_WAIT')
    expect(await holdModel().count({ where: { id: hold.id, status: 'RETRY_WAIT', attemptCount: 2 } })).toBe(1)
  })

  it('completes only with the current lease and makes the hold terminal', async () => {
    const hold = await createTestHold()
    const claim = await claimWalletPaymentHold(hold.id, prisma as any)
    const completed = await prisma.$transaction((tx) => completeWalletPaymentHoldInTx({
      id: hold.id,
      leaseToken: claim!.leaseToken,
      resolution: { paymentVerified: true },
    }, tx as any))

    expect(completed).toBe(true)
    expect(await claimWalletPaymentHold(hold.id, prisma as any)).toBeNull()
    expect(await holdModel().count({ where: { id: hold.id, status: 'RESOLVED', resolvedMetadata: { equals: { paymentVerified: true } } } })).toBe(1)
  })

  it('moves an exhausted expired lease to manual review instead of allowing a ninth attempt', async () => {
    const hold = await createTestHold()
    await holdModel().update({
      where: { id: hold.id },
      data: {
        status: 'PROCESSING',
        attemptCount: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS,
        leaseToken: 'expired-eighth-token',
        leaseExpiresAt: new Date(Date.now() - 1000),
      },
    })

    expect(await claimWalletPaymentHold(hold.id, prisma as any)).toBeNull()
    expect(await holdModel().count({ where: { id: hold.id, status: 'MANUAL_REVIEW', attemptCount: WALLET_PAYMENT_HOLD_MAX_AUTO_ATTEMPTS } })).toBe(1)
  })

  it('records operator identity, reason, timestamp and transition when requeued after review', async () => {
    const hold = await createTestHold()
    await holdModel().update({ where: { id: hold.id }, data: { status: 'MANUAL_REVIEW' } })
    const { requeueWalletPaymentHoldAfterReview } = await import('@/lib/services/wallet-payment-reconciliation')

    expect(await requeueWalletPaymentHoldAfterReview({
      id: hold.id,
      actorUserId: 'm31r-test-finance-user',
      actorRole: 'FINANCE',
      reason: 'Verified the Stripe event from an approved test fixture.',
    }, prisma as any)).toBe(true)

    const [updated, review] = await Promise.all([
      holdModel().findUnique({ where: { id: hold.id } }),
      reviewModel().findFirst({ where: { holdId: hold.id }, orderBy: { createdAt: 'desc' } }),
    ])
    expect(updated.reviewedByUserId).toBe('m31r-test-finance-user')
    expect(updated.reviewReason).toBe('Verified the Stripe event from an approved test fixture.')
    expect(updated.reviewedAt).toBeInstanceOf(Date)
    expect(review).toMatchObject({
      reviewerUserId: 'm31r-test-finance-user',
      action: 'REQUEUE_FOR_RETRY',
      reason: 'Verified the Stripe event from an approved test fixture.',
      fromStatus: 'MANUAL_REVIEW',
      toStatus: 'RETRY_WAIT',
    })
  })
})
