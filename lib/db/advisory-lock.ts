import { Prisma } from '@prisma/client'

/**
 * Acquire exclusive transaction-scoped PostgreSQL advisory locks for
 * authorization state changes.
 *
 * MUST be called inside prisma.$transaction.
 * Released automatically on commit or rollback.
 * MUST be called before any FOR UPDATE row locks in the same transaction.
 * MUST NOT be called with both keys absent.
 *
 * Lock key derivation (64-bit, seed 42):
 *   hashtextextended('business-auth-' || businessId, 42)
 *   hashtextextended('provider-auth-' || providerId, 42)
 *
 * businessId must be Provider.businessId (the DB field = Business.id = biz_${providerId}).
 * Never pass a synthetic biz_${x} string computed from session data as businessId.
 * Always read Provider.businessId from the transaction client.
 *
 * Seed 42 is an arbitrary, fixed DriveBook convention for hashtextextended. It
 * produces a different hash derivation from using seed 0 with hashtextextended,
 * reducing accidental overlap with code using a different seed or hash derivation.
 * It does not create a separate PostgreSQL advisory-lock namespace. Any code using
 * the same hashtextextended derivation, seed 42, and input string will contend on
 * the same lock. All DriveBook advisory-lock acquisitions must use this exact
 * derivation and seed to remain consistent.
 *
 * Lock acquisition blocks until available; on lock_timeout it throws a
 * PostgreSQL error that aborts the transaction. No silent fallback to
 * an unlocked write exists.
 */
export async function acquireAuthLock(
  tx: Prisma.TransactionClient,
  keys: { businessId?: string | null; providerId?: string },
): Promise<void> {
  // Validate every supplied identifier before acquiring either lock.
  // null/undefined: permitted (skips that lock level as per null-businessId policy).
  // Explicitly supplied empty or whitespace-only string: always rejected, even if
  // the other identifier is valid — a supplied-but-empty key indicates a caller
  // bug that must not silently skip a lock level.
  if (keys.businessId !== undefined && keys.businessId !== null) {
    if (!keys.businessId.trim()) {
      throw new Error(
        'acquireAuthLock: businessId was supplied but is empty or whitespace-only'
      )
    }
  }
  if (keys.providerId !== undefined) {
    if (!keys.providerId.trim()) {
      throw new Error(
        'acquireAuthLock: providerId was supplied but is empty or whitespace-only'
      )
    }
  }
  // Reject calls where both keys are absent (null/undefined counts as absent).
  const effectiveBusiness = keys.businessId ?? null
  const effectiveProvider = keys.providerId ?? null
  if (!effectiveBusiness && !effectiveProvider) {
    throw new Error(
      'acquireAuthLock: at least one of businessId or providerId must be a non-empty string'
    )
  }
  // Business lock first (consistent global order prevents deadlock).
  if (effectiveBusiness) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'business-auth-' + effectiveBusiness}, 42))`
  }
  // Provider lock second.
  if (effectiveProvider) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'provider-auth-' + effectiveProvider}, 42))`
  }
}
