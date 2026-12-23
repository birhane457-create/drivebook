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

Authorised to proceed (migration defect corrected):

| Gate | What to verify | Status |
|---|---|---|
| DB-1 | Table created by migration on clean database | PASS (Path A) |
| DB-1b | Repeat application passes without error | PASS (Path B) |
| DB-1c | Missing index raises EXCEPTION | PASS (Path C) |
| DB-2 | Proof `updateMany` leaves `consumedAt = null` on PostgreSQL rollback | Not run |
| DB-3 | Two concurrent consume attempts: exactly one succeeds | Not run |
| DB-4 | `expiresAt` index used by query planner for `deleteMany` | Not run |
| DB-5 | Lost-response retry with identical claims returns existing proof | Not run |

---

## Merge gate summary

| Condition | Status |
|---|---|
| OTP authenticity source-verified | Done |
| Transaction boundary correct | Done |
| Migration SQL defect corrected and verified | Done - `4478771f2` |
| Authorization concurrency protocol - design | Done (revised for two-level lock) |
| Authorization concurrency protocol - implementation (CRIT-1) | Not started |
| Refund outbox - design | Done |
| Refund outbox - implementation (CRIT-2) | Not started |
| Never-issued-token test (HIGH-1) | Needs confirmation |
| DB-2 through DB-5 (rollback, concurrency, index, idempotency) | Not run |
| Phone mutations disabled | Done |

**Production merge is not authorised until all CRIT and HIGH items are resolved.**
DB-2 through DB-5 are authorised to proceed now that the migration defect is fixed.
