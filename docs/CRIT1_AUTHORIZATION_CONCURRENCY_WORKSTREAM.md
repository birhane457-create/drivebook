# CRIT-1 — Authorization Concurrency Workstream

**Status:** Design complete. Implementation not started.
**Blocks:** Phone cancellation and rescheduling mutations.
**Design document:** `docs/AUTHORIZATION_CONCURRENCY_PROTOCOL.md`

---

## What must be built

The lifecycle mutation routes (`/api/public/bookings/{id}/cancel` and
`/api/public/bookings/{id}/reschedule`) re-read authorization records inside
their transaction. Without coordinated locking, an admin suspension that commits
between the authorization read and the booking mutation commit can produce a
booking change authorized by a now-stale permission state.

The solution is a two-level PostgreSQL advisory lock:
- `business-auth-{businessId}` acquired first
- `provider-auth-{providerId}` acquired second (consistent ordering prevents deadlock)

**Every writer of authorization-relevant fields must acquire the same locks.**

---

## Scope of implementation

### 1. Advisory lock helper (`lib/db/advisory-lock.ts`)

```typescript
export async function acquireAuthLock(
  tx: Prisma.TransactionClient,
  keys: { businessId?: string | null; providerId?: string },
): Promise<void>
```

Uses `tx.$queryRaw` (not `$executeRaw`) for each `pg_advisory_xact_lock` call.
Business lock acquired before provider lock.

### 2. Lifecycle mutation routes

Both `cancel/route.ts` and `reschedule/route.ts` (via `beforeMutation` hook):
- Load `booking.providerId` from the transaction
- Resolve `provider.businessId` from the transaction
- Call `acquireAuthLock(tx, { businessId, providerId })` before `authorizeFinalReceptionistProvider`
- Existing authorization re-read and proof consumption remain unchanged

### 3. Authorization-writing admin routes (must all participate)

**Business-scoped writers (business lock only):**

| Route | Fields written |
|---|---|
| `app/api/admin/instructors/[id]/ai-receptionist/route.ts` (POST/PATCH) | `BusinessAIConfig.allowedActions`, `BusinessCapabilities.aiReceptionist` |
| `app/api/business/ai-config/route.ts` (PUT) | `BusinessAIConfig.*` |
| `app/api/business/capabilities/route.ts` (PUT) | `BusinessCapabilities.*` |

**Provider-scoped writers (both locks, business first):**

| Route | Fields written |
|---|---|
| `app/api/admin/documents/compliance/route.ts` | `Provider.isActive` |
| `app/api/admin/documents/instructor/[id]/approve/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/documents/instructor/[id]/reject/route.ts` | `Provider.approvalStatus`, `isActive` |
| `app/api/admin/instructors/[id]/approve/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/instructors/[id]/reject/route.ts` | `Provider.approvalStatus` |
| `app/api/admin/instructors/[id]/subscription/route.ts` | `Provider.subscriptionTier`, `subscriptionStatus` |
| Stripe webhook — subscription events | `Subscription.status` |

### 4. Background job inventory (unresolved prerequisite)

Before implementation is authorized, every background process that writes
authorization-relevant fields must be identified and verified to run inside a
Prisma transaction that can acquire the advisory lock.

**Known candidates to inventory:**
- Subscription expiry/renewal background jobs
- Trial-end processing
- Stripe webhook retry handling
- Any cron job touching `Provider.subscriptionStatus`, `isActive`, or `Business.isActive`

This inventory must be completed and reviewed before the lock is added to any writer.

---

## Acceptance criteria

A pull request implementing CRIT-1 is not ready to merge until:

1. `lib/db/advisory-lock.ts` exists and uses `$queryRaw`.
2. Both lifecycle mutation routes acquire the lock before `authorizeFinalReceptionistProvider`.
3. Every business-scoped writer acquires the business lock before writing.
4. Every provider-scoped writer acquires both locks (business first) before writing.
5. Background job inventory is complete and all identified writers participate.
6. Concurrent test: a lifecycle mutation that acquires the lock prevents an authorization
   change from committing until the mutation completes (and vice versa).
7. Deadlock test: two mutations acquiring locks in the declared order do not deadlock.
8. TypeScript: 0 errors.

---

## What this does NOT protect

- Authorization changes that commit before the lifecycle mutation starts.
  The in-transaction re-read will correctly see the updated state.
- Processes that write to these fields outside a Prisma transaction.

---

## Implementation sequencing

Implement CRIT-1 on a separate branch off `feat/ai-receptionist-integration`.
Do not combine with CRIT-2 or any other feature work.
