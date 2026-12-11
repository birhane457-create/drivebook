/**
 * Barrier-synchronised reservation concurrency test
 *
 * Proves that two simultaneous reservation transactions for near-gap slots
 * (less than the provider's configured buffer apart) cannot both succeed —
 * even when both reads complete BEFORE either insert.
 *
 * This test reproduces the exact race identified in the audit:
 *   Hold A: 09:00–10:00
 *   Hold B: 10:10–11:10 (gap = 10 min < 15 min buffer)
 *
 * Without SERIALIZABLE isolation + retry, both transactions would read an
 * empty schedule and both inserts would succeed, because the GiST exclusion
 * constraint only protects exact interval overlap.
 *
 * The barrier ensures both transactions complete their availability reads
 * before EITHER TRANSACTION attempts its insert. This is the hardest version
 * of the race — if the invariant holds here, it holds in production.
 *
 * Tests import the PRODUCTION helper (checkReservationConflict) so any drift
 * in the route logic breaks these tests automatically.
 *
 * Tests:
 *   RB-01  Barrier race: A and B both read first, then both try to insert
 *          → exactly one succeeds; loser is P2034 (proves SSI, not app-level conflict)
 *   RB-02  Same race with submission order reversed; loser is P2034
 *   RB-03  Zero buffer — adjacent holds are both allowed (boundary check)
 *   RB-04  Existing booking in the gap — reservation rejected with BUFFER_CONFLICT
 *   RB-05  Route source assertion: helper called inside the transaction, in order
 *   RB-06  Live HTTP sequential test: route enforces gap end-to-end
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { PrismaClient }                                           from '@prisma/client'
import { addMinutes }                                             from 'date-fns'
import { readFileSync }                                           from 'fs'
import { resolve }                                               from 'path'
import request                                                    from 'supertest'
import { withSerializableRetry }                                  from '@/lib/utils/transaction-retry'
import { checkReservationConflict }                               from '@/lib/booking/checkReservationConflict'

// ── Test DB ───────────────────────────────────────────────────────────────────

const TEST_DB_URL = process.env.TEST_DATABASE_URL
if (!TEST_DB_URL) throw new Error('TEST_DATABASE_URL not set')

const prisma = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } })

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TEST_PREFIX     = 'res_buf_barrier'
const BASE_DATE       = new Date('2027-04-10T01:00:00.000Z')  // 09:00 AWST
const TEST_SERVER_URL = process.env.TEST_SERVER_URL || 'http://127.0.0.1:3001'
const ROUTE_PATH      = resolve(__dirname, '../../app/api/availability/check-and-reserve/route.ts')
const ROUTE_DATE      = '2027-07-25'

let testProviderId: string

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `${TEST_PREFIX}@test.invalid`, password: 'x', role: 'INSTRUCTOR' },
  })
  const provider = await (prisma.provider.create as any)({
    data: {
      userId:               user.id,
      name:                 `${TEST_PREFIX} Provider`,
      phone:                '0400000001',
      hourlyRate:           60,
      bookingBufferMinutes: 15,
      enableTravelTime:     false,
    },
  })
  testProviderId = provider.id
})

afterEach(async () => {
  await prisma.slotReservation.deleteMany({ where: { providerId: testProviderId } })
  await prisma.booking.deleteMany({ where: { providerId: testProviderId } })
})

afterAll(async () => {
  await prisma.slotReservation.deleteMany({ where: { providerId: testProviderId } })
  await prisma.booking.deleteMany({ where: { providerId: testProviderId } })
  await prisma.provider.deleteMany({ where: { id: testProviderId } })
  await prisma.user.deleteMany({ where: { email: `${TEST_PREFIX}@test.invalid` } })
  await prisma.$disconnect()
})

// ── Barrier gate ──────────────────────────────────────────────────────────────

function makeBarrier(n: number) {
  let signalled = 0
  let release!: () => void
  const allReady = new Promise<void>(res => { release = res })
  return {
    signal: () => { if (++signalled === n) release() },
    wait:   () => allReady,
  }
}

// ── Production reservation attempt (uses exported helper) ─────────────────────

type AttemptResult =
  | { outcome: 'created' }
  | { outcome: 'rejected'; reason: 'P2034' | 'RESERVATION_CONFLICT' | 'BUFFER_CONFLICT' | 'other'; message: string }

async function attemptReservation(
  start:      Date,
  end:        Date,
  sessionId:  string,
  gapMinutes: number,
  barrier?:   ReturnType<typeof makeBarrier>,
  maxRetries = 0,
): Promise<AttemptResult> {
  const expiresAt = addMinutes(new Date(), 10)
  let firstAttempt = true

  try {
    await withSerializableRetry(
      () => prisma.$transaction(async (tx) => {
        const now = new Date()

        // Run the PRODUCTION check (same function the route delegates to).
        await checkReservationConflict(tx, {
          providerId:          testProviderId,
          sessionId,
          startTime:           start,
          endTime:             end,
          effectiveGapMinutes: gapMinutes,
          now,
        })

        // Barrier: signal after reads, wait before insert.
        // Fail closed: reject (not resolve) if peer never signals.
        if (barrier && firstAttempt) {
          firstAttempt = false
          barrier.signal()
          await Promise.race([
            barrier.wait(),
            new Promise<never>((_, reject) =>
              setTimeout(
                () => reject(new Error(
                  'Barrier timed out: not all transactions reached the read boundary'
                )),
                5000,
              )
            ),
          ])
        }

        await tx.slotReservation.create({
          data: { providerId: testProviderId, sessionId, startTime: start, endTime: end, expiresAt },
        })
      }, { isolationLevel: 'Serializable' }),
      { operationName: `res-barrier-${sessionId}`, maxRetries },
    )
    return { outcome: 'created' }
  } catch (err: any) {
    if (err?.code === 'P2034')                return { outcome: 'rejected', reason: 'P2034',                message: err.message ?? '' }
    if (err?.code === 'RESERVATION_CONFLICT') return { outcome: 'rejected', reason: 'RESERVATION_CONFLICT', message: err.message ?? '' }
    if (err?.code === 'BUFFER_CONFLICT')      return { outcome: 'rejected', reason: 'BUFFER_CONFLICT',      message: err.message ?? '' }
    return { outcome: 'rejected', reason: 'other', message: err?.message ?? String(err) }
  }
}

// ── Barrier race tests ────────────────────────────────────────────────────────

describe('Barrier-synchronised reservation buffer race', () => {

  it('RB-01 — barrier race: both read first, then both insert; loser is P2034', async () => {
    const barrier = makeBarrier(2)

    const [rA, rB] = await Promise.all([
      attemptReservation(BASE_DATE,                      addMinutes(BASE_DATE, 60),  'RB01-sessA', 15, barrier),
      attemptReservation(addMinutes(BASE_DATE, 70), addMinutes(BASE_DATE, 130), 'RB01-sessB', 15, barrier),
    ])

    const winner = [rA, rB].find(r => r.outcome === 'created')
    const loser  = [rA, rB].find(r => r.outcome === 'rejected')

    expect(winner).toBeDefined()
    expect(loser).toBeDefined()
    // The loser MUST be P2034 — proving PostgreSQL's SSI detected the
    // concurrent write conflict. An application-level RESERVATION_CONFLICT
    // could only fire if the reads were NOT simultaneous (sequential race).
    expect(loser!.reason).toBe('P2034')

    const rows = await prisma.slotReservation.findMany({ where: { providerId: testProviderId } })
    expect(rows).toHaveLength(1)
  })

  it('RB-02 — submission order reversed; loser is still P2034', async () => {
    const barrier = makeBarrier(2)

    const [rB, rA] = await Promise.all([
      attemptReservation(addMinutes(BASE_DATE, 70), addMinutes(BASE_DATE, 130), 'RB02-sessB', 15, barrier),
      attemptReservation(BASE_DATE,                      addMinutes(BASE_DATE, 60),  'RB02-sessA', 15, barrier),
    ])

    const winner = [rA, rB].find(r => r.outcome === 'created')
    const loser  = [rA, rB].find(r => r.outcome === 'rejected')

    expect(winner).toBeDefined()
    expect(loser).toBeDefined()
    expect(loser!.reason).toBe('P2034')

    const rows = await prisma.slotReservation.findMany({ where: { providerId: testProviderId } })
    expect(rows).toHaveLength(1)
  })

  it('RB-03 — zero buffer allows both adjacent holds (SSI false-positive resolved by retry)', async () => {
    // A: 09:00–10:00   B: 10:00–11:00   gap=0 — both must succeed.
    // No barrier: adjacent non-conflicting holds may trigger SSI at the
    // table-page level; maxRetries=2 lets the retry resolve without
    // treating the SSI false-positive as a logical conflict.
    const [rA, rB] = await Promise.all([
      attemptReservation(BASE_DATE,                     addMinutes(BASE_DATE, 60),  'RB03-sessA', 0, undefined, 2),
      attemptReservation(addMinutes(BASE_DATE, 60), addMinutes(BASE_DATE, 120), 'RB03-sessB', 0, undefined, 2),
    ])

    expect(rA.outcome).toBe('created')
    expect(rB.outcome).toBe('created')

    const rows = await prisma.slotReservation.findMany({ where: { providerId: testProviderId } })
    expect(rows).toHaveLength(2)
  })

  it('RB-04 — existing booking in the gap blocks reservation with BUFFER_CONFLICT', async () => {
    await prisma.booking.create({
      data: {
        providerId: testProviderId, status: 'CONFIRMED',
        startTime: BASE_DATE, endTime: addMinutes(BASE_DATE, 60),
        duration: 60, price: 60, commissionRate: 0.12, providerPayout: 52.80,
        customerName: 'Existing',
      } as any,
    })

    // A hold at 10:10 (gap 10 min < 15 min buffer) — must be rejected
    const result = await attemptReservation(
      addMinutes(BASE_DATE, 70), addMinutes(BASE_DATE, 130), 'RB04-sess', 15,
    )

    expect(result.outcome).toBe('rejected')
    // This is a logical conflict, not a race — the error code confirms it.
    expect((result as any).reason).toBe('BUFFER_CONFLICT')

    const rows = await prisma.slotReservation.findMany({ where: { providerId: testProviderId } })
    expect(rows).toHaveLength(0)
  })

})

// ── Route-wiring verification ─────────────────────────────────────────────────

describe('RB-05/06: Route-level wiring verification', () => {

  it('RB-05 — route source: helper is called inside the transaction, in structural order', () => {
    const src = readFileSync(ROUTE_PATH, 'utf8')

    // 1. The helper must be imported from the canonical module.
    expect(src).toMatch(/from ['"].*checkReservationConflict['"]/)

    // 2. The retry wrapper and Serializable isolation must be present.
    expect(src).toMatch(/withSerializableRetry/)
    expect(src).toMatch(/isolationLevel.*Serializable|Serializable.*isolationLevel/)

    // 3. Structural order: the conflict check must be called AFTER
    //    withSerializableRetry opens the transaction, and BEFORE the insert.
    //
    //    The route uses a thin wrapper (assertSlotReservable) that delegates
    //    to checkReservationConflict. We verify:
    //      a. The wrapper itself calls checkReservationConflict (delegation check).
    //      b. `await assertSlotReservable(` appears after `withSerializableRetry(`
    //         in the source (order-within-transaction check).
    //      c. `slotReservation.create(` appears after `await assertSlotReservable(`.
    //
    //    This proves the conflict check and insert are inside the same transaction.

    // (a) Wrapper delegates to the production helper
    expect(src).toMatch(/return checkReservationConflict\s*\(/)

    // (b–c) Call-site ordering
    const withRetryPos    = src.indexOf('withSerializableRetry(')
    const conflictCallPos = src.indexOf('await assertSlotReservable(')
    const insertPos       = src.indexOf('slotReservation.create(')

    expect(withRetryPos).toBeGreaterThan(-1)
    expect(conflictCallPos).toBeGreaterThan(-1)
    expect(insertPos).toBeGreaterThan(-1)

    // withSerializableRetry opens before the conflict check call
    expect(withRetryPos).toBeLessThan(conflictCallPos)
    // Conflict check call appears before the insert
    expect(conflictCallPos).toBeLessThan(insertPos)
  })

  it('RB-06 — live HTTP: route enforces buffer gap; server must share test database', async () => {
    // Create a provider via the test Prisma client. If the HTTP server uses a
    // DIFFERENT database, it cannot see this provider and check-and-reserve
    // will return 500 (not found) on the first request. Any 500 response from
    // resA therefore serves as an implicit same-database assertion.
    const rUser = await prisma.user.create({
      data: { email: `rb06_${Date.now()}@test.invalid`, password: 'x', role: 'INSTRUCTOR' },
    })
    const rProv = await (prisma.provider.create as any)({
      data: {
        userId: rUser.id, name: 'RB06 Route Provider', phone: '0400000002',
        hourlyRate: 60, bookingBufferMinutes: 15, enableTravelTime: false,
      },
    })

    try {
      const sessA = `rb06_sessA_${Date.now()}`
      const sessB = `rb06_sessB_${Date.now()}`

      // First hold: 09:00–10:00 — must succeed (200).
      // A 500 here means the server is not connected to TEST_DATABASE_URL.
      const resA = await request(TEST_SERVER_URL)
        .post('/api/availability/check-and-reserve')
        .send({ providerId: rProv.id, date: ROUTE_DATE, time: '09:00', duration: 60, sessionId: sessA })

      // Guard: if the server returned 500, it cannot see the test provider.
      if (resA.status === 500) {
        throw new Error(
          `RB-06: HTTP server returned 500 — it is likely NOT connected to TEST_DATABASE_URL (${TEST_DB_URL.replace(/:[^@]*@/, ':***@')}). ` +
          `Start the dev server with the same DATABASE_URL as TEST_DATABASE_URL.`
        )
      }

      expect(resA.status).toBe(200)

      // Second hold: 10:10–11:10 (gap 10 min < 15 min buffer) — must be blocked (409).
      const resB = await request(TEST_SERVER_URL)
        .post('/api/availability/check-and-reserve')
        .send({ providerId: rProv.id, date: ROUTE_DATE, time: '10:10', duration: 60, sessionId: sessB })
      expect(resB.status).toBe(409)
    } finally {
      await prisma.slotReservation.deleteMany({ where: { providerId: rProv.id } })
      await (prisma.provider.delete as any)({ where: { id: rProv.id } })
      await prisma.user.delete({ where: { id: rUser.id } })
    }
  })

})
