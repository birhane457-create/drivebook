/**
 * PI-level provenance serialization lock (fifth-stage U-2 concurrency closure).
 *
 * Both admission (which rechecks legacy evidence after acquiring the anchor row
 * lock) and any legacy evidence insertion path that runs outside the admission
 * transaction serialize on this advisory lock, keyed by the PaymentIntent ID.
 * This closes the exact race where admission completes its evidence query
 * while another transaction is inserting and committing legacy refund evidence:
 * whichever ordering occurs, the advisory lock ensures that the evidence query
 * either sees the committed rows or the insert blocks until admission
 * completes and the next admission recheck observes them.
 *
 * Database-level guarantee: `pg_advisory_xact_lock` is transaction-scoped and
 * released at commit or rollback. Both the admission transaction and any
 * evidence-insertion transaction that acquires this lock are serialized per PI.
 */

const PROVENANCE_LOCK_SEED = 4242

export async function acquirePaymentIntentProvenanceLock(
  tx: any,
  paymentIntentId: string,
): Promise<void> {
  await tx.$queryRawUnsafe(
    `SELECT pg_advisory_xact_lock(hashtextextended($1, $2))`,
    `crit2-provenance-${paymentIntentId}`,
    PROVENANCE_LOCK_SEED,
  )
}
