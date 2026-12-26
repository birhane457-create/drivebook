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
    // Accept DISPATCHING: claimPendingRefundOperations stamps the row to
    // DISPATCHING before calling createNextAttempt, so the status here will
    // be DISPATCHING for a legitimately claimed operation.
    if (status !== 'PENDING' && status !== 'DISPATCHING') {
      throw finError('FIN_ATTEMPT_INVALID_STATE', `operation ${operationId} is ${status}, not PENDING/DISPATCHING`, 409)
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

export async function markAttemptUnknown(db: any, attemptId: string, errorClass: string): Promise<void> {
  await db.operationAttempt.update({
    where: { id: attemptId },
    data: { attemptStatus: 'UNKNOWN', errorClass },
  })
}

export async function recordAttemptOutcome(
  db: any,
  attemptId: string,
  outcome: { status: 'OUTCOME_RECEIVED'; processorOutcomeRef?: string | null; errorClass?: null },
): Promise<void> {
  await db.operationAttempt.update({
    where: { id: attemptId },
    data: {
      attemptStatus: outcome.status,
      processorOutcomeRef: outcome.processorOutcomeRef ?? null,
      finishedAt: new Date(),
    },
  })
}
