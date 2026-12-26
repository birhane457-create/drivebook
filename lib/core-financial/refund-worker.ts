import { markAttemptDispatchingWithLease, markAttemptUnknown, recordAttemptOutcome } from './attempts'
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

/** Lease duration in milliseconds (90 s). */
const LEASE_DURATION_MS = 90_000

function newWorkerId(): string {
  // Simple collision-resistant string; no crypto dependency required.
  return `w-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export type WorkerClaim = {
  operationId: string
  anchorPaymentReferenceId: string
  processorScopeKey: string
  principalMinorUnits: bigint
  currency: string
  /** Pre-committed attempt — created or reused atomically inside the claim transaction. */
  attemptId: string
  attemptNumber: number
  processorIdempotencyKey: string
  /**
   * Lease identity. The worker that created this claim holds a lease on the
   * attempt until claimedUntil. markAttemptDispatchingWithLease asserts this
   * value; a different workerId or an expired lease causes dispatch to fail.
   */
  workerId: string
}

/**
 * Claim up to `limit` PENDING refund operations, atomically committing a
 * durable worker lease on each attempt before returning.
 *
 * Concurrency design
 * ──────────────────
 * Phase 1 — exclusive row lock:
 *   SELECT FOR UPDATE SKIP LOCKED inside the claim transaction locks the
 *   FinancialOperation rows. A concurrent worker's SELECT skips locked rows.
 *
 * Phase 2 — durable attempt + lease:
 *   For each locked operation, the claim transaction creates (or reuses) a
 *   PREPARED OperationAttempt and stamps:
 *     claimedUntil  = now() + LEASE_DURATION_MS
 *     claimedByWorkerId = workerId (unique per claim invocation)
 *
 *   The lease is committed atomically. After the transaction commits the row
 *   lock is released, but the lease fields remain durable.
 *
 * Phase 3 — dispatch fencing:
 *   markAttemptDispatchingWithLease() transitions PREPARED → DISPATCHING by
 *   asserting claimedByWorkerId = workerId. If another worker's claim has
 *   superseded this one (lease re-claimed after expiry), the update matches
 *   zero rows and throws FIN_ATTEMPT_RACE_LOST — the original worker stops
 *   and does not dispatch.
 *
 * Crash recovery
 * ──────────────
 * If Worker A commits its claim then crashes before dispatching, the lease
 * expires after LEASE_DURATION_MS. The next Worker B poll finds a PREPARED
 * attempt with claimedUntil < now() and re-claims it, stamping its own
 * workerId and a new claimedUntil. B then dispatches under the same
 * processorIdempotencyKey — Stripe's idempotency ensures no double charge.
 *
 * A late-arriving response from A's Stripe connection (after A is considered
 * crashed) hits applyRefundTerminalOutcome, which locks the operation row.
 * If B has already transitioned to DISPATCHING or terminal, the concurrent
 * update is harmless because Stripe's idempotent response is identical and
 * the terminal state is the same.
 */
export async function claimPendingRefundOperations(db: any, limit = 5): Promise<WorkerClaim[]> {
  const workerId = newWorkerId()
  const leaseExpiry = new Date(Date.now() + LEASE_DURATION_MS)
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
      // Crash-recovery: reuse an existing PREPARED attempt whose lease has
      // expired (or was never set), giving it a fresh lease under this workerId.
      // An attempt whose lease is still valid (another active worker) is NOT
      // reused — the operation is skipped.
      const expiredAttempts: any[] = await tx.$queryRawUnsafe(
        `SELECT "id", "attemptNumber", "processorIdempotencyKey"
         FROM "OperationAttempt"
         WHERE "operationId" = $1
           AND "attemptStatus" = 'PREPARED'
           AND ("claimedUntil" IS NULL OR "claimedUntil" < now())
         ORDER BY "attemptNumber" DESC
         LIMIT 1`,
        r.id,
      )
      let attemptId: string
      let attemptNumber: number
      let processorIdempotencyKey: string

      if (expiredAttempts.length > 0) {
        // Re-claim an expired-lease attempt under this workerId.
        const existing = expiredAttempts[0]
        attemptId = existing.id
        attemptNumber = existing.attemptNumber
        processorIdempotencyKey = existing.processorIdempotencyKey
        await tx.$executeRawUnsafe(
          `UPDATE "OperationAttempt"
           SET "claimedByWorkerId" = $1, "claimedUntil" = $2
           WHERE "id" = $3 AND "attemptStatus" = 'PREPARED'`,
          workerId,
          leaseExpiry,
          attemptId,
        )
      } else {
        // No reusable attempt: check whether an active-lease attempt exists.
        // If so, skip this operation — another worker owns it.
        const activeLease: any[] = await tx.$queryRawUnsafe(
          `SELECT "id" FROM "OperationAttempt"
           WHERE "operationId" = $1
             AND "attemptStatus" = 'PREPARED'
             AND "claimedUntil" >= now()
           LIMIT 1`,
          r.id,
        )
        if (activeLease.length > 0) continue   // another worker holds an active lease

        // No existing attempt: create one with this workerId's lease.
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
            claimedByWorkerId: workerId,
            claimedUntil: leaseExpiry,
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
        workerId,
      })
    }
  })
  return claims
}

export async function executeRefundOperation(db: any, claim: WorkerClaim): Promise<{ status: string }> {
  // Transition PREPARED → DISPATCHING, asserting this worker still holds the
  // lease. Throws FIN_ATTEMPT_RACE_LOST if another worker has re-claimed after
  // lease expiry, preventing this worker from dispatching a stale claim.
  await markAttemptDispatchingWithLease(db, claim.attemptId, claim.workerId)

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
    // reached Stripe. Restore the attempt to PREPARED for the next poll.
    // The lease fields are cleared so any worker (including this one) can
    // re-claim the attempt on the next cycle.
    // Socket hang-up is NOT included — Stripe may have received that request.
    const neverBegan = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(message)
    if (neverBegan) {
      await db.operationAttempt.updateMany({
        where: { id: claim.attemptId, attemptStatus: 'DISPATCHING' },
        data: { attemptStatus: 'PREPARED', claimedByWorkerId: null, claimedUntil: null },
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
