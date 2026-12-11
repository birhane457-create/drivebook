/**
 * checkBufferConflict
 *
 * Authoritative buffer-aware booking conflict check.
 *
 * Symmetric gap rule: a conflict exists when the gap between the proposed
 * slot and ANY existing booking is less than effectiveGapMinutes in either
 * direction:
 *
 *   gap_after_existing  = newStart - existingEnd    (existing is BEFORE new)
 *   gap_before_existing = existingStart - newEnd    (existing is AFTER new)
 *
 * Conflict condition: gap_after < gap  OR  gap_before < gap
 *   ⟺  newStart < existingEnd + gap  AND  newEnd > existingStart - gap
 *
 * Usage inside a Prisma transaction (enforces the rule atomically):
 *
 *   const conflict = await checkBufferConflict(tx, {
 *     providerId,
 *     startTime,
 *     endTime,
 *     effectiveGapMinutes,
 *   })
 *   if (conflict) throw new Error('SLOT_CONFLICT')
 *
 * The caller is responsible for fetching effectiveGapMinutes from the
 * provider record. For admin and offline paths where the buffer is
 * deliberately not enforced, pass effectiveGapMinutes = 0 (direct overlap
 * check only).
 *
 * Returns the conflicting booking's id and time range, or null if the slot
 * is free.
 */

import { addMinutes } from 'date-fns'

interface CheckInput {
  providerId:          string
  startTime:           Date
  endTime:             Date
  effectiveGapMinutes: number
  /** Exclude a specific booking id from the check (e.g. when rescheduling) */
  excludeBookingId?:   string
}

interface ConflictResult {
  id:        string
  startTime: Date
  endTime:   Date
}

type TxClient = {
  booking: {
    findMany: (args: any) => Promise<any[]>
  }
}

export async function checkBufferConflict(
  tx: TxClient,
  input: CheckInput,
): Promise<ConflictResult | null> {
  const { providerId, startTime, endTime, effectiveGapMinutes, excludeBookingId } = input

  // Widen the candidate query window by gap on both sides so the DB index
  // can filter efficiently, then verify the exact symmetric condition in
  // application code.
  const candidates = await tx.booking.findMany({
    where: {
      providerId,
      status: { in: ['PENDING', 'PENDING_PAYMENT', 'CONFIRMED'] },
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      AND: [
        { endTime:   { gt: new Date(startTime.getTime() - effectiveGapMinutes * 60_000) } },
        { startTime: { lt: new Date(endTime.getTime()   + effectiveGapMinutes * 60_000) } },
      ],
    },
    select: { id: true, startTime: true, endTime: true },
  })

  for (const b of candidates) {
    if (!b.startTime || !b.endTime) continue
    const bufferedEnd   = addMinutes(b.endTime,   effectiveGapMinutes)
    const bufferedStart = addMinutes(b.startTime, -effectiveGapMinutes)
    if (startTime < bufferedEnd && endTime > bufferedStart) {
      return { id: b.id, startTime: b.startTime, endTime: b.endTime }
    }
  }

  return null
}
