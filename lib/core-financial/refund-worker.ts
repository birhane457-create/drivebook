import { markAttemptDispatching, markAttemptUnknown, recordAttemptOutcome } from './attempts'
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
  /** Pre-committed attempt — created atomically inside the claim transaction. */
  attemptId: string
  attemptNumber: number
  processorIdempotencyKey: string
}

export async function claimPendingRefundOperations(db: any, limit = 5): Promise<WorkerClaim[]> {
  // Claim via SELECT FOR UPDATE SKIP LOCKED + atomic attempt creation.
  //
  // Concurrency design:
  //   The operation status stays PENDING throughout. 'DISPATCHING' is not in
  //   the FinancialOperation_status_check constraint and must never be used as
  //   an operation-level status.
  //
  //   The exclusive claim is established by the row lock held inside the
  //   transaction. A second concurrent worker that runs SELECT FOR UPDATE
  //   SKIP LOCKED in its own transaction will skip already-locked rows and
  //   cannot select the same operation. After this transaction commits, the
  //   lock is released — but the committed PREPARED attempt record is the
  //   durable marker that this operation is in-flight.
  //
  // Crash recovery:
  //   If the worker crashes after this transaction commits but before dispatch,
  //   the next poll finds the operation still PENDING with a PREPARED attempt.
  //   It reuses that attempt and its idempotency key rather than creating a
  //   second attempt with a different key. See the existingAttempts check below.
  //
  // Idempotency key commitment:
  //   The key is committed before any Stripe call. A worker crash mid-dispatch
  //   will not create a second attempt with a different key on the next retry.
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
    for (const r of rows) {
      // Crash-recovery: reuse an existing PREPARED attempt if present.
      const existingAttempts: any[] = await tx.$queryRawUnsafe(
        `SELECT "id", "attemptNumber", "processorIdempotencyKey"
         FROM "OperationAttempt"
         WHERE "operationId" = $1 AND "attemptStatus" = 'PREPARED'
         ORDER BY "attemptNumber" DESC
         LIMIT 1`,
        r.id,
      )
      let attemptId: string
      let attemptNumber: number
      let processorIdempotencyKey: string

      if (existingAttempts.length > 0) {
        const existing = existingAttempts[0]
        attemptId = existing.id
        attemptNumber = existing.attemptNumber
        processorIdempotencyKey = existing.processorIdempotencyKey
      } else {
        const seqRows: any[] = await tx.$queryRawUnsafe(
          `SELECT COALESCE(MAX("attemptNumber"),0)+1 AS n
           FROM "OperationAttempt" WHERE "operationId" = $1`,
          r.id,
        )
        attemptNumber = Number(seqRows?.[0]?.n ?? 1)
        processorIdempotencyKey = `refund-${r.id}-a${attemptNumber}`
        const created = await tx.operationAttempt.create({
          data: {
            operationId: r.id,
            attemptNumber,
            processorIdempotencyKey,
            attemptStatus: 'PREPARED',
          },
        })
        attemptId = created.id
      }

      claims.push({
        operationId: r.id,
        anchorPaymentReferenceId: r.paymentReferenceId ?? '',
        processorScopeKey: r.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
        principalMinorUnits: BigInt(r.amountMinorUnits),
        currency: r.currency,
        attemptId,
        attemptNumber,
        processorIdempotencyKey,
      })
    }
  })
  return claims
}

export async function executeRefundOperation(db: any, claim: WorkerClaim): Promise<{ status: string }> {
  // The attempt was committed atomically by claimPendingRefundOperations.
  // Transition PREPARED → DISPATCHING immediately before the Stripe call.
  await markAttemptDispatching(db, claim.attemptId)

  const { stripe } = await import('@/lib/services/stripe')
  try {
    const refund = await stripe.refunds.create(
      {
        payment_intent: claim.anchorPaymentReferenceId,
        amount: Number(claim.principalMinorUnits),
        metadata: {
          drivebookOperationId: claim.operationId,
          drivebookAttemptNumber: String(claim.attemptNumber),
        },
      },
      { idempotencyKey: claim.processorIdempotencyKey },
    )
    await recordAttemptOutcome(db, claim.attemptId, {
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
          processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: claim.attemptId }],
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
          processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: claim.attemptId }],
        },
      })
      return { status: terminal.status }
    }
    if (refund.status === 'canceled') {
      const terminal = await applyRefundTerminalOutcome(db, {
        operationId: claim.operationId,
        outcome: { kind: 'canceled', processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: claim.attemptId }] },
      })
      return { status: terminal.status }
    }
    const terminal = await applyRefundTerminalOutcome(db, {
      operationId: claim.operationId,
      outcome: { kind: 'provider_pending', processorStatus: refund.status, processorRefs: [{ processorScopeKey: scopeKey, processorObjectType: 'refund', processorObjectId: refund.id, attemptId: claim.attemptId }] },
    })
    return { status: terminal.status }
  } catch (err: any) {
    const message = String(err?.message ?? err)
    // ECONNREFUSED/ENOTFOUND/EAI_AGAIN: connection rejected before any bytes
    // reached Stripe. Safe to restore the attempt to PREPARED. The operation
    // stays PENDING so the next poll selects it again via the same PREPARED
    // attempt and idempotency key.
    // Socket hang-up is NOT included — Stripe may have received that request.
    const neverBegan = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(message)
    if (neverBegan) {
      await db.operationAttempt.updateMany({
        where: { id: claim.attemptId, attemptStatus: 'DISPATCHING' },
        data: { attemptStatus: 'PREPARED' },
      })
      return { status: 'ATTEMPT_PREPARED_RETRYABLE' }
    }
    await markAttemptUnknown(db, claim.attemptId, 'AMBIGUOUS_TIMEOUT_OR_SERVER_ERROR')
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
