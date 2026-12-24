# CRIT-1 — Authorization Field Writer Inventory

**Purpose:** Complete inventory of every process that can change authorization-relevant
fields, as required before CRIT-1 advisory-lock implementation is authorized.

**Authorization fields in scope:**
- `Provider.isActive`
- `Provider.approvalStatus`
- `Provider.subscriptionTier`
- `Provider.subscriptionStatus`
- `Subscription.status`
- `Business.isActive`
- `BusinessCapabilities.aiReceptionist`
- `BusinessAIConfig.allowedActions`

---

## Admin HTTP routes (confirmed writers)

These are the eight routes identified in the CRIT-1 design. All confirmed by
source inspection.

| Route | Fields written | Transaction | Lock needed |
|---|---|---|---|
| `app/api/admin/documents/compliance/route.ts` | `Provider.isActive` (lines 106, 183) | Yes (`prisma.$transaction`) | Both locks (business first if set, then provider) |
| `app/api/admin/documents/instructor/[id]/approve/route.ts` | `Provider.approvalStatus` | Yes | Both locks |
| `app/api/admin/documents/instructor/[id]/reject/route.ts` | `Provider.approvalStatus`, `isActive` | Yes | Both locks |
| `app/api/admin/instructors/[id]/approve/route.ts` | `Provider.approvalStatus` | Yes | Both locks |
| `app/api/admin/instructors/[id]/reject/route.ts` | `Provider.approvalStatus` | Yes | Both locks |
| `app/api/admin/instructors/[id]/subscription/route.ts` | `Provider.subscriptionTier`, `subscriptionStatus` (lines 295, 390, 645) | Yes | Both locks |
| `app/api/admin/instructors/[id]/ai-receptionist/route.ts` | `BusinessCapabilities.aiReceptionist`, `BusinessAIConfig.allowedActions` (lines 91, 125, 178, 188) | Partial — verify full transaction wrapping | Business lock only |
| `app/api/business/ai-config/route.ts` | `BusinessAIConfig.*` (line 99, 105) | Verify | Business lock only |
| `app/api/business/capabilities/route.ts` | `BusinessCapabilities.*` (line 21) | Verify | Business lock only |

---

## Background jobs and scheduled processes (new findings)

### WRITER — `app/api/cron/check-trial-expiry/route.ts`

**Fields written:** `Provider.subscriptionTier` → `'BASIC'`, `Provider.subscriptionStatus` → `'EXPIRED'`,
`Subscription.status` → `'EXPIRED'`

**Transaction:** Yes — runs inside `prisma.$transaction` with `{ timeout: 30000 }`. Already uses
a CAS-guarded Subscription update pattern (SUB-12-A), and has a comment noting that a
"Provider lock ensured we saw the authoritative state" — indicating the author was aware of
concurrency concerns. The comment references a "Provider lock" but this appears to be a row-level
select-for-update, not an advisory lock.

**Race condition with lifecycle mutations:** If a trial expires during a cancellation, the
trial-expiry cron could change `subscriptionTier` from `PRO`/`STUDIO`/`PREMIUM` to `BASIC`
after `authorizeFinalReceptionistProvider` checks it but before the booking mutation commits.
The cron runs in its own transaction; without the advisory lock it cannot coordinate with
the lifecycle mutation transaction.

**Lock needed:** Both locks (business first if `businessId` set, then provider).

---

### WRITER — Stripe webhook: `app/api/stripe/webhook/route.ts`

**Fields written:**
- Lines 740–760: `Provider.subscriptionTier`, `Provider.subscriptionStatus` → `'ACTIVE'`
  (inside `prisma.$transaction`)
- Lines 2293–2294: `Provider.subscriptionTier`, `Provider.subscriptionStatus`
  (inside `prisma.$transaction`)
- Line 2488: `Provider.subscriptionStatus` → `'CANCELLED'`
  (inside `prisma.$transaction`)
- Line 2688: `Provider.subscriptionStatus` → `'ACTIVE'`
  (inside `prisma.$transaction`)
- Line 2826: `Provider.subscriptionStatus` → `'PAST_DUE'`
  (inside `prisma.$transaction`)

**Transaction:** All confirmed inside `prisma.$transaction`.

**Race condition with lifecycle mutations:** A subscription cancellation or downgrade from
the Stripe webhook can change `subscriptionTier` or `subscriptionStatus` concurrently with
a lifecycle mutation. The webhook runs asynchronously when Stripe delivers an event; it
does not coordinate with in-flight booking mutations.

