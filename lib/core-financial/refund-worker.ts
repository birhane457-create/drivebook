import { createNextAttempt, markAttemptDispatching, markAttemptUnknown, recordAttemptOutcome } from './attempts'
import { applyRefundTerminalOutcome } from './terminal'
import { buildStripeProcessorScope } from '@/lib/driving-financial/refund-policy'

/**
 * CRIT-2 refund execution worker.
 *
 * Dormant by design: CRIT2_WORKER_ENABLED must be explicitly 'true' before any
 * processor dispatch occurs. Issuer cutover additionally requires
 * CRIT2_CORE_REFUNDS_ENABLED. Activation of either flag against any shared or
 * production environment requires separate explicit authorization.
 */
export function workerEnabled(): boolean {
  return process.env.CRIT2_WORKER_ENABLED === 'true'
}

export type WorkerClaim = {
  operationId: string
  anchorPaymentReferenceId: string
  processorScopeKey: string
  principalMinorUnits: bigint
  currency: string
}

export async function claimPendingRefundOperations(db: any, limit = 5): Promise<WorkerClaim[]> {
  // Exclusive claim via SELECT FOR UPDATE SKIP LOCKED then immediate status
  // stamp. This prevents two concurrent worker calls from claiming the same
  // operation and creating two attempts with different idempotency keys.
  // The status is set to 'DISPATCHING' atomically within the claim transaction;
  // createNextAttempt subsequently asserts the PENDING state and will reject
  // any row already stamped DISPATCHING by a competing worker.
  const claims: WorkerClaim[] = []
  await db.$transaction(async (tx: any) => {
    const rows: any[] = await tx.$queryRawUnsafe(
      `SELECT fo."id", fo."amountMinorUnits", fo."currency",
              fa."paymentReferenceId", fa."processorScopeKey"
       FROM "FinancialOperation" fo
       LEFT JOIN "FinancialAnchor" fa ON fa."id" = fo."anchorId"
       WHERE fo."kind" = 'refund' AND fo."operationStatus" = 'PENDING'
       ORDER BY fo."createdAt" ASC
       LIMIT $1
       FOR UPDATE OF fo SKIP LOCKED`,
      limit,
    )
    if (rows.length === 0) return
    const ids = rows.map((r: any) => r.id)
    await tx.$queryRawUnsafe(
      `UPDATE "FinancialOperation" SET "operationStatus" = 'DISPATCHING'
       WHERE "id" = ANY($1::text[])`,
      ids,
    )
    for (const r of rows) {
      claims.push({
        operationId: r.id,
        anchorPaymentReferenceId: r.paymentReferenceId ?? '',
        processorScopeKey: r.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
        principalMinorUnits: BigInt(r.amountMinorUnits),
        currency: r.currency,
      })
    }
  })
  return claims
}

export async function executeRefundOperation(db: any, claim: WorkerClaim): Promise<{ status: string }> {
  const attempt = await createNextAttempt(db, claim.operationId)
  await markAttemptDispatching(db, attempt.attemptId)

  const { stripe } = await import('@/lib/services/stripe')
  try {
    const refund = await stripe.refunds.create(
      {
        payment_intent: claim.anchorPaymentReferenceId,
        amount: Number(claim.principalMinorUnits),
        metadata: {
          drivebookOperationId: claim.operationId,
          drivebookAttemptNumber: String(attempt.attemptNumber),
        },
      },
      { idempotencyKey: attempt.processorIdempotencyKey },
    )
    await recordAttemptOutcome(db, attempt.attemptId, {
      status: 'OUTCOME_RECEIVED',
      processorOutcomeRef: refund.id,
    })
    const scopeKey = claim.processorScopeKey
    if (refund.status === 'succeeded') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: {
          kind: 'succeeded',
          confirmedAmountMinorUnits: claim.principalMinorUnits,
          currency: claim.currency,
          processorStatus: refund.status,
          processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: attempt.attemptId }],
        },
      })
      return { status: terminal.status }
    }
    if (refund.status === 'failed') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: {
          kind: 'failed',
          failureReason: `stripe_refund_failed:${refund.failure_reason ?? 'unknown'}`,
          processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: attempt.attemptId }],
        },
      })
      return { status: terminal.status }
    }
    if (refund.status === 'canceled') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: { kind: 'canceled', processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: attempt.attemptId }] },
      })
      return { status: terminal.status }
    }
    const terminal = await applyRefundTerminalOutcome(db, {
      operationId: claim.operationId,
      outcome: { kind: 'provider_pending', processorStatus: refund.status, processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: attempt.attemptId }] },
    })
    return { status: terminal.status }
  } catch (err: any) {
    const message = String(err?.message ?? err)
    const neverBegan = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(message)
    if (neverBegan) {
      // Connection-refused: the network layer rejected the outbound connection
      // before any bytes were sent to Stripe's endpoint. This is safe to retry
      // under the same idempotency key.
      // Restore the attempt to PREPARED so the next poll can re-dispatch it.
      // A socket hang-up after connection is NOT included here — Stripe may
      // have received and processed the request; that case falls through to UNKNOWN.
      await db.operationAttempt.updateMany({
        where: { id: attempt.attemptId, attemptStatus: 'DISPATCHING' },
        data: { attemptStatus: 'PREPARED' },
      })
      return { status: 'ATTEMPT_PREPARED_RETRYABLE' }
    }
    await markAttemptUnknown(db, attempt.attemptId, 'AMBIGUOUS_TIMEOUT_OR_SERVER_ERROR')
    await db.financialOperation.update({ where: { id: claim.operationId }, data: { operationStatus: 'UNKNOWN' } })
    return { status: 'UNKNOWN' }
  }
}

export async function processPendingRefundOperations(db: any, limit = 5): Promise<{ skipped?: string; results?: { operationId: string; status: string }[] }> {
  if (!workerEnabled()) return { skipped: 'worker_disabled' }
  const claims = await claimPendingRefundOperations(db, limit)
  const results: { operationId: string; status: string }[] = []
  for (const claim of claims) {
    results.push({ operationId: claim.operationId, status: (await executeRefundOperation(db, claim)).status })
  }
  return { results }
}
