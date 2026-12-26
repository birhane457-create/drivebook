import { markAttemptDispatchingWithLease, markAttemptUnknown, recordAttemptOutcome } from './attempts'
import { applyRefundTerminalOutcome } from './terminal'
import { buildStripeProcessorScope } from '@/lib/driving-financial/refund-policy'
import { finError } from './errors'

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
   * Lease identity. markAttemptDispatchingWithLease asserts this value and
   * the lease expiry. A different workerId or an expired lease causes dispatch
   * to fail before any Stripe call is made.
   */
  workerId: string
  /**
   * When true, this claim recovered an in-progress DISPATCHING attempt from a
   * previous worker. The caller should NOT call markAttemptDispatchingWithLease
   * — the attempt is already DISPATCHING — and should instead query the
   * operation for its current terminal status to decide whether reconciliation
   * is needed.
   */
  isDispatchingRecovery?: boolean
}

/**
 * Claim up to `limit` PENDING refund operations, atomically committing a
 * durable worker lease on each attempt.
 *
 * Concurrency design
 * ──────────────────
 * Phase 1 — exclusive row lock:
 *   SELECT FOR UPDATE SKIP LOCKED inside the claim transaction locks the
 *   FinancialOperation rows for the duration of the transaction.
 *
 * Phase 2 — attempt classification per locked operation:
 *   The claim examines existing OperationAttempt rows in this priority order:
 *
 *   a) DISPATCHING attempt:
 *      A previous worker reached the dispatch gate and is (or was) in the
 *      middle of calling Stripe. We must not create another attempt with a
 *      different idempotency key — that would risk a double refund.
 *      Strategy: return the DISPATCHING attempt as an isDispatchingRecovery
 *      claim. The caller skips markAttemptDispatchingWithLease (the attempt
 *      is already DISPATCHING) and checks the operation's current terminal
 *      status. If the operation is still PENDING, the Stripe request outcome
 *      is unknown; the terminal path will route it to UNKNOWN / manual review.
 *
 *   b) Expired-lease PREPARED attempt (claimedUntil IS NULL OR < now()):
 *      A previous worker committed a lease but crashed before dispatching.
 *      Re-claim the attempt under this workerId with a fresh lease using an
 *      atomic UPDATE … RETURNING to detect concurrent re-claims. Same
 *      idempotency key is preserved — Stripe won't double-charge.
 *
 *   c) Active-lease PREPARED attempt (claimedUntil >= now()):
 *      Another worker is actively claiming this operation. Skip it; the
 *      active worker will dispatch it.
 *
 *   d) No existing attempt:
 *      Create a fresh attempt with this workerId's lease.
 *
 * Phase 3 — dispatch fencing:
 *   markAttemptDispatchingWithLease() asserts BOTH claimedByWorkerId = workerId
 *   AND claimedUntil >= now() in the update predicate. Zero-row update throws
 *   FIN_ATTEMPT_RACE_LOST — the original worker stops without dispatching.
 *
 * Crash recovery
 * ──────────────
 * Crash before PREPARED → DISPATCHING:
 *   Lease expires → next worker re-claims via path (b) → same idempotency key.
 *
 * Crash after DISPATCHING, before terminal:
 *   DISPATCHING attempt is detected via path (a) → returned as
 *   isDispatchingRecovery. The recovery worker checks the operation status.
 *   If still PENDING, the outcome is unknown; mark UNKNOWN for reconciliation.
 *   This is safe because the DISPATCHING attempt already has the idempotency
 *   key committed — if Stripe processed it, the reconciliation path resolves it.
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
      // ── Path (a): DISPATCHING attempt — in-progress recovery ───────────
      const dispatchingAttempts: any[] = await tx.$queryRawUnsafe(
        `SELECT "id", "attemptNumber", "processorIdempotencyKey"
         FROM "OperationAttempt"
         WHERE "operationId" = $1 AND "attemptStatus" = 'DISPATCHING'
         ORDER BY "attemptNumber" DESC
         LIMIT 1`,
        r.id,
      )
      if (dispatchingAttempts.length > 0) {
        const d = dispatchingAttempts[0]
        claims.push({
          operationId: r.id,
          anchorPaymentReferenceId: r.paymentReferenceId ?? '',
          processorScopeKey: r.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
          principalMinorUnits: BigInt(r.amountMinorUnits),
          currency: r.currency,
          attemptId: d.id,
          attemptNumber: d.attemptNumber,
          processorIdempotencyKey: d.processorIdempotencyKey,
          workerId,
          isDispatchingRecovery: true,
        })
        continue
      }

      // ── Path (b): expired-lease PREPARED attempt — crash recovery ───────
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
      if (expiredAttempts.length > 0) {
        const existing = expiredAttempts[0]
        // Atomic re-claim: assert attemptStatus = PREPARED and the same expiry
        // condition to guard against a concurrent re-claim between the SELECT
        // and this UPDATE.
        const reclaimResult: any[] = await tx.$queryRawUnsafe(
          `UPDATE "OperationAttempt"
           SET "claimedByWorkerId" = $1, "claimedUntil" = $2
           WHERE "id" = $3
             AND "attemptStatus" = 'PREPARED'
             AND ("claimedUntil" IS NULL OR "claimedUntil" < now())
           RETURNING "id"`,
          workerId,
          leaseExpiry,
          existing.id,
        )
        if (reclaimResult.length === 0) {
          // Another worker won the race to re-claim this attempt.
          // Treat as active lease — skip the operation.
          continue
        }
        claims.push({
          operationId: r.id,
          anchorPaymentReferenceId: r.paymentReferenceId ?? '',
          processorScopeKey: r.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
          principalMinorUnits: BigInt(r.amountMinorUnits),
          currency: r.currency,
          attemptId: existing.id,
          attemptNumber: existing.attemptNumber,
          processorIdempotencyKey: existing.processorIdempotencyKey,
          workerId,
        })
        continue
      }

      // ── Path (c): active-lease PREPARED attempt — skip ──────────────────
      const activeLease: any[] = await tx.$queryRawUnsafe(
        `SELECT "id" FROM "OperationAttempt"
         WHERE "operationId" = $1
           AND "attemptStatus" = 'PREPARED'
           AND "claimedUntil" >= now()
         LIMIT 1`,
        r.id,
      )
      if (activeLease.length > 0) continue

      // ── Path (d): no existing attempt — create fresh ────────────────────
      const seqRows: any[] = await tx.$queryRawUnsafe(
        `SELECT COALESCE(MAX("attemptNumber"),0)+1 AS n
         FROM "OperationAttempt" WHERE "operationId" = $1`,
        r.id,
      )
      const attemptNumber = Number(seqRows?.[0]?.n ?? 1)
      const processorIdempotencyKey = `refund-${r.id}-a${attemptNumber}`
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
      claims.push({
        operationId: r.id,
        anchorPaymentReferenceId: r.paymentReferenceId ?? '',
        processorScopeKey: r.processorScopeKey ?? buildStripeProcessorScope({}).processorScopeKey,
        principalMinorUnits: BigInt(r.amountMinorUnits),
        currency: r.currency,
        attemptId: created.id,
        attemptNumber,
        processorIdempotencyKey,
        workerId,
      })
    }
  })
  return claims
}

export async function executeRefundOperation(db: any, claim: WorkerClaim): Promise<{ status: string }> {
  // isDispatchingRecovery: a previous worker reached DISPATCHING but the
  // outcome is unknown. Mark the attempt UNKNOWN so it enters the manual
  // reconciliation path. Do not call Stripe again — the idempotency key is
  // the same, but we have no evidence the previous call did not succeed.
  if (claim.isDispatchingRecovery) {
    const op = await db.financialOperation.findUnique({
      where: { id: claim.operationId },
      select: { operationStatus: true },
    })
    if (op?.operationStatus === 'PENDING') {
      await markAttemptUnknown(db, claim.attemptId, 'DISPATCHING_RECOVERY_PENDING_OUTCOME')
      await db.financialOperation.update({
        where: { id: claim.operationId },
        data: { operationStatus: 'UNKNOWN' },
      })
      return { status: 'DISPATCHING_RECOVERY_UNKNOWN' }
    }
    // Operation already reached a terminal state — no action needed.
    return { status: `DISPATCHING_RECOVERY_${op?.operationStatus ?? 'TERMINAL'}` }
  }

  // Normal path: transition PREPARED → DISPATCHING, asserting both worker
  // identity AND an unexpired lease. Zero-row update means this worker's
  // claim was superseded; stop without dispatching.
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
    // reached Stripe. Restore the attempt to PREPARED with cleared lease so
    // any worker can re-claim it on the next cycle.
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
