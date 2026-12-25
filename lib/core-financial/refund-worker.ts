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
  const rows: any[] = await db.financialOperation.findMany({
    where: { kind: 'refund', operationStatus: 'PENDING' },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: {
      id: true,
      anchorId: true,
      amountMinorUnits: true,
      currency: true,
      anchor: { select: { paymentReferenceId: true, processorScopeKey: true } },
    },
  })
  return rows.map(r => ({
    operationId: r.id,
    anchorPaymentReferenceId: r.anchor?.paymentReferenceId ?? '',
    processorScopeKey: r.anchor?.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
    principalMinorUnits: BigInt(r.amountMinorUnits),
    currency: r.currency,
  }))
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
    const neverBegan = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up/i.test(message)
    if (neverBegan) {
      // No endpoint execution began; the PREPARED attempt may be re-dispatched
      // under the same identity and key.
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
