# Booking Lifecycle Proof - Open Items and Verification Gates

**Integration branch:** `feat/ai-receptionist-integration` at `4478771f2`
**Last updated:** 2026-12-23

This document is the authoritative gate list before any lifecycle proof work is merged
to production main.

---

## Resolved at source level

| Item | Finding |
|---|---|
| OTP authenticity | Genuine Redis issuance chain (GETDEL + server-secret-derived key). Format alone cannot fabricate a valid token. |
| Transaction boundary - cancel | Proof consumption and booking CAS in same `prisma.$transaction`. |
| Transaction boundary - reschedule | `beforeMutation` hook inside `booking-service.ts` Serializable transaction. |
| No public bypass of proof consumption | Both routes: bind outside tx, consume inside tx, unconditionally. |
| Legacy `User.resetToken` bypass removed | `validPurposeToken` regex rejects all non-purpose-token formats. |
| Concurrent proof use | `updateMany` with `consumedAt: null` guard is atomic at row level. (mocked) |
| Rollback on mutation failure | Modelled correctly in tests. (mocked) |
| Phone mutations disabled | Policy blocks all booking mutations via phone channel. |
| Migration SQL defect (FOUND variable shadowing) | FIXED at `4478771f2`. Column alias renamed from `found` to `col_exists`. Verified on PostgreSQL 14.25: Path A (clean apply), Path B (repeat apply passes), Path C (missing index raises EXCEPTION). |
| Migration correction test | `scripts/migration-lifecycle-proof-test.ps1` - all 3 paths verified. |

---

## Open items - must be completed before production use

### CRIT-1 - Authorization concurrency protocol

**Status:** Design revised, not yet implemented
**Document:** `docs/AUTHORIZATION_CONCURRENCY_PROTOCOL.md`

The in-transaction authorization re-read does not prevent an admin suspension that
races with an in-flight mutation. Two-level advisory locks are required:
`business-auth-{businessId}` (acquired first) and `provider-auth-{providerId}`.

Business-scoped records (`Business.isActive`, `BusinessCapabilities.aiReceptionist`,
`BusinessAIConfig.allowedActions`) affect all providers under a business and require
the business lock. Provider-scoped records require both locks.

The lock design is complete. Background-job writer inventory is unresolved.

**Gate:** Advisory lock helper created; integrated into lifecycle mutations AND all
writer routes listed in the protocol document; background-job inventory complete.

**Owner:** Kiro design complete; Codex implementation after design review approval

---

### CRIT-2 - Stripe refund not durably guaranteed

**Status:** Design complete, not yet implemented
**Document:** `docs/REFUND_INTENT_OUTBOX.md`

Application crash between cancellation commit and Stripe refund creation leaves a
cancelled booking with no refund and no durable recovery path.

**Gate:** `RefundIntent` model and migration created; cancellation transaction creates
the row; refund worker processes it.

**Owner:** Kiro design complete; separate implementation task

---

### HIGH-1 - Never-issued-token negative test

**Status:** Partially addressed (Codex added the test); needs confirmation it passes

A syntactically valid token with no Redis record must bind to nothing and produce no
booking mutation. Codex reported adding this test. Confirm it is in the committed
test files and passes.

**Gate:** Test present and passing in `lib/booking/__tests__/verification-lifecycle-proof.test.ts`
or `lib/services/__tests__/booking-lifecycle-proof-routes.test.ts`.

**Owner:** Codex (confirm and report)

---

### MED-1 - `deleteMany` on every proof bind

**Status:** Identified, not yet addressed
**Severity:** Medium (performance, not security)

`bindBookingLifecycleProof` runs `deleteMany({ where: { expiresAt: { lte: now } } })`
on every request. Move to a background sweep job before high-volume production use.

**Owner:** Codex (after CRIT items)

---

## Verification gates - database-backed testing

| Gate | What to verify | Status |
|---|---|---|
| DB-1 | Migration-created columns, constraints and indexes on a schema-complete disposable PostgreSQL 14 database | Verified via scripts/migration-lifecycle-proof-test.ps1 Path A catalog assertions: all 8 columns present case-sensitively; tokenHash UNIQUE index, bookingId/customerUserId/action composite index and expiresAt index present; both FKs present; action CHECK constraint present |
| DB-1b | Repeat application passes without error | PASS (Path B) |
| DB-1c | Missing index raises EXCEPTION | PASS (Path C) |
| DB-2 | Proof `updateMany` leaves `consumedAt = null` on PostgreSQL rollback | Passed in Codex's previous disposable-DB run; formal rerun pending runner restoration |
| DB-3 | Two concurrent consume attempts: exactly one succeeds | Passed in Codex's previous disposable-DB run; formal rerun pending runner restoration |
| DB-4 | `expiresAt` index used by query planner for `deleteMany` | Passed in Codex's previous disposable-DB run; formal rerun pending runner restoration |
| DB-5 | Lost-response retry with identical claims returns existing proof | Test adapter defect fixed and committed at d5e54933d (raw-SQL delegate replaced with the generated bookingLifecycleProof Prisma delegate; full fixture FK chain User->Provider->Booking->User added). Formal run pending runner restoration. Real-client diagnostic already supported application idempotency |

### Runner blocker (environmental, affects DB-2..DB-5 formal reruns)

The formal rerun of DB-2 through DB-5 against a fresh disposable database is blocked by a
Vitest collection regression in the current Node runtime:

- Node reports v26.13.0 on this machine. Vitest 1.6.1 (all three node_modules trees are
  internally consistent: vitest/vite/@vitest/*/vite-node all match) fails every suite,
  including a trivial sanity suite with a minimal no-setup config, with
  `No test suite found in file ...` and zero collected tests under both the `forks`
  pool and the `threads` pool.
- A temporary Vitest 2.1.0 installation reproduced the identical collection failure,
  and was reverted by the subsequently completed `npm install`, which also restored a
  fully installed dependency tree in this worktree and reverted package-lock.json churn.
- The disposable PostgreSQL 14 container bootstrap, the 62-migration main chain deploy,
  the BookingLifecycleProof migration application and its catalog verification all
  succeeded in the same session; only the Vitest test-process collection step fails.

Remediation options (separate authorization, do not bundle with AI work):
1. Restore a Vitest-compatible Node LTS (20/22) for test runs.
2. Upgrade Vitest repository-wide (major version change with suite-wide impact).

Either option unblocks DB-2..DB-5 formal reruns using the committed corrected test.


---

## Merge gate summary

| Condition | Status |
|---|---|
| OTP authenticity source-verified | Done |
| Transaction boundary correct | Done |
| Migration SQL defect corrected and verified | Done - `4478771f2`; DB-1 catalog verified on schema-complete disposable PostgreSQL 14 |
| Postgres test adapter defect (DB-5) corrected | Done - `d5e54933d`; formal run pending runner restoration |
| Authorization concurrency protocol - design | Done (revised for two-level lock) |
| Authorization concurrency protocol - implementation (CRIT-1) | Not started |
| Refund outbox - design | Done |
| Refund outbox - implementation (CRIT-2) | Not started |
| Never-issued-token test (HIGH-1) | Test added; confirm pass in a runnable environment |
| DB-1 catalog verification | Done (migration-correction script, schema-complete DB) |
| DB-2 through DB-5 formal rerun | Blocked by Node 26 x Vitest collection regression (documented above); adapter fix committed |
| Phone mutations disabled | Done |

**Production merge is not authorised until all CRIT and HIGH items are resolved.**
DB-2 through DB-5 are authorised to proceed now that the migration defect is fixed.
