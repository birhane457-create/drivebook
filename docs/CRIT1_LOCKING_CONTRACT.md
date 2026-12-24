# CRIT-1 — Final Locking Contract (revision 2)

**Status:** Revised per reviewer findings. Pending re-approval before implementation.
**Supersedes:** revision 1 of this document
**Companion documents:** `docs/CRIT1_WRITER_INVENTORY.md`, `docs/CRIT1_AUTHORIZATION_CONCURRENCY_WORKSTREAM.md`

---

## Business identity reconciliation

**Finding resolved:** The `biz_${providerId}` convention is not synthetic. It is the
actual `Business.id` value assigned at registration:

```typescript
// lib/registration/perform-registration.ts line 215
const businessId = `biz_${provider.id}`
await createBusinessFromTemplate(prisma, businessId, provider.id, templateConfig)
```

`createBusinessFromTemplate` (lib/presets/loader.ts):
1. Creates `Business` with `id: businessId` = `biz_${provider.id}`
2. Creates `BusinessCapabilities`, `BusinessAIConfig` with `businessId` FK pointing to that id
3. Sets `Provider.businessId = biz_${provider.id}` via raw SQL (WLA-012)

**Conclusion:** `Provider.businessId` = `biz_${provider.id}` = `Business.id`.
The routes using `biz_${session.user.providerId}` to look up `BusinessCapabilities` and
`BusinessAIConfig` are operating on the exact same records read by
`authorizeFinalReceptionistProvider`. Locking `Provider.businessId` protects the same
authorization records.

---

## Null businessId — corrected behaviour

**Finding resolved:** `Provider.businessId` is null only on providers that:
- Were created before the WLA-012 migration (pre-baseline legacy records), or
- Had `createBusinessFromTemplate` fail silently during registration

Such providers have no `Business`, `BusinessCapabilities`, or `BusinessAIConfig` record.
`authorizeFinalReceptionistProvider` will reject them at the `business.isActive` check
before any mutation is attempted.

**Revised contract — fail closed on null businessId:**

The lock helper now validates its inputs. The calling code for lifecycle mutations and
provider-scoped writers must verify `Provider.businessId` is non-null before calling
`acquireAuthLock`. If it is null:
- Lifecycle mutations: abort with 403 (authorization will fail anyway; this avoids the
  race entirely)
- Provider-scoped admin writers: proceed with provider-only lock (acceptable because
  no business-level authorization records exist to protect)
- Business-scoped writers: **abort with an explicit error** — a business-scoped write
  cannot proceed if the provider has no canonical businessId, because there is no
  authorized business record to write to

**Revised null handling summary:**

| Writer type | businessId null action |
|---|---|
| Lifecycle mutation | Abort transaction with 403 before acquiring any lock |
| Provider-scoped admin (approve/reject/suspend/subscription) | Acquire provider lock only; no business lock |
| Business-scoped admin (ai-receptionist, ai-config, capabilities) | Abort with explicit error — cannot write to a business record for a provider with no businessId |
| check-trial-expiry | Acquire provider lock only (the subscription expiry still applies; no business records exist) |
| Stripe webhook | Acquire provider lock only |

---

## Writer count reconciliation

**Finding resolved:** The previous acquisition table contained 12 rows because
`admin/instructors/[id]/ai-receptionist` was listed separately from the inventory's
business-scoped classification, and lifecycle mutations were counted as one writer
(cancel + reschedule share the same protocol).

**Corrected count: 11 distinct writers**

| # | Writer | Lock scope |
|---|---|---|
| 1 | Lifecycle mutations (cancel + reschedule — 2 routes, same protocol) | Business + provider |
| 2 | `admin/documents/compliance` | Business + provider |
| 3 | `admin/documents/instructor/[id]/approve` | Business + provider |
| 4 | `admin/documents/instructor/[id]/reject` | Business + provider |
| 5 | `admin/instructors/[id]/approve` | Business + provider |
| 6 | `admin/instructors/[id]/reject` | Business + provider |
| 7 | `admin/instructors/[id]/subscription` | Business + provider |
| 8 | `admin/instructors/[id]/ai-receptionist` (POST/PATCH) | Business only |
| 9 | `business/ai-config` (PUT) | Business only |
| 10 | `business/capabilities` (PUT) | Business only |
| 11 | `cron/check-trial-expiry` | Business + provider (or provider-only if businessId null) |
| 12 | Stripe webhook subscription events (5 write sites, same protocol) | Business + provider (or provider-only if businessId null) |

Note: Items 11 and 12 bring the total to 12 distinct writer processes. The count of
"11" in the inventory referred to 11 distinct code locations; the lifecycle mutations
(item 1) cover 2 routes sharing one protocol. If counting code locations: 12. If
counting logical participants: 12. This document uses 12 going forward.

---

## Lock key derivation — strengthened

**Finding resolved:** `hashtext` is 32-bit internally, extended to 64-bit by PostgreSQL
advisory lock plumbing. The birthday-paradox collision probability (~N²/2³²) is higher
than stated. For 100 providers this is ~0.00023%, not negligible at high scale.

