/**
 * Buffer gap concurrency test
 *
 * Acceptance criteria (from audit review):
 *   1. Two simultaneous bookings with a 10-minute gap and a 15-minute buffer
 *      must result in exactly one success and one rejection — including the
 *      case where the two appointments do NOT overlap (adjacent gap race).
 *   2. The race must be demonstrated with both transactions reading the
 *      initially empty schedule before either inserts (barrier-synchronised).
 *   3. Both booking orders must be tested (A before B, and B before A).
 *
 * The conflict rule under test is the PRODUCTION helper
 * (lib/booking/checkBufferConflict) — not a reimplementation — so the test
 * fails if production logic drifts. The transaction wiring (SERIALIZABLE +
 * withSerializableRetry) mirrors the route wiring.
 *
 * Tests:
 *   CONC-BUF-01  Existing booking BEFORE new slot, 10-min gap  → rejected
 *   CONC-BUF-02  Existing booking AFTER new slot,  10-min gap  → rejected (symmetric)
 *   CONC-BUF-03  Two concurrent requests for the same slot     → exactly one succeeds
 *   CONC-BUF-04  Zero buffer — back-to-back bookings allowed
 *   CONC-BUF-05  16-min gap with 15-min buffer                 → allowed
 *   CONC-BUF-06  Barrier race: adjacent 10-min-gap bookings,
 *                both read before either inserts               → exactly one succeeds
 *   CONC-BUF-07  Same race with booking order reversed         → exactly one succeeds
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { PrismaClient }                                           from '@prisma/client'
import { addMinutes }                                             from 'date-fns'
import { withSerializableRetry }                                  from '@/lib/utils/transaction-retry'
import { checkBufferConflict }                                    from '@/lib/booking/checkBufferConflict'

// ── Test DB ───────────────────────────────────────────────────────────────────

const TEST_DB_URL = process.env.TEST_DATABASE_URL
if (!TEST_DB_URL) throw new Error('TEST_DATABASE_URL not set')

const prisma = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } })

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TEST_PREFIX = 'buf_conc_test'
const BASE_DATE   = new Date('2027-03-15T01:00:00.000Z') // 09:00 AWST

let testProviderId: string

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      email:    `${TEST_PREFIX}_user@test.invalid`,
      password: 'x',
      role:     'INSTRUCTOR',
    },
  })
  const provider = await (prisma.provider.create as any)({
    data: {
      userId:               user.id,
      name:                 `${TEST_PREFIX} Provider`,
      phone:                '0400000000',
      hourlyRate:           60,
      bookingBufferMinutes: 15,
      enableTravelTime:     false,
    },
  })
  testProviderId = provider.id
})

afterEach(async () => {
  await prisma.booking.deleteMany({ where: { providerId: testProviderId } })
})

afterAll(async () => {
  await prisma.booking.deleteMany({ where: { providerId: testProviderId } })
  await prisma.provider.deleteMany({ where: { id: testProviderId } })
  await prisma.user.deleteMany({ where: { email: `${TEST_PREFIX}_user@test.invalid` } })
  await prisma.$disconnect()
})

// ── Booking attempt using the PRODUCTION conflict helper ──────────────────────

async function attemptBooking(
  start: Date,
  end:   Date,
  gapMinutes: number,
  label: string,
  barrier?: { slot: () => { signal: () => void; wait: () => Promise<void> }; attempt: { count: number } },
): Promise<'created' | 'rejected'> {
  const gate = barrier ? barrier.slot() : null
  try {
    await withSerializableRetry(
      () => prisma.$transaction(async (tx) => {
        // Production conflict rule — single source of truth.
        const conflict = await checkBufferConflict(tx, {
          providerId:          testProviderId,
          startTime:           start,
          endTime:             end,
          effectiveGapMinutes: gapMinutes,
        })

        // Barrier: on the FIRST attempt only, signal that this transaction has
        // completed its read, then wait until every racing transaction has also
        // completed its read — guaranteeing both saw the pre-insert state.
        if (gate && barrier!.attempt.count === 0) {
          gate.signal()
          // Race a timeout so a peer transaction that aborts before signalling
          // cannot strand this one inside the barrier forever.
          await Promise.race([
            gate.wait(),
            new Promise<void>(res => setTimeout(res, 5000)),
          ])
        }

        if (conflict) {
          const err = new Error('BUFFER_CONFLICT')
          ;(err as any).code = 'BUFFER_CONFLICT'
          throw err
        }

        await tx.booking.create({
          data: {
            providerId:     testProviderId,
            status:         'CONFIRMED',
            startTime:      start,
            endTime:        end,
            duration:       (end.getTime() - start.getTime()) / 60_000,
            price:          60,
            commissionRate: 0.12,
            providerPayout:  52.80,
            customerName:   label,
          } as any,
        })
      }, { isolationLevel: 'Serializable' }),
      {
        operationName: `buf-conc-${label}`,
        // Keep retries minimal so the loser surfaces as P2034 quickly —
        // the acceptance criterion is exactly one success, which retrying
        // the loser would convert into a buffer rejection instead. Either
        // outcome is a rejection for the client; we assert on that basis.
        maxRetries: 0,
      },
    )
    if (barrier) barrier.attempt.count++
    return 'created'
  } catch (err: any) {
    if (err?.code === 'BUFFER_CONFLICT' || err?.code === 'P2034') return 'rejected'
    throw err
  }
}

async function seedBooking(start: Date, end: Date, label: string) {
  await prisma.booking.create({
    data: {
      providerId:     testProviderId,
      status:         'CONFIRMED',
      startTime:      start,
      endTime:        end,
      duration:       (end.getTime() - start.getTime()) / 60_000,
      price:          60,
      commissionRate: 0.12,
      providerPayout: 52.80,
      customerName:   label,
    } as any,
  })
}

function makeBarrier(n: number) {
  let fired = 0
  let releaseAll: () => void = () => {}
  const allReads = new Promise<void>(res => { releaseAll = res })
  const slot = () => ({
    signal: () => { if (++fired === n) releaseAll() },
    wait:   () => allReads,
  })
  return { slot, attempt: { count: 0 } }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Buffer gap concurrency', () => {

  it('CONC-BUF-01 — existing before new, 10-min gap, 15-min buffer → rejected', async () => {
    await seedBooking(BASE_DATE, addMinutes(BASE_DATE, 60), 'Existing')          // 09:00–10:00
    const r = await attemptBooking(
      addMinutes(BASE_DATE, 70), addMinutes(BASE_DATE, 130), 15, 'New-after',   // 10:10–11:10
    )
    expect(r).toBe('rejected')
  })

  it('CONC-BUF-02 — existing after new, 10-min gap, 15-min buffer → rejected (symmetric)', async () => {
    await seedBooking(addMinutes(BASE_DATE, 70), addMinutes(BASE_DATE, 130), 'Existing-after') // 10:10–11:10
    const r = await attemptBooking(
      BASE_DATE, addMinutes(BASE_DATE, 60), 15, 'New-before',                                // 09:00–10:00
    )
    expect(r).toBe('rejected')
  })

  it('CONC-BUF-03 — two concurrent requests for the same slot → exactly one succeeds', async () => {
    const barrier = makeBarrier(2)
    const [r1, r2] = await Promise.all([
      attemptBooking(BASE_DATE, addMinutes(BASE_DATE, 60), 15, 'Concurrent-A', barrier),
      attemptBooking(BASE_DATE, addMinutes(BASE_DATE, 60), 15, 'Concurrent-B', barrier),
    ])
    expect([r1, r2].filter(r => r === 'created')).toHaveLength(1)
    expect([r1, r2].filter(r => r === 'rejected')).toHaveLength(1)
    expect(await prisma.booking.count({ where: { providerId: testProviderId } })).toBe(1)
  })

  it('CONC-BUF-04 — zero buffer allows back-to-back bookings', async () => {
    await seedBooking(BASE_DATE, addMinutes(BASE_DATE, 60), 'First')             // 09:00–10:00
    const r = await attemptBooking(
      addMinutes(BASE_DATE, 60), addMinutes(BASE_DATE, 120), 0, 'BackToBack',   // 10:00–11:00
    )
    expect(r).toBe('created')
  })

  it('CONC-BUF-05 — 16-min gap with 15-min buffer → allowed', async () => {
    await seedBooking(BASE_DATE, addMinutes(BASE_DATE, 60), 'First')             // 09:00–10:00
    const r = await attemptBooking(
      addMinutes(BASE_DATE, 76), addMinutes(BASE_DATE, 136), 15, 'CleanSlot',   // 10:16–11:16
    )
    expect(r).toBe('created')
  })

  it('CONC-BUF-06 — barrier race: adjacent 10-min-gap bookings, both read before either inserts → exactly one succeeds', async () => {
    // A: 09:00–10:00   B: 10:10–11:10 — no overlap, gap 10 min < buffer 15 min.
    // Both transactions complete their conflict read before either inserts.
    const barrier = makeBarrier(2)
    const [rA, rB] = await Promise.all([
      attemptBooking(BASE_DATE,                       addMinutes(BASE_DATE, 60),  15, 'Race-A-first', barrier),
      attemptBooking(addMinutes(BASE_DATE, 70),       addMinutes(BASE_DATE, 130), 15, 'Race-B-second', barrier),
    ])
    expect([rA, rB].filter(r => r === 'created')).toHaveLength(1)
    expect([rA, rB].filter(r => r === 'rejected')).toHaveLength(1)
    expect(await prisma.booking.count({ where: { providerId: testProviderId } })).toBe(1)
  })

  it('CONC-BUF-07 — same race with booking order reversed → exactly one succeeds', async () => {
    // A: 10:10–11:10 (submitted first), B: 09:00–10:00 (submitted second).
    const barrier = makeBarrier(2)
    const [rLate, rEarly] = await Promise.all([
      attemptBooking(addMinutes(BASE_DATE, 70),       addMinutes(BASE_DATE, 130), 15, 'Race-late-first', barrier),
      attemptBooking(BASE_DATE,                      addMinutes(BASE_DATE, 60),  15, 'Race-early-second', barrier),
    ])
    expect([rLate, rEarly].filter(r => r === 'created')).toHaveLength(1)
    expect([rLate, rEarly].filter(r => r === 'rejected')).toHaveLength(1)
    expect(await prisma.booking.count({ where: { providerId: testProviderId } })).toBe(1)
  })

})
