# CRIT-1 — Final Locking Contract

**Status:** Contract complete. Pending reviewer approval before implementation.
**Supersedes:** `docs/AUTHORIZATION_CONCURRENCY_PROTOCOL.md` (design document)
**Companion:** `docs/CRIT1_WRITER_INVENTORY.md` (writer inventory)

---

## Resolved design issues

### Issue 1 — Canonical lock identity

**Problem identified:** Two businessId conventions coexist in the codebase:
- `Provider.businessId` — the actual FK field (nullable `String?`)
- `biz_${providerId}` — a synthetic convention used by `business/capabilities` and
  `business/ai-config` routes, derived from `session.user.providerId`

Both conventions appear in existing code. The lock key scheme must use a single
canonical source. Using the synthetic convention risks locking a different "business"
than the one identified by the actual FK.

**Decision:** Lock keys are always derived from `Provider.businessId` (the DB field),
read inside the transaction client before the lock is acquired. If `Provider.businessId`
is null, only the provider lock is acquired. The synthetic `biz_${providerId}` convention
is NOT used as a lock key.

**How each writer obtains businessId inside the transaction:**

| Writer | Source |
|---|---|
| Lifecycle mutation routes | `tx.provider.findUnique({ select: { businessId } })` on `booking.providerId` |
| Admin routes (approve/reject/subscription/compliance) | `tx.provider.findUnique({ select: { businessId } })` on the `providerId` from the request |
| `check-trial-expiry` | `provider.businessId` from `lockProvider(tx, trial.providerId)` — `SELECT *` returns all columns including `businessId` |
| Stripe webhook | `provider.businessId` from `lockProvider(tx, undefined, stripeCustomerId)` — same `SELECT *` |
| `business/ai-config` and `business/capabilities` | `tx.provider.findUnique({ select: { businessId } })` on `session.user.providerId` (requires transaction wrapping — see Issue 3) |

---

### Issue 2 — Lock acquisition order vs existing FOR UPDATE

**Problem identified:** `check-trial-expiry` and the Stripe webhook both call
`lockProvider()` (which issues `SELECT ... FOR UPDATE`) as the **first** operation
inside their `prisma.$transaction`. If the advisory lock is added after the FOR UPDATE,
and lifecycle mutations acquire advisory lock before FOR UPDATE, the two orderings
conflict and produce deadlock potential.

**Required order (every participant must follow):**
1. Advisory lock (business first, then provider)
2. FOR UPDATE row lock (via `lockProvider` / `lockProviderAndSubscription`)
3. Authorization re-read
4. Mutation

**Impact on existing writers:**
- `check-trial-expiry` and Stripe webhook must be restructured to acquire the advisory
  lock **before** calling `lockProvider` / `lockProviderAndSubscription`
- The advisory lock requires `businessId`, which currently comes from `lockProvider`'s
  return value. The fix: read `businessId` with a plain `SELECT` (no FOR UPDATE) before
  acquiring the advisory lock, then call `lockProvider` after.

**Restructured `check-trial-expiry` protocol:**
```
prisma.$transaction(async (tx) => {
  // 1. Read businessId (plain SELECT, no FOR UPDATE)
  const provider = await tx.provider.findUnique({
    where: { id: trial.providerId },
    select: { businessId: true },
  })
  // 2. Advisory locks (business first)
  await acquireAuthLock(tx, { businessId: provider?.businessId, providerId: trial.providerId })
  // 3. FOR UPDATE (existing lockProvider call)
  const lockedProvider = await lockProvider(tx, trial.providerId)
  // 4. CAS + mutation (unchanged)
})
```

**Stripe webhook protocol:** same pattern — read `businessId` from Provider before
calling `lockProviderAndSubscription`.

**Safety of the plain-SELECT step:** The plain SELECT reads `businessId` before the
advisory lock. If `businessId` changes between this read and the advisory lock, the
lock will be on the wrong key. `Provider.businessId` is an immutable FK set at
registration and never changed after that — this is confirmed by source inspection
(no route writes `Provider.businessId` after provider creation). The plain SELECT is safe.

---

### Issue 3 — Transaction wrapping of unverified routes

**Problem identified:** Two routes write authorization fields outside a Prisma
transaction:

**`app/api/business/capabilities/route.ts` (PUT):**
Current code uses `prisma.businessCapabilities.upsert(...)` directly with no
`prisma.$transaction`. Must be wrapped.

**`app/api/business/ai-config/route.ts` (PUT):**
Current code uses `prisma.businessCapabilities.upsert(...)` and
`prisma.businessAIConfig.upsert(...)` directly with no `prisma.$transaction`.
Both writes must be inside a single transaction.