**Revised key derivation:** Use `hashtextextended(text, int8)` with a fixed seed to
produce a true 64-bit hash, reducing collision probability to ~N²/2⁶⁴ — negligible
at any realistic DriveBook scale.

```sql
-- Business lock key
SELECT pg_advisory_xact_lock(hashtextextended('business-auth-' || $businessId, 42))

-- Provider lock key
SELECT pg_advisory_xact_lock(hashtextextended('provider-auth-' || $providerId, 42))
```

The seed `42` is an arbitrary, fixed DriveBook convention for `hashtextextended`.
It produces a different hash derivation from using seed `0` with `hashtextextended`,
reducing accidental overlap with code using a different seed or hash derivation.
It does **not** create a separate PostgreSQL advisory-lock namespace — any code
using the same `hashtextextended` derivation, seed `42`, and input string will
contend on the same lock. All DriveBook advisory-lock acquisitions must use this
exact derivation and seed to remain consistent.

**Collision caveat:** A collision between two distinct lock keys causes two unrelated
transactions to serialize unnecessarily — a performance issue, not a correctness
failure. It does not cause unlocked writes. Detectable via unexplained lock contention
in production monitoring.

---

## `lib/db/advisory-lock.ts` — full revised specification

```typescript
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
```

---

## Webhook clarification

**Finding resolved:** The five Stripe webhook write sites are distinct execution paths
within a single route handler (`app/api/stripe/webhook/route.ts`). Each path is
triggered by a different Stripe event type (`checkout.session.completed`,
`customer.subscription.updated`, `customer.subscription.deleted`, etc.). Each path
creates its own `prisma.$transaction`.

The advisory lock is acquired once per transaction — not once per route invocation. A
single webhook delivery creates one transaction; the lock is acquired at the start of
that transaction before any `lockProvider` or `lockProviderAndSubscription` call.

There are 5 write sites = 5 transaction boundaries = 5 places where the lock acquisition
must be added. Each is independently correct.

---

## Advisory lock acquisition order — complete protocol

### Step ordering for all participants

```
1. Plain SELECT provider.businessId (no FOR UPDATE)
   -> tx.provider.findUnique({ select: { businessId: true } })
   -> Abort if provider not found (see null-businessId policy above)

2. acquireAuthLock(tx, { businessId, providerId })
   -> business lock (hashtextextended) if businessId non-null
   -> provider lock (hashtextextended) if providerId provided

3. FOR UPDATE row lock (where applicable)
   -> lockProvider(tx, providerId) or lockProviderAndSubscription(tx, ...)
   -> Only for check-trial-expiry and Stripe webhook

4. Authorization re-read (lifecycle mutations only)
   -> authorizeFinalReceptionistProvider(req, booking, action, tx)

5. Mutation
   -> write authorization fields / consume proof + booking CAS
```

**Transaction wrapping for unverified routes:**

`business/capabilities` PUT and `business/ai-config` PUT currently write outside any
`prisma.$transaction`. Both require wrapping. The wrapped protocol for each:

```typescript
// business/capabilities PUT
await prisma.$transaction(async (tx) => {
  const provider = await tx.provider.findUnique({
    where: { id: session.user.providerId },
    select: { businessId: true },
  })
  if (!provider) return NextResponse.json({ error: 'Provider not found' }, { status: 404 })
  if (!provider.businessId) {
    return NextResponse.json({ error: 'Provider has no canonical business identity' }, { status: 409 })
  }
  await acquireAuthLock(tx, { businessId: provider.businessId })
  await (tx as any).businessCapabilities.upsert(...)  // existing write, now inside tx
})

// business/ai-config PUT (same pattern, two upserts)
await prisma.$transaction(async (tx) => {
  const provider = await tx.provider.findUnique({
    where: { id: session.user.providerId },
    select: { businessId: true },
  })
  if (!provider) return NextResponse.json({ error: 'Provider not found' }, { status: 404 })
  if (!provider.businessId) {
    return NextResponse.json({ error: 'Provider has no canonical business identity' }, { status: 409 })
  }
  await acquireAuthLock(tx, { businessId: provider.businessId })
  await (tx as any).businessCapabilities.upsert(...)
  await (tx as any).businessAIConfig.upsert(...)
})
```

---

## `Provider.businessId` immutability — scope and classification

`Provider.businessId` is set once at registration by `createBusinessFromTemplate` and
is not written by any application route thereafter (confirmed by source inspection of
all files in `app/api/` and `lib/`).

This is a **source-level finding, not a database-enforced invariant**. No PostgreSQL
CHECK constraint, trigger, or immutability rule prevents a direct SQL `UPDATE` from
changing the value. The residual risk of an external direct-database write changing
`Provider.businessId` between the plain SELECT (step 1) and the advisory lock
acquisition (step 2) is classified as an **accepted operational limitation**, consistent
with the inventory's scope boundary. It is not a database guarantee.

---

