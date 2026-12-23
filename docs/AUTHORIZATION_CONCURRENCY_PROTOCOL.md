# Authorization Concurrency Protocol - Lifecycle Mutations

**Status:** Design (revised) - not yet implemented
**Applies to:** Every booking mutation that uses `authorizeFinalReceptionistAction` or
`authorizeFinalReceptionistProvider` as its authorization gate.

---

## The Problem

`authorizeFinalReceptionistProvider` reads several records to decide whether a mutation
is permitted:

| Record | Fields checked | Owned by |
|---|---|---|
| `Provider` | `isActive`, `approvalStatus`, `subscriptionTier` | One provider |
| `Subscription` | `status` (via `requireActiveSubscription`) | One provider |
| `Business` | `isActive` | **Shared: one Business owns multiple Providers** |
| `BusinessCapabilities` | `aiReceptionist` | **Shared: one per Business, affects all its Providers** |
| `BusinessAIConfig` | `allowedActions` | **Shared: one per Business, affects all its Providers** |

**Schema finding (confirmed):** `Business` has `providers Provider[]` - a one-to-many
relation. One `Business` record owns multiple `Provider` records.
`BusinessCapabilities` and `BusinessAIConfig` are `@unique` per business - they affect
every provider under that business simultaneously.

A lock scoped only to `providerId` does not coordinate with a writer that changes
`Business.isActive` or `BusinessCapabilities.aiReceptionist`, because that writer
affects multiple providers and may not know which ones have in-flight lifecycle
mutations.

---

## The Required Mechanism: Two-Level Advisory Lock

Both a provider-level and a business-level lock are required, acquired in a consistent
order to prevent deadlock.

### Lock key scheme

```
business-auth-{businessId}   encodes as hashtext('business-auth-' || businessId)
provider-auth-{providerId}   encodes as hashtext('provider-auth-' || providerId)
```

Both are 64-bit integers. PostgreSQL advisory locks are keyed by bigint.

### Deadlock prevention - always acquire in this order

1. `business-auth-{businessId}` first (if businessId is known)
2. `provider-auth-{providerId}` second

Every participant must follow this order without exception.

### Lifecycle mutation protocol (cancel / reschedule)

1. Enter `prisma.$transaction(...)` with `isolationLevel: 'Serializable'`
2. Read `booking.providerId` from the transaction client
3. Resolve `provider.businessId` from the transaction client
4. `SELECT pg_advisory_xact_lock(hashtext('business-auth-' || businessId))` (if set)
5. `SELECT pg_advisory_xact_lock(hashtext('provider-auth-' || providerId))`
6. Re-read and validate all authorization records
7. Consume proof + mutate booking

### Business-scoped writer protocol

Routes that change `Business.isActive`, `BusinessCapabilities.aiReceptionist`, or
`BusinessAIConfig.allowedActions`:

1. Enter `prisma.$transaction(...)`
2. `SELECT pg_advisory_xact_lock(hashtext('business-auth-' || businessId))`
3. Write the authorization change
4. Commit

### Provider-scoped writer protocol

Routes that change `Provider.isActive`, `Provider.approvalStatus`,
`Provider.subscriptionTier`, or `Subscription.status`:

1. Enter `prisma.$transaction(...)`
2. Resolve `provider.businessId` if set
3. `SELECT pg_advisory_xact_lock(hashtext('business-auth-' || businessId))` (if set)
4. `SELECT pg_advisory_xact_lock(hashtext('provider-auth-' || providerId))`
5. Write the authorization change
6. Commit

### Lock contention behaviour

- An in-flight lifecycle mutation blocks an admin suspension at either level until the
  mutation commits or rolls back.
- An in-flight admin suspension blocks a lifecycle mutation attempting to acquire the
  same lock level.
- Because both sides hold the lock through their commit, the authorization decision
  seen inside the lifecycle transaction is consistent with the state at commit time.

### hashtext collision risk