**Required fix for each route:**
```typescript
await prisma.$transaction(async (tx) => {
  const provider = await tx.provider.findUnique({
    where: { id: session.user.providerId },
    select: { businessId: true },
  })
  await acquireAuthLock(tx, { businessId: provider?.businessId })
  // existing upsert call(s), using tx instead of prisma
})
```

---

## Complete lock acquisition protocol

### `lib/db/advisory-lock.ts`

```typescript
import { Prisma } from '@prisma/client'

/**
 * Acquire exclusive transaction-scoped PostgreSQL advisory locks for
 * authorization state changes. Must be called inside prisma.$transaction.
 * Released automatically on commit or rollback.
 *
 * Lock key derivation:
 *   business-auth-{businessId}  hashtext('business-auth-' || businessId)
 *   provider-auth-{providerId}  hashtext('provider-auth-' || providerId)
 *
 * Both businessId and providerId must come from Provider.businessId (the DB
 * field), not from synthetic biz_${providerId} conventions.
 *
 * Always acquire business lock before provider lock to prevent deadlock.
 * Always acquire advisory locks before any FOR UPDATE row locks.
 */
export async function acquireAuthLock(
  tx: Prisma.TransactionClient,
  keys: { businessId?: string | null; providerId?: string },
): Promise<void> {
  if (keys.businessId) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${'business-auth-' + keys.businessId}))`
  }
  if (keys.providerId) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${'provider-auth-' + keys.providerId}))`
  }
}
```

### Lifecycle mutation (cancel / reschedule) — updated protocol

```
prisma.$transaction({ isolationLevel: 'Serializable' }, async (tx) => {
  1. tx.booking.findUnique({ select: { providerId } })
  2. tx.provider.findUnique({ select: { businessId } })
  3. acquireAuthLock(tx, { businessId, providerId })   // advisory locks
  4. authorizeFinalReceptionistProvider(req, booking, action, tx)
  5. consumeCustomerBookingLifecycleProof(proof, tx)
  6. booking CAS updateMany
})
```

### Provider-scoped writer protocol (all 7 admin routes + cron + webhook)

```
prisma.$transaction(async (tx) => {
  1. tx.provider.findUnique({ select: { businessId } })  // plain SELECT
  2. acquireAuthLock(tx, { businessId, providerId })     // advisory locks
  3. lockProvider(tx, providerId)                        // FOR UPDATE (if applicable)
  4. write authorization fields
})
```

### Business-scoped writer protocol (3 routes, requires transaction wrapping)

```
prisma.$transaction(async (tx) => {
  1. tx.provider.findUnique({ select: { businessId } })  // plain SELECT
  2. acquireAuthLock(tx, { businessId })                 // business lock only
  3. write BusinessCapabilities / BusinessAIConfig
})
```

---

## hashtext collision note

`hashtext(text)` can produce identical bigints for different strings. The collision
probability for any two distinct lock keys under typical DriveBook usage (dozens of
providers, one business) is negligible. The key scheme is documented here so collisions
are detectable if lock contention anomalies are observed in production.

---

## Webhook latency

Advisory locks are held only for the duration of the database transaction, which
excludes Stripe API calls (per the existing "all Stripe I/O MUST occur BEFORE entering
database transaction" invariant in `subscription-lifecycle.ts`). A webhook handler
waiting for the advisory lock therefore waits only for the booking transaction to
commit — typically milliseconds. Stripe's webhook retry policy (retries over 72 hours)
makes brief delays acceptable.

---

## Complete acceptance criteria

A PR implementing CRIT-1 is not ready to merge until all of the following are met:

1. `lib/db/advisory-lock.ts` exists and uses `$queryRaw`, matching the contract above.
2. Both lifecycle mutation routes acquire advisory locks before `authorizeFinalReceptionistProvider`.
3. All 7 provider-scoped admin writers acquire advisory locks before writing.
4. `check-trial-expiry` acquires advisory locks before calling `lockProvider`.
5. Stripe webhook acquires advisory locks before calling `lockProviderAndSubscription`
   at all 5 write sites.
6. `business/ai-config` and `business/capabilities` PUT handlers wrapped in
   `prisma.$transaction` with advisory lock acquisition.
7. All participants use `Provider.businessId` (not `biz_${providerId}`) as the
   lock key source.
8. Lock acquisition order is advisory-lock-first, FOR-UPDATE-second at every
   participating transaction.
9. TypeScript: 0 errors.
10. Concurrent test: a lifecycle mutation holding the advisory lock prevents
    a provider-scoped authorization change from committing until the mutation
    completes (and vice versa).
11. Deadlock test: two mutations acquiring business + provider locks in the declared
    order do not deadlock.

---

## What this does NOT protect

- Authorization changes that commit before the lifecycle mutation starts.
- Direct database writes outside application code (manual ops, Prisma Studio).
- Background jobs not enrolled in the protocol (confirmed none exist in the application
  code layer per the writer inventory).