## Concurrency test requirements — expanded

The following tests are required before the PR is ready to merge:

**T1 — Lock serialization (lifecycle vs provider-scoped writer):**
- Thread A: lifecycle cancellation transaction acquires advisory lock on provider P,
  then sleeps 200ms inside the transaction before committing
- Thread B: `admin/instructors/[id]/subscription` transaction on the same provider P
  attempts to acquire the advisory lock
- Assert: Thread B is blocked until Thread A commits
- Assert: Final database state matches the expected outcome for the last-committed
  transaction (not an interleaved state)

**T2 — Lock serialization (lifecycle vs business-scoped writer):**
- Thread A: lifecycle cancellation on a provider belonging to business B acquires
  business advisory lock, sleeps 200ms
- Thread B: `business/ai-config` PUT on the same business B acquires business advisory lock
- Assert: Thread B is blocked until Thread A commits
- Assert: `BusinessAIConfig.allowedActions` reflects the expected value

**T3 — Deadlock: two lifecycle mutations on different providers in the same business:**
- Thread A: lifecycle cancellation on provider P1 (business B)
- Thread B: lifecycle cancellation on provider P2 (same business B)
- Both acquire business lock B first, then their respective provider locks
- Assert: neither transaction deadlocks; both complete
- Assert: final booking states are independent and correct

**T4 — Lock acquisition failure causes transaction rollback:**
- Inside the test transaction, execute `SET LOCAL lock_timeout = '100ms'` via
  `tx.$executeRaw` to apply the timeout only to that connection's current transaction
  (not session-wide, avoiding interference with Prisma's connection pool)
- Hold the same advisory lock from a separate database connection before the test
  transaction attempts to acquire it
- Assert: lock acquisition raises a PostgreSQL `55P03 lock_not_available` exception
  (surfaced as a Prisma error) within the timeout window
- Assert: the calling transaction is fully rolled back — verified by confirming no
  booking CAS write, no `BookingLifecycleProof.consumedAt` update, and no
  authorization field change persisted to the database

**T5 — Null businessId causes explicit rejection:**
- Create a provider with `businessId = null`
- Attempt lifecycle cancellation via the AI receptionist
- Assert: returns 403 before any mutation
- Assert: `BookingLifecycleProof.consumedAt` remains null (transaction aborted before consumption)

**T6 — Null businessId for business-scoped writer causes explicit rejection:**
- Create a provider with `businessId = null`
- Attempt `business/capabilities` PUT for that provider
- Assert: returns 409 with the documented error message
- Assert: `BusinessCapabilities` record is not created or modified

---

## Complete acceptance criteria

A PR implementing CRIT-1 is not ready to merge until all of the following pass:

1. `lib/db/advisory-lock.ts` matches the revised specification exactly: `hashtextextended` with seed 42; supplied empty/whitespace-only identifiers rejected before either lock is acquired regardless of whether the other identifier is valid; null/undefined permitted per policy; both absent rejected.
2. Both lifecycle mutation routes read `provider.businessId` inside the transaction and abort with 403 if null.
3. Both lifecycle mutation routes acquire advisory locks before `authorizeFinalReceptionistProvider`.
4. The following six admin **provider-scoped** routes (entries #2–#7 in the writer table) acquire both business and provider advisory locks before writing:
   - `admin/documents/compliance`
   - `admin/documents/instructor/[id]/approve`
   - `admin/documents/instructor/[id]/reject`
   - `admin/instructors/[id]/approve`
   - `admin/instructors/[id]/reject`
   - `admin/instructors/[id]/subscription`
5. `admin/instructors/[id]/ai-receptionist` (entry #8) is **business-scoped** — it writes only `BusinessCapabilities.aiReceptionist` and `BusinessAIConfig.allowedActions`, which are records belonging to the business, not the provider directly. It acquires **the business lock only** (no provider lock). This route is excluded from the six provider-scoped admin routes above.
6. `check-trial-expiry` acquires advisory locks before `lockProvider`, using `provider.businessId` from the plain SELECT.
7. Stripe webhook acquires advisory locks before `lockProviderAndSubscription` at all 5 write sites.
8. `business/ai-config` and `business/capabilities` PUT handlers wrapped in `prisma.$transaction` with explicit null-businessId rejection and advisory lock acquisition before all writes.
9. All 12 participants use `Provider.businessId` read from `tx.provider.findUnique` as the lock key source.
10. TypeScript: 0 errors.
11. T1 through T6 test scenarios pass with database-state assertions. T4 uses `SET LOCAL lock_timeout` inside the transaction client.
12. Lock keys use `hashtextextended` with seed 42.

---

## What this does NOT protect

- Authorization changes that commit before the lifecycle mutation starts.
- Direct database writes outside application code (manual ops, Prisma Studio, raw SQL).
  `Provider.businessId` immutability is a source-level finding; there is no DB constraint.
- Advisory lock key collisions (probability ~N²/2⁶⁴ with hashtextextended; documented
  as a performance anomaly, not a correctness failure).
