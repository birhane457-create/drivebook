# Authorization Concurrency Protocol — Lifecycle Mutations

**Status:** Design — not yet implemented
**Applies to:** Every booking mutation that uses `authorizeFinalReceptionistAction` or
`authorizeFinalReceptionistProvider` as its authorization gate.

---

## The Problem

`authorizeFinalReceptionistProvider` reads several records to decide whether a mutation
is permitted:

| Record | Fields checked |
|---|---|
| `Provider` | `isActive`, `approvalStatus`, `subscriptionTier` |
| `Subscription` | `status` (via `requireActiveSubscription`) |
| `Business` | `isActive` |
| `BusinessCapabilities` | `aiReceptionist` |
| `BusinessAIConfig` | `allowedActions` |

Each of these can be changed by an admin route **after** the authorization read and
**before** the booking mutation commits. The transaction's `Serializable` isolation
protects the booking row's internal consistency but does not prevent this race, because
the authorization records are in separate rows that the lifecycle transaction does not
write.

A PostgreSQL `SERIALIZABLE` transaction detects conflicts based on what it reads and
writes. If the lifecycle transaction reads `Provider.isActive = true` but never writes
to `Provider`, PostgreSQL has no basis to abort the booking transaction when an admin
concurrently sets `Provider.isActive = false`.

## The Required Mechanism: Advisory Lock

PostgreSQL advisory locks provide a named, session-scoped mutex. Any transaction that
holds an advisory lock for a given key blocks any other transaction that requests the
same key with conflicting mode.

### Lock key scheme

```
provider-auth-{providerId}
```

Encoded as a 64-bit integer: `hashtext('provider-auth-' || providerId)`.

### Protocol

**Lifecycle mutation (cancel / reschedule):**
1. Enter `prisma.$transaction(...)` with `isolationLevel: 'Serializable'`
2. `SELECT pg_advisory_xact_lock(hashtext('provider-auth-' || providerId))`
   — exclusive, transaction-scoped (auto-released on commit or rollback)
3. Re-read and validate all authorization records (current behaviour)
4. Consume proof + mutate booking

**Authorization writer (admin routes):**
Every route that changes `Provider.isActive`, `Provider.approvalStatus`,
`Provider.subscriptionTier`, `Business.isActive`, `BusinessCapabilities.aiReceptionist`,
or `BusinessAIConfig.allowedActions` must acquire the same lock before writing:

1. Enter `prisma.$transaction(...)`
2. `SELECT pg_advisory_xact_lock(hashtext('provider-auth-' || providerId))`
3. Write the authorization change
4. Commit

### Lock contention behaviour

- An in-flight lifecycle mutation **blocks** an admin suspension until the mutation
  commits or rolls back.
- An in-flight admin suspension **blocks** a lifecycle mutation attempting to acquire
  the lock.
- Because both sides hold the lock through their commit, the authorization decision
  seen inside the lifecycle transaction is consistent with the state at commit time.

### Why not row-level locking (`SELECT ... FOR UPDATE`)?

`FOR UPDATE` on `Provider` would work for the `Provider.isActive` check, but
authorization spans multiple rows across multiple tables (`Business`,
`BusinessCapabilities`, `BusinessAIConfig`, `Subscription`). Advisory locks provide a
single named coordination point without requiring writes to every authorization table.

---

## Scope of participation

The following routes **must** acquire the advisory lock before writing:

| Route | Write |
|---|---|
| `app/api/admin/documents/compliance/route.ts` | `Provider.isActive = false` |
| `app/api/admin/documents/instructor/[id]/approve/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/documents/instructor/[id]/reject/route.ts` | `Provider.approvalStatus`, `isActive` |
| `app/api/admin/instructors/[id]/approve/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/instructors/[id]/reject/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/instructors/[id]/subscription/route.ts` | `Provider.subscriptionTier`, `subscriptionStatus` |
| `app/api/admin/instructors/[id]/ai-receptionist/route.ts` | `BusinessAIConfig.allowedActions`, `BusinessCapabilities.aiReceptionist` |
| Stripe webhook — subscription events | `Provider.subscriptionStatus` via `Subscription` model |

---

## Implementation notes

### Advisory lock helper (to be created: `lib/db/advisory-lock.ts`)

```typescript
// Acquire an exclusive transaction-scoped advisory lock for a provider.
// Must be called inside a prisma.$transaction callback.
// Released automatically on transaction commit or rollback.
export async function acquireProviderAuthLock(
  providerId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtext(${'provider-auth-' + providerId}))
  `
}
```

### Where to call it

**In `final-receptionist-authorization.ts`:** `authorizeFinalReceptionistProvider`
currently accepts `db` (which may be a transaction client). The lock call must be
added when `db` is a transaction client and `providerId` is known.

**In each admin writer:** call `acquireProviderAuthLock(providerId, tx)` as the first
statement inside the transaction, before any writes.

---

## What this does NOT protect

- An admin suspension that commits **before** the lifecycle mutation starts. In this
  case the authorization re-read inside the lifecycle transaction will correctly see
  the suspended state and reject the mutation.
- Cross-provider operations (not currently implemented).
- Subscription webhook delivery failures. These are covered by the existing webhook
  retry and idempotency mechanisms.

---

## Priority and ordering

This must be implemented before:
- Phone mutations are enabled
- The lifecycle proof branch is merged to production main

It may be implemented after:
- Database-backed integration testing of proof consumption (which does not involve
  authorization-changing admin routes)
