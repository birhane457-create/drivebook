/**
 * checkReservationConflict
 *
 * Authoritative in-transaction availability check for temporary slot holds.
 *
 * Runs symmetrical buffer checks against:
 *   1. Active SlotReservation rows from OTHER sessions — no two holds may
 *      sit closer together than effectiveGapMinutes in either direction.
 *   2. Existing confirmed/pending Booking rows — the shared booking-writer
 *      helper (checkBufferConflict) is used for consistency.
 *
 * Both checks run on the SAME transaction client so they are atomic with
 * the slotReservation.create() that follows. The caller MUST run this inside
 * a SERIALIZABLE transaction wrapped in withSerializableRetry.
 *
 * Usage:
 *
 *   await withSerializableRetry(
 *     () => prisma.$transaction(async (tx) => {
 *       await checkReservationConflict(tx, { ... })   // throws on conflict
 *       await tx.slotReservation.create({ ... })
 *     }, { isolationLevel: 'Serializable' }),
 *     { operationName: 'check-and-reserve' },
 *   )
 *
 * Throws an Error with one of two codes on conflict:
 *   RESERVATION_CONFLICT — another session's hold is within the gap
 *   BUFFER_CONFLICT      — an existing booking is within the gap
 *
 * The caller is responsible for translating these into HTTP 409 responses.
 */

import { checkBufferConflict } from './checkBufferConflict'

interface CheckReservationInput {
  providerId:          string
  sessionId:           string
  startTime:           Date
  endTime:             Date
  effectiveGapMinutes: number
  now:                 Date
  /** Also delete expired overlapping rows before checking (Layer 1 hygiene). */
  deleteExpiredOverlap?: boolean
}

type TxClient = {
  slotReservation: {
    deleteMany: (args: any) => Promise<any>
    findFirst:  (args: any) => Promise<any>
  }
  booking: {
    findMany: (args: any) => Promise<any[]>
  }
}

export async function checkReservationConflict(
  tx: TxClient,
  input: CheckReservationInput,
): Promise<void> {
  const {
    providerId,
    sessionId,
    startTime,
    endTime,
    effectiveGapMinutes,
    now,
    deleteExpiredOverlap = true,
  } = input

  // PAY-H-04 Layer 1: clean up expired holds that overlap this interval so
  // the GiST constraint doesn't fire on logically-expired rows.
  if (deleteExpiredOverlap) {
    await tx.slotReservation.deleteMany({
      where: {
        providerId,
        expiresAt: { lt: now },
        AND: [
          { startTime: { lt: endTime } },
          { endTime:   { gt: startTime } },
        ],
      },
    })
  }

  // Check other sessions' active reservations, widened by the buffer gap.
  const existingReservation = await tx.slotReservation.findFirst({
    where: {
      providerId,
      sessionId: { not: sessionId },
      expiresAt: { gt: now },
      AND: [
        { startTime: { lt: new Date(endTime.getTime()   + effectiveGapMinutes * 60_000) } },
        { endTime:   { gt: new Date(startTime.getTime() - effectiveGapMinutes * 60_000) } },
      ],
    },
    select: { id: true },
  })

  if (existingReservation) {
    const err = new Error('Slot is temporarily reserved by another user')
    ;(err as any).code = 'RESERVATION_CONFLICT'
    throw err
  }

  // Check existing confirmed/pending bookings via the shared booking rule.
  const bookingConflict = await checkBufferConflict(tx, {
    providerId,
    startTime,
    endTime,
    effectiveGapMinutes,
  })

  if (bookingConflict) {
    const err = new Error('Slot falls within the required buffer gap around an existing booking')
    ;(err as any).code = 'BUFFER_CONFLICT'
    throw err
  }
}