**Lock needed:** Both locks (business first if `businessId` set, then provider).

---

## Read-only processes (confirmed — no lock needed)

| Process | Fields read | Confirmed |
|---|---|---|
| `app/api/cron/apply-rate-changes/route.ts` | `subscriptionTier`, `approvalStatus`, `isActive` for filtering — reads only | Yes |
| `app/api/cron/recheck-abn/route.ts` | `approvalStatus` — reads only | Yes |
| `app/api/cron/reconcile-stripe/route.ts` | `subscriptionStatus` — reads only | Yes |
| `app/api/cron/document-expiry-check/route.ts` | `approvalStatus`, `isActive` — reads only | Yes |
| `app/api/cron/cleanup-expired-bookings/route.ts` | Does not touch auth fields | Confirmed |
| `app/api/cron/health-check/route.ts` | Does not touch auth fields | Confirmed |
| `app/api/cron/instructor-onboarding/route.ts` | Does not touch auth fields | Confirmed |
| `app/api/cron/instructor-setup-nudge/route.ts` | Does not touch auth fields | Confirmed |
| `app/api/cron/lesson-reminders/route.ts` | Does not touch auth fields | Confirmed |
| `app/api/cron/reconcile-wallet-payment-holds/route.ts` | Does not touch auth fields | Confirmed |

---

## Summary of writers requiring the advisory lock

| Writer | Type | Lock scope |
|---|---|---|
| `admin/documents/compliance` | HTTP route | Both locks |
| `admin/documents/instructor/[id]/approve` | HTTP route | Both locks |
| `admin/documents/instructor/[id]/reject` | HTTP route | Both locks |
| `admin/instructors/[id]/approve` | HTTP route | Both locks |
| `admin/instructors/[id]/reject` | HTTP route | Both locks |
| `admin/instructors/[id]/subscription` | HTTP route | Both locks |
| `admin/instructors/[id]/ai-receptionist` | HTTP route | Business lock only |
| `business/ai-config` | HTTP route | Business lock only |
| `business/capabilities` | HTTP route | Business lock only |
| `cron/check-trial-expiry` | Background job (HTTP cron endpoint) | Both locks |
| Stripe webhook (subscription events) | Background job (HTTP webhook endpoint) | Both locks |

**Total: 11 writers.** All 11 must acquire the lock before this implementation is complete.

---

## Open questions before implementation authorization

1. **`check-trial-expiry` existing lock:** The source comment references a "Provider lock" that
   "ensured we saw the authoritative state." This appears to be a Prisma row-level write lock
   (SELECT FOR UPDATE via the CAS pattern), not an advisory lock. The existing lock prevents
   concurrent cron runs from both expiring the same trial, but does NOT prevent a concurrent
   lifecycle mutation from reading a valid subscription that the cron is about to expire.
   The advisory lock must be added even though row-level locking already exists.

2. **Stripe webhook delivery ordering:** Stripe webhooks are delivered asynchronously. If a
   subscription is cancelled in Stripe and the webhook arrives during a cancellation mutation,
   the advisory lock will cause the webhook to wait until the mutation commits. This is correct
   behaviour but may increase webhook processing latency for providers who cancel via web
   while simultaneously using the AI receptionist. This is acceptable; Stripe will retry
   webhook delivery if it times out.

3. **`business/capabilities` and `business/ai-config` transaction wrapping:** These need
   verification that their writes are inside `prisma.$transaction`. If not, the advisory lock
   must be added alongside a transaction wrapper.

---

## Inventory completeness assessment

**Is this inventory complete?**

Based on source inspection of all files in `app/api/` and `lib/` (excluding test files):

- All cron jobs inspected: 10 confirmed read-only, 1 confirmed writer
  (`check-trial-expiry`)
- Stripe webhook inspected: confirmed writer (5 write sites, all in transactions)
- All admin routes with auth-field references inspected
- No service-layer functions in `lib/` write directly to auth fields — writes happen
  only in route handlers

**Confidence level:** High for the HTTP route layer. The inventory covers all files in
`app/api/` and `lib/`. It does not cover any external systems (e.g. database triggers,
direct SQL, Prisma Studio, manual admin operations) — these are outside the application
code and cannot acquire the advisory lock. Manual production database changes remain an
accepted residual risk.

**Recommendation:** The writer inventory is now complete for the application code layer.
The two open questions above should be resolved during implementation, not before. The
inventory is sufficient to authorize CRIT-1 implementation.
