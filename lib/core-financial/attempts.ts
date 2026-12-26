import { finError } from './errors'

/**
 * Attempt lifecycle (Revision 2.1.2 §6.3–6.4):
 *  PREPARED → DISPATCHING → OUTCOME_RECEIVED → RECONCILED, with UNKNOWN as
 *  the durable ambiguous state. Attempt identity and the processor idempotency
 *  key are committed before dispatch eligibility; a PREPARED crash re-dispatches
 *  the same attempt; anything after DISPATCHING is UNKNOWN absent evidence.
 */
export async function createNextAttempt(db: any, operationId: string): Promise<{ attemptId: string; attemptNumber: number; processorIdempotencyKey: string }> {
  return db.$transaction(async (tx: any) => {
    const rows = await tx.$queryRawUnsafe(
      'SELECT "operationStatus" FROM "FinancialOperation" WHERE "id" = $1 FOR UPDATE',
      operationId,
    )
    const status = rows?.[0]?.operationStatus
    if (status !== 'PENDING') {
      throw finError('FIN_ATTEMPT_INVALID_STATE', `operation ${operationId} is ${status}, not PENDING`, 409)
    }
    const seqRows = await tx.$queryRawUnsafe(
      'SELECT COALESCE(MAX("attemptNumber"),0)+1 AS n FROM "OperationAttempt" WHERE "operationId" = $1',
      operationId,
    )
    const attemptNumber = Number(seqRows?.[0]?.n ?? 1)
    const processorIdempotencyKey = `refund-${operationId}-a${attemptNumber}`
    const attempt = await tx.operationAttempt.create({
      data: {
        operationId,
        attemptNumber,
        processorIdempotencyKey,
        attemptStatus: 'PREPARED',
      },
    })
    return { attemptId: attempt.id, attemptNumber, processorIdempotencyKey }
  })
}

export async function markAttemptDispatching(db: any, attemptId: string): Promise<void> {
  const updated = await db.operationAttempt.updateMany({
    where: { id: attemptId, attemptStatus: 'PREPARED' },
    data: { attemptStatus: 'DISPATCHING', dispatchMarkerAt: new Date() },
  })
  if (!updated?.count) throw finError('FIN_ATTEMPT_RACE_LOST', 'attempt dispatch claim lost', 409)
}

/**
 * Transition a PREPARED attempt to DISPATCHING, asserting both the specific
 * workerId that holds the lease AND that the lease has not expired.
 *
 * Zero-row update means either another worker has re-claimed the attempt
 * (different claimedByWorkerId) or the lease expired before dispatch was
 * reached (claimedUntil < now()). Both cases throw FIN_ATTEMPT_RACE_LOST —
 * the original worker stops without dispatching.
 */
export async function markAttemptDispatchingWithLease(db: any, attemptId: string, workerId: string): Promise<void> {
  const updated = await db.$queryRawUnsafe(
    `UPDATE "OperationAttempt"
     SET "attemptStatus" = 'DISPATCHING', "dispatchMarkerAt" = now()
     WHERE "id" = $1
       AND "attemptStatus" = 'PREPARED'
       AND "claimedByWorkerId" = $2
       AND "claimedUntil" >= now()
     RETURNING "id"`,
    attemptId,
    workerId,
  )
  const count = Array.isArray(updated) ? updated.length : (updated?.count ?? 0)
  if (!count) throw finError('FIN_ATTEMPT_RACE_LOST', `attempt dispatch lease lost or expired for worker ${workerId}`, 409)
}

export async function markAttemptUnknown(db: any, attemptId: string, errorClass: string): Promise<void> {
  await db.operationAttempt.update({
    where: { id: attemptId },
    data: { attemptStatus: 'UNKNOWN', errorClass },
  })
}

export async function recordAttemptOutcome(
  db: any,
  attemptId: string,
  outcome: {
    status: 'OUTCOME_RECEIVED'
    processorOutcomeRef: string
    /** Actual processor refund status ('succeeded', 'failed', 'canceled', 'pending', etc.). */
    processorOutcomeStatus: string
    /** Actual refund amount in minor units as returned by the processor. */
    processorOutcomeAmountMinorUnits: bigint
    /** Actual refund currency as returned by the processor. */
    processorOutcomeCurrency: string
    /** Processor failure reason when status is 'failed'; null otherwise. */
    processorOutcomeFailureReason?: string | null
  },
): Promise<void> {
  await db.operationAttempt.update({
    where: { id: attemptId },
    data: {
      attemptStatus: outcome.status,
      processorOutcomeRef: outcome.processorOutcomeRef,
      processorOutcomeStatus: outcome.processorOutcomeStatus,
      processorOutcomeAmountMinorUnits: outcome.processorOutcomeAmountMinorUnits,
      processorOutcomeCurrency: outcome.processorOutcomeCurrency,
      processorOutcomeFailureReason: outcome.processorOutcomeFailureReason ?? null,
      finishedAt: new Date(),
    },
  })
}
