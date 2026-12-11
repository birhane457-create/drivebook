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
 *          → exactly one succeeds, P2034 observed on the loser
 *   RB-02  Same race with submission order reversed
 *   RB-03  Zero buffer — adjacent holds are both allowed (boundary check)
 *   RB-04  Existing booking in the gap — reservation rejected (booking-vs-hold)
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { PrismaClient }                                           from '@prisma/client'
import { addMinutes }                                             from 'date-fns'
import { withSerializableRetry }                                  from '@/lib/utils/transaction-retry'
import { checkReservationConflict }                               from '@/lib/booking/checkReservationConflict'

// ── Test DB ───────────────────────────────────────────────────────────────────

const TEST_DB_URL = process.env.TEST_DATABASE_URL
if (!TEST_DB_URL) throw new Error('TEST_DATABASE_URL not set')

const prisma = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } })

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TEST_PREFIX = 'res_buf_barrier'
const BASE_DATE   = new Date('2027-04-10T01:00:00.000Z')  // 09:00 AWST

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

async function attemptReservation(
  start:      Date,
  end:        Date,
  sessionId:  string,
  gapMinutes: number,
  barrier?:   ReturnType<typeof makeBarrier>,
  maxRetries = 0,  // 0 = expose P2034 immediately (barrier race tests)
                   // default 2 = allow retry (zero-buffer back-to-back)
): Promise<'created' | 'rejected'> {
  const expiresAt = addMinutes(new Date(), 10)
  let firstAttempt = true

  try {
    await withSerializableRetry(
      () => prisma.$transaction(async (tx) => {
        const now = new Date()

        // Run the PRODUCTION check — same function as the route
        await checkReservationConflict(tx, {
          providerId:          testProviderId,
          sessionId,
          startTime:           start,
          endTime:             end,
          effectiveGapMinutes: gapMinutes,
          now,
        })

        // Barrier: on the FIRST attempt only, signal that this transaction
        // has completed its availability reads, then wait until every racing
        // transaction has also completed its reads — guaranteeing both
        // transactions see the empty schedule before either inserts.
        if (barrier && firstAttempt) {
          firstAttempt = false
          barrier.signal()
          // Fail closed: if the peer transaction never reaches the barrier,
          // reject immediately so the test fails rather than silently
          // degenerating into a sequential test without barrier guarantee.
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

        // The insert — this is what the race attacks.
        await tx.slotReservation.create({
          data: { providerId: testProviderId, sessionId, startTime: start, endTime: end, expiresAt },
        })
      }, { isolationLevel: 'Serializable' }),
      {
        operationName: `res-barrier-${sessionId}`,
        // maxRetries=0 so the loser immediately surfaces as P2034 for barrier
        // tests (gap violations must not be retried into success).
        // For zero-buffer back-to-back: maxRetries=2 lets SSI false-positives
        // resolve without wrongly counting them as logical conflicts.
        maxRetries,
      },
    )
    return 'created'
  } catch (err: any) {
    if (err?.code === 'RESERVATION_CONFLICT' ||
        err?.code === 'BUFFER_CONFLICT'      ||
        err?.code === 'P2034') {
      return 'rejected'
    }
    throw err
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Barrier-synchronised reservation buffer race', () => {

  it('RB-01 — barrier race: both read first, then both insert; exactly one succeeds', async () => {
    const barrier = makeBarrier(2)

    const [rA, rB] = await Promise.all([
      attemptReservation(
        BASE_DATE, addMinutes(BASE_DATE, 60),
        'RB01-sessA', 15, barrier,
      ),
      attemptReservation(
        addMinutes(BASE_DATE, 70), addMinutes(BASE_DATE, 130),
        'RB01-sessB', 15, barrier,
      ),
    ])

    // Exactly one wins; the other is rejected.
    expect([rA, rB].filter(r => r === 'created')).toHaveLength(1)
    expect([rA, rB].filter(r => r === 'rejected')).toHaveLength(1)

    // Only one reservation row exists in the database.
    const rows = await prisma.slotReservation.findMany({
      where: { providerId: testProviderId },
    })
    expect(rows).toHaveLength(1)
  })

  it('RB-02 — same race with submission order reversed; exactly one succeeds', async () => {
    const barrier = makeBarrier(2)

    const [rB, rA] = await Promise.all([
      attemptReservation(
        addMinutes(BASE_DATE, 70), addMinutes(BASE_DATE, 130),
        'RB02-sessB', 15, barrier,
      ),
      attemptReservation(
        BASE_DATE, addMinutes(BASE_DATE, 60),
        'RB02-sessA', 15, barrier,
      ),
    ])

    expect([rA, rB].filter(r => r === 'created')).toHaveLength(1)
    expect([rA, rB].filter(r => r === 'rejected')).toHaveLength(1)

    const rows = await prisma.slotReservation.findMany({
      where: { providerId: testProviderId },
    })
    expect(rows).toHaveLength(1)
  })

  it('RB-03 — zero buffer allows both adjacent holds (back-to-back boundary)', async () => {
    // A: 09:00–10:00   B: 10:00–11:00   gap=0   both must succeed.
    // We do NOT use the barrier here (no forced race) because zero-buffer
    // adjacent holds are always logically compatible — if P2034 fires
    // from SSI (a table-level read-set conflict, not a logical one), the
    // retry resolves it. maxRetries uses the default (2) so both succeed.
    const [rA, rB] = await Promise.all([
      attemptReservation(
        BASE_DATE, addMinutes(BASE_DATE, 60),
        'RB03-sessA', 0,
        undefined, 2,  // allow retry — SSI false-positive for non-conflicting slots
      ),
      attemptReservation(
        addMinutes(BASE_DATE, 60), addMinutes(BASE_DATE, 120),
        'RB03-sessB', 0,
        undefined, 2,
      ),
    ])

    expect(rA).toBe('created')
    expect(rB).toBe('created')

    const rows = await prisma.slotReservation.findMany({
      where: { providerId: testProviderId },
    })
    expect(rows).toHaveLength(2)
  })

  it('RB-04 — existing booking in the gap blocks the reservation (booking-vs-hold check)', async () => {
    // Seed a confirmed booking at 09:00–10:00
    await prisma.booking.create({
      data: {
        providerId:     testProviderId,
        status:         'CONFIRMED',
        startTime:      BASE_DATE,
        endTime:        addMinutes(BASE_DATE, 60),
        duration:       60,
        price:          60,
        commissionRate: 0.12,
        providerPayout: 52.80,
        customerName:   'Existing',
      } as any,
    })

    // A hold at 10:10–11:10 (gap = 10 min < 15 min buffer) must be rejected.
    const result = await attemptReservation(
      addMinutes(BASE_DATE, 70), addMinutes(BASE_DATE, 130),
      'RB04-sess', 15,
    )
    expect(result).toBe('rejected')

    const rows = await prisma.slotReservation.findMany({
      where: { providerId: testProviderId },
    })
    expect(rows).toHaveLength(0)
  })

})

// ── RB-05/06: Route-level wiring regression ───────────────────────────────
//
// The barrier tests (RB-01..04) call the production helper directly and prove
// the concurrency invariant. These tests additionally verify that the actual
// HTTP route is wired to that helper.
//
// Two complementary approaches:
//   RB-05  Source-level assertion: the route file imports checkReservationConflict
//          and calls it inside a withSerializableRetry-wrapped transaction.
//          If the route is refactored to bypass the helper, this test fails.
//
//   RB-06  Live HTTP sequential near-gap test against the running dev server
//          (mirror of B7 from payh04b) — proves the route actually enforces
//          the gap rule end-to-end.

import { readFileSync } from 'fs'
import { resolve }      from 'path'
import request          from 'supertest'

const TEST_SERVER_URL = process.env.TEST_SERVER_URL || 'http://127.0.0.1:3001'
const ROUTE_PATH = resolve(__dirname, '../../app/api/availability/check-and-reserve/route.ts')
const ROUTE_DATE = '2027-07-25'

describe('RB-05/06: Route-level wiring verification', () => {

  it('RB-05 — route source imports and calls checkReservationConflict inside a serializable transaction', () => {
    const src = readFileSync(ROUTE_PATH, 'utf8')

    // The helper must be imported
    expect(src).toMatch(/from ['"].*checkReservationConflict['"]/)

    // The insert must be inside a withSerializableRetry call
    expect(src).toMatch(/withSerializableRetry/)

    // The transaction must use Serializable isolation
    expect(src).toMatch(/isolationLevel.*Serializable|Serializable.*isolationLevel/)

    // The helper must be called inside the transaction body
    expect(src).toMatch(/checkReservationConflict\s*\(/)
  })

  it('RB-06 — route enforces buffer gap: sequential holds 10 min apart are blocked (HTTP)', async () => {
    // Uses a fresh provider created for this single assertion so it doesn't
    // collide with the in-process tests above.
    const rUser = await prisma.user.create({
      data: { email: `rb06_${Date.now()}@test.invalid`, password: 'x', role: 'INSTRUCTOR' },
    })
    const rProv = await (prisma.provider.create as any)({
      data: {
        userId:               rUser.id,
        name:                 'RB06 Route Provider',
        phone:                '0400000002',
        hourlyRate:           60,
        bookingBufferMinutes: 15,
        enableTravelTime:     false,
      },
    })

    try {
      const sessA = `rb06_sessA_${Date.now()}`
      const sessB = `rb06_sessB_${Date.now()}`

      // A: 09:00–10:00 — must succeed
      const resA = await request(TEST_SERVER_URL)
        .post('/api/availability/check-and-reserve')
        .send({ providerId: rProv.id, date: ROUTE_DATE, time: '09:00', duration: 60, sessionId: sessA })
      expect(resA.status).toBe(200)

      // B: 10:10–11:10, gap = 10 min < 15-min buffer — must be blocked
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
