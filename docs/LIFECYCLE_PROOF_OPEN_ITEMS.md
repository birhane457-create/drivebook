# Booking Lifecycle Proof — Open Items and Verification Gates

**Branch:** `codex/ai-booking-lifecycle-proofs` base `60a16619a`
**Review date:** 2026-12-23

This document records the open items from Kiro's architectural review and the
reviewer's assessment. It is the authoritative gate list before any lifecycle proof
work is merged to production main.

---

## Resolved at source level

| Item | Finding |
|---|---|
| OTP authenticity | Genuine Redis issuance chain (GETDEL + server-secret-derived key). Format alone cannot fabricate a valid token. |
| Transaction boundary — cancel | Proof consumption and booking CAS in same `prisma.$transaction`. ✓ |
| Transaction boundary — reschedule | `beforeMutation` hook inside `booking-service.ts` Serializable transaction. ✓ |
| No public bypass of proof consumption | Both routes: bind outside tx, consume inside tx, unconditionally. ✓ |
| Legacy `User.resetToken` bypass removed | `validPurposeToken` regex rejects all non-purpose-token formats. ✓ |
| Concurrent proof use | `updateMany` with `consumedAt: null` guard is atomic at row level. ✓ (mocked) |
| Rollback on mutation failure | Modelled correctly in tests. ✓ (mocked) |
| Phone mutations disabled | Policy blocks all booking mutations via phone channel. ✓ |

---

## Open items — must be completed before production use

### CRIT-1 — Authorization concurrency protocol not implemented

**Severity:** High
**Document:** `docs/AUTHORIZATION_CONCURRENCY_PROTOCOL.md`

The in-transaction authorization re-read does not prevent an admin suspension that
races with an in-flight mutation. An advisory lock on `provider-auth-{providerId}` is
required in both the lifecycle mutation and every authorization-writing admin route.

**Gate:** Advisory lock helper created and integrated into lifecycle mutations AND all
six authorization-writing admin routes listed in the protocol document.

**Owner:** Kiro (design complete); Codex (implementation, after Kiro review)

---

### CRIT-2 — Stripe refund is not durably guaranteed

**Severity:** High (financial reliability)
**Document:** `docs/REFUND_INTENT_OUTBOX.md`

Application crash between cancellation commit and Stripe refund creation leaves a
cancelled booking with no refund and no durable recovery path.

**Gate:** `RefundIntent` model and migration created; cancellation transaction creates
the row; refund worker processes it; existing wallet credit path moved to same outbox
pattern.

**Owner:** Kiro (design complete); separate implementation task

---

### HIGH-1 — Never-issued-token negative test missing

**Severity:** High (test coverage)

A syntactically valid token (`cancel.[64 hex]`) with the correct format but no Redis
record must bind to nothing and produce no booking mutation. This test does not exist
in the current suite.

**Gate:** Test added to `lib/services/__tests__/booking-lifecycle-proof-routes.test.ts`
or `lib/booking/__tests__/verification-lifecycle-proof.test.ts`.

**Owner:** Codex

---

### MED-1 — `deleteMany` on every proof bind

**Severity:** Medium (performance)

`bindBookingLifecycleProof` runs `bookingLifecycleProof.deleteMany({ where: { expiresAt: { lte: now } } })`
on every request. This is a table-scan delete on a hot path.

**Gate:** Moved to a background sweep job or cron. The expiry index on `expiresAt`
is present in the migration; the query plan should be verified before high-volume
production use.

**Owner:** Codex (after CRIT items)

---

### LOW-1 — `stripeRefundId` persistence outside transaction boundary

**Severity:** Low (documented; superseded by CRIT-2)

After CRIT-2 is implemented via the `RefundIntent` outbox, the cancellation route will
no longer write `stripeRefundId` directly. The worker will write it after Stripe
confirms. This item is subsumed by CRIT-2.

---

### LOW-2 — OTP-to-booking binding — product confirmation

**Severity:** Low (product decision — resolved above)

The current design issues an OTP for `(userId, purpose)` and binds to a booking on
first use. This is intentional for the voice receptionist flow (customer verified,
then selects booking). No change required.

**Decision recorded:** 2026-12-23. Binding at first use is correct for this product.
If a future flow requires booking-scoped OTP issuance, the token format and Redis key
scheme must change at that time.

---

## Verification gates — database-backed testing

These cannot be declared complete from mocked test results alone:

| Gate | What to verify |
|---|---|
| DB-1 | `BookingLifecycleProof` table created by migration on clean and Stage-6-complete databases |
| DB-2 | Proof `updateMany` leaves `consumedAt = null` on PostgreSQL rollback |
| DB-3 | Two concurrent consume attempts on the same proof: exactly one succeeds |
| DB-4 | `expiresAt` index is used by query planner for the `deleteMany` |
| DB-5 | `bindBookingLifecycleProof` returns the existing proof (not null) on a lost-response retry with identical claims |

---

## Merge gate summary

| Condition | Status |
|---|---|
| OTP authenticity source-verified | ✓ |
| Transaction boundary correct | ✓ |
| Authorization concurrency protocol (CRIT-1) | ✗ Not implemented |
| Refund outbox (CRIT-2) | ✗ Not implemented |
| Never-issued-token test (HIGH-1) | ✗ Not added |
| Database-backed proof tests (DB-1 through DB-5) | ✗ Not run |
| Phone mutations disabled | ✓ |

**Production merge is not authorised until all CRIT and HIGH items are resolved.**
Database-backed testing (DB-1 through DB-5) is authorised to proceed in parallel with
CRIT-1 and CRIT-2 implementation.