`hashtext(text)` can collide for different inputs. The collision probability for any
two distinct lock keys under typical usage (dozens of providers, one business) is
negligible but non-zero. The key scheme is documented here so collisions are
detectable. If collision-free guarantees are required, use a dedicated lock-key table
or a seeded hash function with a larger output space.

---

## Scope of participation

### Business-scoped writers (business lock only)

| Route | Write |
|---|---|
| `app/api/admin/instructors/[id]/ai-receptionist/route.ts` (POST/PATCH) | `BusinessAIConfig.allowedActions`, `BusinessCapabilities.aiReceptionist` |
| `app/api/business/ai-config/route.ts` (PUT) | `BusinessAIConfig.*` |
| `app/api/business/capabilities/route.ts` (PUT) | `BusinessCapabilities.*` |
| `app/api/admin/documents/compliance/route.ts` (when suspending Business) | `Business.isActive` |

### Provider-scoped writers (both locks)

| Route | Write |
|---|---|
| `app/api/admin/documents/compliance/route.ts` | `Provider.isActive = false` |
| `app/api/admin/documents/instructor/[id]/approve/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/documents/instructor/[id]/reject/route.ts` | `Provider.approvalStatus`, `isActive` |
| `app/api/admin/instructors/[id]/approve/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/instructors/[id]/reject/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/instructors/[id]/subscription/route.ts` | `Provider.subscriptionTier`, `subscriptionStatus` |
| Stripe webhook - subscription events | `Subscription.status` |

### Routes that do NOT require the lock

| Route | Reason |
|---|---|
| `app/api/admin/instructors/[id]/ai-receptionist/route.ts` (GET) | Read-only |
| Any read-only GET route | Never writes authorization state |

---

## Implementation notes

### Advisory lock helper (to be created: `lib/db/advisory-lock.ts`)

```typescript
import { Prisma } from '@prisma/client'

// Acquire exclusive transaction-scoped advisory locks for authorization state.
// Must be called inside a prisma.$transaction callback.
// Released automatically on transaction commit or rollback.
// Always acquire business lock before provider lock to prevent deadlock.
export async function acquireAuthLock(
  tx: Prisma.TransactionClient,
  keys: { businessId?: string | null; providerId?: string },
): Promise<void> {
  // Business lock first (consistent ordering prevents deadlock)
  if (keys.businessId) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${'business-auth-' + keys.businessId}))`
  }
  if (keys.providerId) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${'provider-auth-' + keys.providerId}))`
  }
}
```

Note: use `$queryRaw` (returns rows) rather than `$executeRaw` (returns affected-row
count) for advisory lock calls. `pg_advisory_xact_lock` returns void; `$executeRaw`
may misinterpret the result.

---

## Unresolved: background jobs and webhook processors

The Stripe subscription webhook and any background job that changes entitlement state
must also participate in the locking protocol. Requirements:

1. Identify every background process that touches authorization-relevant fields.
2. Verify each runs inside a Prisma transaction (not direct SQL or a separate DB
   connection that bypasses the protocol).
3. Add the advisory lock acquisition to each.

This inventory must be completed and reviewed before implementation begins.

---

## What this does NOT protect

- Suspension that commits before the lifecycle mutation starts. The re-read inside the
  transaction will correctly see the suspended state and reject the mutation.
- Background jobs that do not use Prisma transactions and are not enrolled in the
  locking protocol.

---

## Priority and ordering

Must be implemented before:
- Phone mutations are enabled
- Lifecycle proof branch merged to production main

May be implemented after:
- Database-backed proof consumption testing (DB-1 through DB-5)
- Complete background-job writer inventory

## Revision history

- Initial design: provider-only lock (insufficient - did not account for
  Business/BusinessCapabilities/BusinessAIConfig being shared across providers)
- Revised: two-level lock (business + provider) after schema analysis confirmed
  Business has one-to-many relation to Provider
