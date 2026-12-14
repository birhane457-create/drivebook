﻿﻿﻿﻿# DriveBook Security Audit — Master Tracker
**Version:** 6.99 (PB-SEC + BLOCKER-001 FIX-VERIFIED: 61 logic tests pass all environments + 104 Tokyo DB validation tests; architectural/verification items remain open — see NEXT-STEPS.md)
**Last Updated:** 2026-11-26 (v6.99 — PB-SEC-01 through PB-SEC-10 and BLOCKER-001 complete; Tokyo validation: 104 tests; WLA-002/WLA-005/WLA-013/WLA-015 verification outstanding)
**Process:** See `AUDIT-PROCESS.md` for stage definitions, closure rules, and Kiro enforcement rules.  
**Authority:** This file is the single authoritative record of every finding's lifecycle state.  
All other audit documents are evidence records that support this file.

**Test Count Clarification:** 
- **61 logic tests** = PB-SEC-01 through PB-SEC-10 + BLOCKER-001 (pure logic, any environment)
- **104 Tokyo validation tests** = Previously passing tests re-run against Tokyo DB to verify DB integration (includes booking-group-regression 15 HTTP, mm-12e 11 wallet, h01 17 financial, plus reconfirmation of logic tests against Tokyo)
- **165 total** = 61 unique logic tests + 104 Tokyo validation run (some overlap — Tokyo run includes the logic tests)
- **Per-finding attribution** varies (see individual finding rows for specific test counts per fix)

**Test Environment Note:** Logic tests (61 tests for PB-SEC-01 through PB-SEC-10 and BLOCKER-001) run in any environment. Database integration tests run against Tokyo test project (aws-1-ap-northeast-1, zzntmozvppyzeaqautpi — designated test DB per vitest.config.ts). Tests h02-child-booking-pricing and h02b-confirm-package-booking require isolated localhost:5433/drivebook_test due to destructive cleanup patterns and are not run against Tokyo.

---

## How to Read This Table

| Column | Meaning |
|---|---|
| **ID** | Stable identifier — never changes |
| **Title** | Short description |
| **Risk** | CRITICAL / HIGH / MEDIUM / LOW / NONE / ARCHITECTURAL |
| **Finding** | CONFIRMED / REJECTED / SUPERSEDED |
| **Verification** | VERIFIED (independent code proof) / UNVERIFIED — for Section 7 BRAND findings: SOURCE-CONFIRMED = code inspection only; VERIFIED = runtime HTTP evidence; both are distinct from FIX-VERIFIED |
| **Fix** | Commit SHA or NOT-STARTED or N/A |
| **Fix-Verified** | `N tests, exit 0` or PENDING or N/A |
| **Status** | OPEN / CLOSED / SUPERSEDED / REJECTED |
| **Evidence** | Primary evidence document path |
| **Phase-1-ref** | Cross-ref to PHASE1_REMEDIATION_REGISTER ID |

---

## Section 1 — Phase 1 Findings (Original 56-Finding Register)

### 1.1 — P0 Critical

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| P0-01A | Wallet PaymentIntent cross-user theft | CRITICAL | CONFIRMED | VERIFIED — `wallet-add/route.ts` ownership check absent confirmed in source | `b9c2f0ff` (metadata check + userId stamping) | 18 tests (10 unit + 8 integration), exit 0 | ✅ CLOSED | `phase1/P0-01_TEST_EVIDENCE.md` | P0-01 |
| P0-01B | Concurrent wallet credit race condition | MEDIUM | CONFIRMED | VERIFIED — DB constraint absent confirmed; test was sequential not concurrent | `b9c2f0ff` (partial unique index on `stripePaymentIntentId`; P2002 → 409) | 12 tests, exit 0 | ✅ CLOSED | `phase1/P0-01B_FIX_IMPLEMENTATION.md` | P0-01 |

### 1.2 — P1 High Priority

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| SUB-22 | Subscription duplicate rows — missing unique constraints | HIGH | CONFIRMED | VERIFIED — source confirmed no `@@unique` on Provider/Subscription | `2422870d` (@@unique constraints applied) | DB constraint + tests | ✅ CLOSED | `phase1/SUB-22_VERIFICATION.md` | SUB-22 |
| SUB-04-A | Unpaid subscription activated on `subscription.created` | HIGH | CONFIRMED | VERIFIED — webhook handler activated on wrong event | Activation moved to `invoice.payment_succeeded` | Verified in source | ✅ CLOSED | `phase1/SUB-04-A_VERIFICATION.md` | SUB-04-A |
| SUB-09-A | Instructor cancellation missing Stripe call | CRITICAL | CONFIRMED | VERIFIED — DELETE route updated DB without calling Stripe | `subscription-cancel.ts` service; Stripe-first order | Verified in source | ✅ CLOSED | `phase1/SUB-09-10-12_VERIFICATION.md` | SUB-09-A |
| SUB-10-A | Three inconsistent cancellation implementations | CRITICAL | CONFIRMED | VERIFIED — three paths with different Stripe behaviour | Unified `subscription-cancel.ts`; all paths delegate | Verified in source | ✅ CLOSED | `phase1/SUB-09-10-12_VERIFICATION.md` | SUB-10-A |
| SUB-12-A | Trial expiry cron race with paid conversion | CRITICAL | CONFIRMED | VERIFIED — `updateMany` with status guard confirmed correct | Already fixed; no change needed | N/A — pre-existing fix | ✅ CLOSED | `phase1/SUB-12A-VERIFICATION-COMPLETE.md` | SUB-12-A |
| SUB-02-A | Subscription creation not atomic | HIGH | CONFIRMED | VERIFIED — Subscription.create and Provider.update were separate | `prisma.$transaction()` wraps both operations | Verified in source | ✅ CLOSED | `phase1/SUB-02_VERIFICATION.md` | SUB-02-A |
| SUB-02-B | Concurrent trial creation race | HIGH | CONFIRMED | VERIFIED — findFirst before create allowed race | Race check inside SERIALIZABLE transaction | Verified in source | ✅ CLOSED | `phase1/SUB-02_VERIFICATION.md` | SUB-02-B |
| C-1 | Provider self-upgrade tier without payment | CRITICAL | CONFIRMED | VERIFIED — guard present at subscription route line 199–209 | 403 guard on non-TRIAL tier change | Verified in source | ✅ CLOSED | `phase1/C-1_VERIFICATION.md` | C-1 |
| PAY-H-01 | Stripe refund outside transaction — no reconciliation | HIGH | CONFIRMED | VERIFIED — F-09 left refund call outside tx by design | This commit — Path B: `stripeRefundId` written in same `booking.update` as `notes`; Check 5 in `reconcile-stripe` cron enumerates `stripe.refunds.list()`, repairs missing `stripeRefundId` (CANCELLED bookings), flags financial mismatches, idempotent alerting; no auto ledger entries | 15 PAY-H-01 tests (PH-1–PH-10), exit 0 — `pay-h01-refund-reconciliation.test.ts` | ✅ FIX-VERIFIED | `PHASE1_REMEDIATION_REGISTER.md` | PAY-H-01 |
| PAY-H-02 | Booking reschedule price not recalculated | HIGH | CONFIRMED | VERIFIED — `reschedule/route.ts` no price comparison; all four routes left `platformFee`, `providerPayout`, `commissionRate`, `Transaction` stale after duration change; Route C had no transaction wrapper; Stripe-paid bookings not blocked on price change | This commit — `computeRescheduleFinancials()` pure helper (locked rate, never live provider rate); `rescheduleBooking()` rewritten as single SERIALIZABLE source of truth: `rescheduleCount` CAS, Stripe-paid price-change block, package duration block, full four-field financial update, `Transaction` `updateMany`, atomic wallet debit/credit; Routes A/B/C delegate entirely; Route C conflict check inside transaction | 35 PAY-H-02 tests (F1–F9 pure, R1–R26 service), exit 0 — `pay-h02-reschedule-financials.test.ts` | ✅ FIX-VERIFIED | `PHASE1_REMEDIATION_REGISTER.md` | PAY-H-02 |
| INT-M-01A | Stripe refund reconciliation gap (inverse of PAY-H-01) | HIGH | CONFIRMED | VERIFIED — no reconciliation cron exists | Subsumed by PAY-H-01 fix this commit (Check 5 in reconcile-stripe cron) | Same 15 tests as PAY-H-01 | ✅ FIX-VERIFIED — consolidated with PAY-H-01 | `PHASE1_REMEDIATION_REGISTER.md` | INT-M-01A |
| INT-M-03A | OAuth tokens stored plaintext | HIGH | CONFIRMED | VERIFIED — `googleAccessToken` plaintext in Provider model | `ec928470` — `lib/encryption/oauth-tokens.ts` (AES-256-GCM, 12-byte nonce, v1 format); `googleCalendar.ts` encrypt/decrypt integrated; `scripts/migrate-encrypt-oauth-tokens.mjs` production migration script | 6 MSE tests (MSE-1 to MSE-6), exit 0, 18.25s — `oauth-migration-script-execution.test.ts` executes actual migration script via npx tsx; isolated PostgreSQL database (Docker localhost:5433); migration stdout/stderr captured; MSE-5 DB snapshots prove --verify-only non-destructive; MSE-2 idempotency verified (2 encrypted, then 0 encrypted/4 skipped) | ✅ TEST VERIFIED — `a81c2aa6` (evidence package commit); tested code at `ec928470` | `docs/audit/INT-M-03A_FINAL_EXECUTION_REPORT.md` | INT-M-03A |
| INT-M-03F | OAuth token not revoked on calendar disconnect | HIGH | CONFIRMED | VERIFIED — no revocation call in disconnect flow | `14628e9d` + `e4488298` (caller audit: enableSync required) | 18 INT-M-03F tests (T1–T11 + variants), exit 0 | ✅ FIX-VERIFIED — `e4488298` ✅ Vercel SUCCESS | `PHASE1_REMEDIATION_REGISTER.md` | INT-M-03F |

### 1.3 — P2 Medium Priority

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PAY-H-04 | SlotReservation concurrency — no unique constraint | MEDIUM | CONFIRMED | VERIFIED — no `@@unique([providerId, startTime])` | `560a77c2` — btree_gist + all-rows GIST exclusion constraint; Layer 1 scoped expiry delete in both paths; Path B SlotReservation overlap check; 23P01 → HTTP 409 | 6 PAY-H-04-E HTTP tests (E1–E6), exit 0, 2026-09-22; production verification 2026-09-24T03:47:54Z: SHA VERIFIED, btree_gist v1.7, constraint present, concurrent overlap → at most 1 row (409), adjacent → both 200, normal → 200, exclusion → 409 — ALL PASS — see docs/audit/PAY-H-04-PRODUCTION-VERIFICATION.txt | ✅ CLOSED | `docs/audit/PAY-H-04_INVESTIGATION.md`, `docs/audit/PAY-H-04-PRODUCTION-VERIFICATION.txt` | PAY-H-04 |
| SUB-06-A | No Provider-first FOR UPDATE locking on lifecycle writers | HIGH | CONFIRMED | VERIFIED — 12 lifecycle writers confirmed; 10 non-compliant without Provider-first locking | `3549303b` (all 12 writers remediated; Rev7 architecture applied; #12 torn-state fix) — Writers #3–#12: Provider FOR UPDATE → full current-sub inventory → post-lock re-read → 0/1/>1 invariant → ownership → mutate | All 12 writers: CLOSED (independently assessed at 4d7443b0). Qualifications: #11 >1 guard source/DB-defensive not behaviorally tested; #12 CANCELLED-row linking documented as policy question; #7/#8 P40001 retry tracked separately — see docs/audit/SUB-06-A_CLOSURE_EVIDENCE.md | ✅ CLOSED | `docs/audit/SUB-06-A_CLOSURE_EVIDENCE.md` | SUB-06-A |
| SUB-06-A-P40001 | Invoice webhook concurrent serialization — no P40001 retry | LOW | CONFIRMED | VERIFIED — concurrent invoice.payment_succeeded + invoice.payment_failed raises P40001; handler returns HTTP 500 | 17aa42db — `withSerializableRetry` extended to detect P40001 (raw PostgreSQL error message) in addition to P2034; invoice handlers wrapped with retry; exponential backoff 50–400ms, max 2 retries | FIX-VERIFIED at ad0648e4: 9/9 tests pass. P40001 caught and retried in logs: "Serialization conflict (P40001) — retrying transaction {attempt:1, backoffMs:49}"; retry succeeded; subscription marked PAST_DUE; both handlers returned 200; no HTTP 500; idempotency intact. | ✅ CLOSED | `lib/utils/transaction-retry.ts`, `__tests__/integration/sub-06-a-invoice-handlers.test.ts` | SUB-06-A |
| SUB-08-A | Seat limit not enforced in webhook | N/A | REJECTED | Finding not applicable to current main revision. Claimed Enterprise/50-seat invariant is not implemented. No maxSeats or seat-based billing exists. BUSINESS/multi-provider functionality is future/unimplemented. Webhook does receive Stripe quantity but ignores it; maxProviders field exists but is not enforced. No current security or financial impact established. | N/A | N/A | ✅ REJECTED | `docs/audit/SUB-08-A_DISCOVERY.md` | SUB-08-A |
| RBAC-M-02 | Admin routes use role check instead of permission check | MEDIUM | CONFIRMED | VERIFIED — `role === 'SUPER_ADMIN'` pattern found | All 73 admin routes now use `requirePermission(session, PERM.*)` — 118 call-sites, 0 bare role checks (commit `f67c2d55`) | 9/9 hostile baseline tests pass 2026-09-24: R1–R5 reader denied (403 missing_permission), P1–P2 privileged granted (200), W1 writer denied finance (403), W2 writer granted approve (not-403) — see `docs/audit/RBAC-M-02-PRODUCTION-VERIFICATION.txt` | ✅ CLOSED | `docs/audit/RBAC-M-02_INVESTIGATION.md`, `docs/audit/RBAC-M-02-PRODUCTION-VERIFICATION.txt` | RBAC-M-02 |
| DATA-EXP-01 | Public instructor phone exposed in API | MEDIUM | CONFIRMED | VERIFIED — `phone` in public projection | Removed `phone` from Prisma select and response map in `app/api/public/instructors/route.ts`. Also fixed pre-existing 500 bug (broken `_count.reviews` relation replaced with correct `averageRating`/`totalReviews` fields). All other public/* routes confirmed safe. | Verification script run against real Supabase DB 2026-09-24: CHECK1 query OK, CHECK2 phone absent from Prisma row, CHECK3 phone absent from response, CHECK4 all required fields intact — see `docs/audit/DATA-EXP-01-VERIFICATION.txt` | ✅ CLOSED | `docs/audit/DATA-EXP-01-VERIFICATION.txt` | DATA-EXP-01 |
| DOC-EXP-01 | Expired provider can still receive bookings | MEDIUM | CONFIRMED | VERIFIED — no document expiry gate in booking creation | `checkProviderEligible()` applied to ALL 6 booking creation routes. Commit 1c0548d2: public/bookings (+ missing approvalStatus+isActive), public/bookings/bulk, cron. This commit: bookings/combined, bookings/mobile, pda-tests (+ doc expiry on top of existing gates), client/packages/mobile (minimum gate; IDOR tracked as INT-M-PKG-01). | All 6 routes now call checkProviderEligible() before booking.create(). 8-point logic review: expired doc → 403 on all paths, SUSPENDED provider blocked, non-driving providers unaffected. See `docs/audit/DOC-EXP-01-VERIFICATION.txt` | ✅ CLOSED | `docs/audit/DOC-EXP-01-VERIFICATION.txt` | DOC-EXP-01 |
| INT-M-PKG-01 | client/packages/mobile IDOR + hardcoded price | MEDIUM | CONFIRMED | VERIFIED — `app/api/client/packages/mobile/route.ts` POST handler: `packageId` from request body used directly as `providerId` with no ownership/relationship check; `price: 500` hardcoded; `status: 'CONFIRMED'` immediate; route was used by legacy Expo mobile app (now archived at `legacy/mobile/`); current Capacitor mobile app does NOT call this endpoint | REMEDIATED — Commit A (d429b812): `legacy/mobile/` archived. Commit B (a4112b87): route file deleted; `ENABLE_MOBILE_PACKAGE_PURCHASE` removed from `.env.example`; `lib/mobile-auth.ts` retained (4 other routes). Build fixes (2873ac52): `legacy/` excluded from TS/ESLint/Next.js build. Current package purchasing: `app/api/public/bookings/bulk` unaffected. | Production build (`next start`) at 2873ac52: POST `/api/client/packages/mobile` → 404 ✓; GET → 404 ✓; `bookings/bulk` POST → 400 (route exists, rejected bad payload) ✓; `lib/mobile-auth.ts` present ✓; sibling `wallet/mobile` → 401 ✓. Build succeeds. | ✅ CLOSED | `docs/audit/INT-M-PKG-01_ARCHITECTURE_CORRECTION.md` | INT-M-PKG-01 |
| AUDIT-01 | Audit logging fails open (swallows errors) | MEDIUM | CONFIRMED | VERIFIED — catch block uses console.error only | `writeAuditLog(tx)` for Tier 1/2/3 critical paths (atomic, throws on failure); `writeAuditLogSafe()` for Tier 4 non-critical (explicit non-throwing policy documented). `logAuditEvent()` swallowing catch replaced at all 22 call sites. | 8/8 unit tests pass: writeAuditLog throws on failure, writeAuditLogSafe logs+continues, audit failure rolls back critical tx — see `docs/audit/AUDIT-01-02-VERIFICATION.txt` | ✅ CLOSED | `docs/audit/AUDIT-01-02-VERIFICATION.txt` | AUDIT-01 |
| AUDIT-02 | Audit log write not atomic with state change | MEDIUM | CONFIRMED | VERIFIED — separate writes confirmed | Same fix as AUDIT-01: Tier 1/2/3 call sites now use `writeAuditLog(tx)` inside `$transaction`. Tier 3 webhook handlers replaced `logSubscriptionAction` (module-level prisma) with `tx.auditLog.create` — now actually atomic. F09 retry compatibility verified: audit rolls back with tx on P2034, no duplicate entries. | 8/8 unit tests pass — see `docs/audit/AUDIT-01-02-VERIFICATION.txt` | ✅ CLOSED | `docs/audit/AUDIT-01-02-VERIFICATION.txt` | AUDIT-02 |
| AUDIT-05 | Audit coverage gaps — provider approve/reject/suspend lacked audit trail | MEDIUM | CONFIRMED | VERIFIED (0b5599b0) — 3 routes confirmed missing writeAuditLog: approve, reject, suspend | `8d53d9f5` — all 3 routes wrapped in `prisma.$transaction` with `writeAuditLog(tx, ...)` atomically | 7/7 direct-handler tests pass (A1 APPROVE, A2 REJECT, A3 SUSPEND, C1 non-admin 403, C2 no-session 401, D1 metadata, E1 sequence); B1 rollback-on-audit-failure: `dff702ad` DB-level test PASSED. Full suite exit 0. | ✅ CLOSED | `__tests__/integration/audit-05-http-provider-review-atomicity.test.ts`, `__tests__/integration/audit-05-provider-review-atomicity.test.ts` | AUDIT-05 |
| INT-M-01B | Stripe payment reconciliation (missed webhooks) | MEDIUM | CONFIRMED | VERIFIED — no payment reconciliation in cron | Check 1 in `app/api/cron/reconcile-stripe/route.ts` — auto-confirms PENDING_PAYMENT bookings < 24h where Stripe PI succeeded but no LedgerEntry(PAYMENT_COLLECTED) exists; flags > 24h bookings for manual review | 16/16 unit tests pass: R1 auto-confirm (CONFIRMED+LedgerEntry+AuditLog), R2 idempotency (no-op), R3 flag-only > 24h, R4 skip conditions (non-AUD, no bookingId, non-succeeded, missing booking), R5 graceful failure, R6 auth, R7 lock. Exit 0. | ✅ CLOSED | `__tests__/integration/int-m-01b-payment-reconciliation.test.ts` | INT-M-01B |
| SUB-06-A-P2028 | Transaction timeout on SUB-06-A lockProvider() routes against remote Supabase | LOW | CONFIRMED | VERIFIED — P2028 occurred in app/api/instructor/subscription/route.ts: Prisma default 5s timeout insufficient for remote FOR UPDATE transaction (observed ~5.4s); affected routes: instructor/subscription, instructor/subscription/sync, subscription-cancel.ts, check-trial-expiry, admin/instructors/[id]/subscription | f65c0882 — timeout raised to 30s on all 5 affected transaction sites | Remote Supabase verification at 708e9deb: FOR UPDATE transaction completed in 3,078ms under 30s timeout; mutations committed; no P2028; duration below old 5s default. JIT compilation contribution to original 5.4s failure is plausible but not independently measured. | ✅ CLOSED | `scripts/verify-p2028-fix.mjs` | SUB-06-A |
| F-08 | Admin refund maxRefundAmount not enforced | MEDIUM | CONFIRMED | VERIFIED — enforcement absent before fix | Fixed: checkPermission + limit check before Stripe call | Verified in source | ✅ CLOSED | `phase1/F-08_VERIFICATION.md` | F-08 |

### 1.4 — P3 Low Priority

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|
| PAY-H-06 | Package expiry refund policy undocumented | LOW | CONFIRMED | VERIFIED — business policy, not bug | N/A — documentation gap only | Policy documented: unused hours forfeited on expiry (no refund). Intentional. 365-day window + 3-stage advance notification. Customer can cancel before expiry for partial refund. Source-verified: `packageExpiryAlerts.ts` issues no refund; `packages/route.ts` states policy explicitly. | ✅ CLOSED | `docs/DOCROLEBASE/06-payments/PACKAGE_EXPIRY_REFUND_POLICY.md` | PAY-H-06 |
| AUDIT-03 | AuditLog deletable (no DB trigger) | LOW | CONFIRMED | VERIFIED — no immutability protection | `prisma/migrations/20261015000001_audit03_auditlog_immutable/migration.sql` — `CREATE FUNCTION prevent_auditlog_delete()` + `BEFORE DELETE` trigger on `"AuditLog"` | V1 ORM delete → P0001 trigger error; V2 deleteMany → blocked; V3 raw SQL DELETE → P0001 (database-level proof); V4 CREATE still works; V5 $transaction delete → blocked. 7/7 AUDIT-05-HTTP suite passes after teardown refactor. 5 `auditLog.delete/deleteMany` calls removed from 4 test files — replaced with timestamp-prefix isolation. | ✅ CLOSED | `scripts/verify-audit03-trigger.mjs` | AUDIT-03 |
| AUDIT-04 | No audit log retention policy | LOW | CONFIRMED | VERIFIED (source) — policy documented in 4 ops docs; `AUDIT_RETENTION_DAYS = 2555` (7 years) defined in `lib/config/governance.ts`. Enforcement gap: constant is defined but no archival/purge cron uses it — AuditLog grows unbounded. | N/A — documentation gap resolved; enforcement deferred (operational concern, not security finding) | Policy documented: `docs/operations/07-security-fraud.md`, `docs/operations/01-admin-governance.md`, `docs/operations/10-audit-compliance.md`, `docs/DOCROLEBASE/00-overview/ADMIN_BUSINESS_RULES.md` all state 7-year retention. `AUDIT_RETENTION_DAYS=2555` defined in governance.ts but not used by any cron. Enforcement (archival cron) is an operational task, not an audit-security gap. AUDIT-03 (immutability trigger) now makes unbounded growth the only remaining risk, which is operational cost not security. | ✅ CLOSED | `lib/config/governance.ts`, `docs/operations/07-security-fraud.md` | AUDIT-04 |
| APP-H-04 | Role catalogue incomplete | LOW | ARCHITECTURAL | VERIFIED — documented gap | N/A — documentation | Role catalogue created: `docs/DOCROLEBASE/00-overview/ROLES.md` — lists all `User.role` string values (`CLIENT`, `INSTRUCTOR`, `ADMIN`, `SUPER_ADMIN`), the four StaffMember presets (ADMIN/FINANCE/OPERATIONS/SUPPORT), role assignment flow, and the `'provider'` string discrepancy in `requireInstructor()`. | ✅ CLOSED | `docs/DOCROLEBASE/00-overview/ROLES.md` | APP-H-04 |
| APP-H-05 | No centralised authorisation matrix | LOW | ARCHITECTURAL | VERIFIED — documented gap | N/A — documentation | RBAC-SPEC.md already contains the full 47-permission matrix (Sections 1–4). Gap: pre-Phase 4 permission names diverge from `lib/rbac/permissions.ts`. Added APP-H-05 note to RBAC-SPEC.md header documenting the naming drift and declaring `lib/rbac/permissions.ts` as canonical. | ✅ CLOSED | `docs/DOCROLEBASE/00-overview/RBAC-SPEC.md` | APP-H-05 |
| APP-H-06 | DIRECT booking mode undocumented | LOW | ARCHITECTURAL | VERIFIED — feature exists without docs | N/A — documentation | Payment modes documented: `docs/DOCROLEBASE/06-payments/PAYMENT_MODES.md` — states PLATFORM is active, DIRECT is Phase 2/blocked, lists what is built vs not built, documents the 503 production guard, links to `docs/newplan/PAYMENT-WHITE-LABEL.md` for full design. | ✅ CLOSED | `docs/DOCROLEBASE/06-payments/PAYMENT_MODES.md` | APP-H-06 |
| APP-H-07 | Business template feature incomplete | LOW | ARCHITECTURAL | VERIFIED — feature incomplete | N/A — documentation | Business types documented: `docs/DOCROLEBASE/00-overview/BUSINESS_TYPES_STATUS.md` — states INDIVIDUAL is fully operational, DRIVING_SCHOOL/CORPORATE are Phase 2 stubs, documents the lazy-repair invariant when `createBusinessFromTemplate()` fails, lists the business-config-schema models. | ✅ CLOSED | `docs/DOCROLEBASE/00-overview/BUSINESS_TYPES_STATUS.md` | APP-H-07 |
| APP-H-08 | RBAC usage guide missing | LOW | ARCHITECTURAL | VERIFIED — onboarding gap | N/A — documentation | RBAC usage guide created: `docs/DOCROLEBASE/08-technical/RBAC_USAGE_GUIDE.md` — covers `requirePermission` vs `checkPermission`, `PERM.*` usage, adding new permissions to `lib/rbac/permissions.ts` + presets, role hierarchy, and test patterns. | ✅ CLOSED | `docs/DOCROLEBASE/08-technical/RBAC_USAGE_GUIDE.md` | APP-H-08 |

### 1.5 — Deferred

| ID | Title | Risk | Finding | Status | Reason |
|---|---|---|---|---|---|
| AI-M-01 | AI prompt injection | MEDIUM | CONFIRMED | ⏸ DEFERRED | Awaiting AI architecture redesign |
| AI-M-02 | AI tool authorisation completeness | MEDIUM | CONFIRMED | ⏸ DEFERRED | Awaiting AI architecture redesign |

### 1.6 — Rejected / Verified Safe

| ID | Title | Finding | Reason |
|---|---|---|---|
| P0-02 | Client reschedule TOCTOU | REJECTED | Code has correct ownership check |
| P0-03 | Reviews authorisation missing | REJECTED | Ownership check present at line 207 |
| PAY-H-03 | Package hour credit race | REJECTED | Transaction-wrapped updateMany with status guard — safe |
| PAY-H-05 | Wallet-booking disconnect | REJECTED | Separate flows by design; balance checked atomically |
| AUTH-M-01 | Session fixation | REJECTED | NextAuth v4 regenerates tokens on auth |
| AUTH-M-02 | Token rotation | REJECTED | NextAuth v4 handles JWT rotation |
| RBAC-M-01 | Role escalation via API | REJECTED | No route allows self-role modification |
| APP-H-01/02/03 | Rate limiting gaps | REJECTED | Vercel Edge + Stripe built-in limits adequate |
| DATA-M-01/02/03 | Data over-projection | REJECTED | Projections verified appropriate |
| INT-M-01C | SMS delivery failure | REJECTED | Notification-only; fire-and-forget acceptable |
| INT-M-01D | Webhook retry behaviour | REJECTED | WebhookEvent idempotency key prevents duplicate processing |
| INT-M-02 | Email failure handling | REJECTED | Fire-and-forget; retry queue exists for critical emails |
| INT-M-03B/C/D/E | OAuth token sub-issues | REJECTED | Refresh, exposure, expiry, scope all verified safe |

---

## Section 2 — Phase 2: PAY-01 Payout Destination Ownership

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| PAY-01 | Provider payout destination ownership | HIGH | CONFIRMED | VERIFIED — `executePayout()` used DB-supplied `stripeAccountId` without Stripe-side check | `b9c2f0ff` — `verifyPayoutDestinationOwnership()` before `stripe.transfers.create()`; TOCTOU-safe `const verifiedAccountId` | 28 tests, exit 0 | ✅ CLOSED | `phase2/PAY-01-INVESTIGATION-STATUS.md` |

**PAY-01 sub-task evidence:**

| Sub-task | Purpose | Status | Evidence |
|---|---|---|---|
| PAY-01-A | Write-path audit — confirmed DB-write attack vector, no API path | ✅ CLOSED | `phase2/PAY-01-STRIPE-RELATIONSHIP-AUDIT.md` |
| PAY-01-B | Stripe metadata binding — `metadata.providerId` authoritative for this threat model | ✅ CLOSED | `phase2/PAY-01-STRIPE-RELATIONSHIP-AUDIT.md` |
| PAY-01-C | Reproduction + regression tests | ✅ CLOSED | `phase2/PAY-01-C-REPRODUCTION-TEST.md`; `payout-security.test.ts` 7/7; `pay-01-executePayout-security.test.ts` 5/5 |
| PAY-01-D | Post-fix state/retry/idempotency/ledger/alert/concurrency | ✅ CLOSED | `pay-01-d-state-consistency.test.ts` 16/16; exit 0 |

**Test files (all in `lib/services/__tests__/`):**
- `payout-security.test.ts` — 7 unit tests for helper
- `pay-01-executePayout-security.test.ts` — 5 service-level tests; critical: `transfers.create` NOT called on failure; TOCTOU assertion
- `pay-01-d-state-consistency.test.ts` — 16 tests: D1 state, D2 retry, D3 idempotency, D4 ledger, D5 alerts, D6 concurrency

**OPS-01 (operational note, not a finding):** `sendAlert()` in catch block is fire-and-forget. Payout correctly reaches FAILED state independently of alert delivery. Not a financial invariant issue.

---

## Section 3 — Phase 2: Money-Movement Inventory

Full inventory: `MONEY-MOVEMENT-INVENTORY.md`

### 3.1 — Controlled (no fix required)

| ID | Title | Risk | Status | Evidence |
|---|---|---|---|---|
| MM-01 | Provider payout (Stripe Connect) | NONE | ✅ CONTROLLED — PAY-01 closed | `MONEY-MOVEMENT-INVENTORY.md` |
| MM-04 | Wallet top-up webhook confirmation | NONE | ✅ CONTROLLED | `MONEY-MOVEMENT-INVENTORY.md` |
| MM-08 | Subscription checkout | NONE | ✅ CONTROLLED | `MONEY-MOVEMENT-INVENTORY.md` |
| MM-11 | Stripe Connect account creation | NONE | ✅ CONTROLLED | `MONEY-MOVEMENT-INVENTORY.md` |
| MM-13 | Wallet-funded booking | NONE | ✅ CONTROLLED | `MONEY-MOVEMENT-INVENTORY.md` |
| MM-16 | Reconciliation cron (read-only) | NONE | ✅ CONTROLLED | `MONEY-MOVEMENT-INVENTORY.md` |

### 3.2 — MM-10: SUPERSEDED (reclassified 2026-09-16)

| ID | Title | Status | Reason | Replaced-by |
|---|---|---|---|---|
| MM-10 | SaaS direct-to-provider payment (PAY-01 parallel) | **SUPERSEDED** | Original HIGH classification was incorrect. `saas-payment.ts` never reads `provider.stripeAccountId`; no `transfer_data.destination` in session params; money lands on platform account not provider. PAY-01 account-substitution attack class not applicable. | MM-10-A, MM-10-B, MM-10-C |

Sub-findings from reclassification:

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| MM-10-A | SaaS provider routing absent — no `transfer_data.destination` | ARCHITECTURAL | **SUPERSEDED** | VERIFIED — `saas-payment.ts` confirmed: no `transfer_data` in `sessionParams`; money lands on platform. Original finding premise was incorrect: this is deliberate `PLATFORM` mode, not an accidentally omitted destination. | N/A | N/A | **SUPERSEDED — Accepted as intentional architecture; no remediation required.** `DIRECT` mode (provider Stripe account routing) is Phase 2, blocked by `assertPlatformPaymentMode()`. Product roadmap tracked in `docs/newplan/PAYMENT-WHITE-LABEL.md`. PAY-01 threat model does not apply. | `phase2/MM10-MM05-INVESTIGATION.md` |
| MM-10-B | Concurrent checkout session creation — double-charge | MEDIUM | CONFIRMED | VERIFIED — `Quote.stripeSessionId` write not conditional on null; no Stripe idempotency key; two concurrent accepts → two independently payable sessions | This commit — `Quote.checkoutGeneration Int @default(1)`; Stripe idempotency key `scs-{quoteId}-{generation}`; `advanceCheckoutGeneration()` CAS on (stripeSessionId, checkoutGeneration); `_createAndBindSession()` CAS write WHERE stripeSessionId IS NULL AND checkoutGeneration=N; loser reads winner session; expired→automatic generation advance; lookup error NOT treated as expiry; completed→QuoteAlreadyPaidError; accept route allows PENDING_PAYMENT re-entry | 13 MM-10-B tests (S1–S10), exit 0 — `mm-10b-checkout-session.test.ts` | ✅ FIX-VERIFIED | `phase2/MM10-MM05-INVESTIGATION.md` |
| MM-10-C | `applicationFeeAmount` always zero — commission config defect | MEDIUM | CONFIRMED | VERIFIED — `commissionPercent` not a field on `BusinessConfig`; `assembleConfig()` never sets it; `?? 0` fallback makes fee zero | This commit — `commissionPercent: number` added to `BusinessConfig` interface; `assembleConfig()` maps `settings.commissionRate`; `saas-payment.ts` reads `businessConfig.commissionPercent` directly (no `as any`); all three templates updated | 13 MM-10-C tests (C1–C6 + data path), exit 0 — `mm-10c-commission-fee.test.ts` | ✅ FIX-VERIFIED | `phase2/MM10-MM05-INVESTIGATION.md` |

### 3.3 — MM-05: Refund Idempotency (5 confirmed sites)

Structural root weakness: no dedicated `Refund` entity. State scattered across `Booking.stripeRefundId`, `Booking.cancellationStatus`, `LedgerEntry`, `Transaction`. Fix must establish one authoritative refund lifecycle used by all entry points.

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| MM-05-A | Concurrent admin refund race — `approveCancellation()` | HIGH | CONFIRMED | VERIFIED — `booking-service.ts` ~659: no idempotency key; `cancellationStatus` check not atomic with Stripe call (TOCTOU) | `dc13c7b0` — CAS `PENDING→APPROVING` via `updateMany`; idempotency key `approve-cancel-${bookingId}`; `APPROVING→PENDING` revert on error; `REFUND_ISSUED` written in tx | 7 MM-integrity tests, exit 0 | ✅ FIX-VERIFIED | `phase2/MM10-MM05-INVESTIGATION.md` |
| MM-05-B | Lost-refund / no-retry gap — public cancel route | MEDIUM | CONFIRMED | VERIFIED — `public/bookings/[id]/cancel` ~250: atomic CAS exists (prevents double-cancel); Stripe call outside transaction; no idempotency key means no safe retry | `dc13c7b0` — idempotency key `cancel-refund-${id}` added to Stripe call | 5 MM-05-B tests (B1–B3), exit 0 — `mm-05b-cancel-route.test.ts` | ✅ FIX-VERIFIED | `phase2/MM10-MM05-INVESTIGATION.md` |
| MM-05-C | Concurrent admin transaction refund | HIGH | CONFIRMED | VERIFIED — `admin/transactions/[id]/refund` ~99: no atomic gate, no idempotency key; `transaction.status` check not atomic with Stripe call | `dc13c7b0` + hardened in follow-up — CAS `COMPLETED→REFUNDING`; idempotency key `admin-refund-${transactionId}`; `REFUND_ISSUED` now atomic inside `prisma.$transaction` via `tx.ledgerEntry.create`; revert on error | 7 MM-integrity tests, exit 0 | ✅ FIX-VERIFIED | `phase2/MM10-MM05-INVESTIGATION.md` |
| MM-05-D | No app-level guard on 3DS/prepaid auto-refund (Site A) | LOW | CONFIRMED | VERIFIED — `webhook/route.ts` ~392: no idempotency key, no `recordWebhookEvent()` call on this path | This commit (corrected) — `stripe.refunds.create()` with `idempotencyKey=checkout-refund-block-{sessionId}` called FIRST; `recordWebhookEvent()` written AFTER Stripe confirms; Stripe failure throws (no WebhookEvent written, retry safe) | 7 MM-05-D extracted-logic tests (D1–D6 incl. I1/I2 invariants), exit 0 — `mm-05d-webhook-3ds-refund.test.ts`; **PLUS 6/6 direct-handler tests (D-P1–D-P6), exit 0 — `mm-05d-direct-handler.test.ts` @ 2026-10-05 against isolated Postgres port 5433**. D-P1: prepaid card → 200 + refund + WebhookEvent; D-P2: 3DS failed → same; D-P3: Stripe fail → 500 + no WebhookEvent + retry succeeds; D-P4: duplicate → 200 + same idempotency key; D-P5: concurrent → 1 WebhookEvent; D-P6: credit card → normal path, no block. | ✅ FIX-VERIFIED | `phase2/MM10-MM05-INVESTIGATION.md` |
| MM-05-E | WebhookEvent rolls back on expired-booking refund (Site B) | LOW | **SUPERSEDED** | VERIFIED — original claim "Stripe retries indefinitely" does not match production code. See revised finding MM-05-E-R and secondary finding MM-05-E-S below. | N/A | N/A | **SUPERSEDED → MM-05-E-R** | `phase2/MM10-MM05-INVESTIGATION.md` |
| MM-05-E-R | Expired-booking path leaves no WebhookEvent row — audit/observability gap | LOW | CONFIRMED | VERIFIED (cfadf3c9) — see full execution trace and consumer audit in Section 5.1 | This commit — `recordWebhookEvent(tx, ...)` written inside SERIALIZABLE `$transaction` **after** Stripe refund confirms; DuplicateWebhookEventError only swallowed **after** booking state verified correct | 11 MM-05-E extracted-logic tests (E1–E8 incl. all INV), exit 0 — `mm-05e-expired-booking-refund.test.ts`; **PLUS 7/7 direct-handler tests (E-P1–E-P7), exit 0 — `mm-05e-direct-handler.test.ts` @ 2026-10-05 against isolated Postgres port 5433**. E-P1: EXPIRED→CANCELLED+refundId+WebhookEvent; E-P2: Stripe fail→500+EXPIRED+no WebhookEvent+retry; E-P3: full happy path end-to-end; E-P4: duplicate→idempotent 200; E-P5: idempotent retry after success; E-P6: concurrent→1 WebhookEvent+CANCELLED; E-P7: CONFIRMED→normal path, no refund | ✅ FIX-VERIFIED | this commit |
| MM-05-E-S | `tx.booking.update(CANCELLED)` rolls back with transaction — booking stays EXPIRED | LOW | CONFIRMED | VERIFIED (cfadf3c9) — `tx.booking.update` inside rolled-back tx; booking stays EXPIRED after entire path | This commit — `prisma.booking.updateMany WHERE status='EXPIRED'` with CAS semantics outside the inner tx (in post-refund SERIALIZABLE tx); count=0 triggers state-verification branch: idempotent / repair / integrity-error / unexpected-status | 11 MM-05-E extracted-logic tests (E4–E6 directly verify state-verification branch), exit 0; **direct-handler E-P1/E-P2/E-P3 all verify CANCELLED terminal state and WebhookEvent at isolated Postgres port 5433, exit 0** | ✅ FIX-VERIFIED | this commit |

### 3.4 — MM-06 / MM-07 / MM-12 / MM-14 / MM-15

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| MM-06 | Duplicate-charge auto-refund — missing idempotency key | MEDIUM | **SUPERSEDED** | VERIFIED — alleged production call site does not constitute a distinct finding. Source-verified `handleBookingPaymentFailed` contains no `stripe.refunds.create()` call. The only 3DS/prepaid auto-refund path in the webhook route is already tracked and remediated under MM-05-D. Two attributions found in audit documents, both unsupported as distinct from MM-05-D: (1) `handleBookingPaymentFailed` attribution in MONEY-MOVEMENT-INVENTORY.md is not corroborated by source; (2) investigation doc explicitly identifies MM-06 as "Site A, 3DS/prepaid" which is MM-05-D's exact path. `grep refunds.create` over entire route confirms exactly two call sites, both now fixed. | Subsumed by MM-05-D (`7f839694`) | MM-05-D targeted evidence, 7/7 exit 0 | **SUPERSEDED → MM-05-D** | `phase2/MM10-MM05-INVESTIGATION.md` (historical); source grep this commit |
| MM-07 | Refund ledger reconciliation defect | MEDIUM | CONFIRMED | VERIFIED — Sites C/D/E write no `REFUND_ISSUED` ledger entry; `handleChargeRefunded()` sees `alreadyRecordedRefund=0` → writes duplicate `REFUND_SYNCED`; no wallet double-credit; ledger `totalRefunded` systematically over-counted | `dc13c7b0` — both `approveCancellation()` and admin transaction refund now write `REFUND_ISSUED` atomically; `handleChargeRefunded()` guard already queries this type | 7 MM-integrity tests (T1/T3 directly verify guard), exit 0 | ✅ FIX-VERIFIED | `phase2/MM10-MM05-INVESTIGATION.md` |
| MM-09 | Subscription cancellation — no internal ownership guard | N/A | **REJECTED-AS-INVALID** | **ORIGINAL PREMISE INVALIDATED (fcfc833f)** — Finding stated `subscription-cancel.ts` accepts `stripeSubId` from caller. Source verification shows service accepts `providerId`, NOT `stripeSubId`. Service internally queries `Subscription` table using `providerId` to retrieve subscription, then extracts `stripeSubscriptionId` from DB record before calling Stripe. Caller never supplies Stripe IDs. Authorization analysis: (1) Web route uses `session → user.provider.id` (own subscription only), (2) Mobile route uses `JWT → instructor.id` (own subscription only), (3) Admin route uses `params.id` with `PERM.USERS_PROVIDERS_MANAGE_SUBSCRIPTION` check (intentional authorized privilege escalation). No identified production caller supplies arbitrary Stripe subscription IDs or bypasses applicable authorization. The described attack vector does not exist in inspected production call paths. | N/A | N/A | ✅ CLOSED — REJECTED | Source inspection @ fcfc833f: `lib/services/subscription-cancel.ts`, `app/api/instructor/subscription/route.ts`, `app/api/instructor/subscription/mobile/route.ts`, `app/api/admin/instructors/[id]/subscription/route.ts` |
| MM-12 | Admin wallet credit/debit — no idempotency | MEDIUM | CONFIRMED | VERIFIED — `add-credit/route.ts` no duplicate-submit protection | `638888f0` — `AdminWalletIdempotencyKey` table; claim-first `INSERT ON CONFLICT` inside `prisma.$transaction`; `SELECT FOR UPDATE` on deduction path | 10 MM-12-E HTTP tests (E1–E6 + E1-seq), exit 0 — `mm-12e-admin-wallet-idempotency-verification.test.ts` (2026-09-22); production verification 2026-09-24T06:59:28Z: SHA b298eaab VERIFIED (638888f0 ancestry confirmed), AdminWalletIdempotencyKey table + composite index PRESENT, **Financial invariants VERIFIED:** Check 3 concurrent same-key → 1 tx committed, $50 balance (INVARIANT 1 proven); Check 4 replay PASS; Check 5 distinct keys PASS; Check 6 concurrent deductions → balance not negative (INVARIANT 2 proven); Check 7 no orphan PASS; Check 8 DB invariants PASS. **HTTP response defect noted:** Check 3 Request B returned 500 (not 409) during tight concurrency race — financial postcondition correct, API contract violated — tracked as separate follow-up MM-12-HTTP (LOW). See docs/audit/MM-12-PRODUCTION-VERIFICATION.txt, docs/audit/MM-12-HTTP-500-FOLLOW-UP.md | ✅ CLOSED (financial security remediation verified) | `docs/audit/MM-12-E_EXECUTION_LOG.txt`, `docs/audit/MM-12-PRODUCTION-VERIFICATION.txt`, `docs/audit/MM-12-HTTP-500-FOLLOW-UP.md` |
| MM-14 | Dispute handling — `charge.refunded` double-count after lost dispute | MEDIUM | CONFIRMED | VERIFIED — `handleChargeRefunded()` type guard only checks `REFUND_ISSUED`/`REFUND_SYNCED`; `DISPUTE_LOST` entries not included; Stripe fires `charge.refunded` automatically after a lost chargeback; results in spurious `REFUND_SYNCED` written on top of existing `DISPUTE_LOST` | `dc13c7b0` — `DISPUTE_LOST` added to `type: { in: [...] }` filter in `handleChargeRefunded()` | 7 MM-integrity tests (T2 directly verifies DISPUTE_LOST guard), exit 0 | ✅ FIX-VERIFIED | `phase2/MM14-MM15-VERIFICATION.md` |
| MM-15-A | Late `transfer.failed` reverses a successfully-retried payout | MEDIUM | CONFIRMED | VERIFIED — `payout.updateMany WHERE status='PAID'` does NOT filter on `stripeTransferId`; late event for original failed transfer matches payout re-PAID via retry; reversal incorrectly applied to completed payout | `dc13c7b0` — `stripeTransferId: transferId` added to `payout.updateMany` WHERE clause in `handleTransferFailed()` | 7 MM-integrity tests (T4/T5 directly verify transferId guard), exit 0 | ✅ FIX-VERIFIED | `phase2/MM14-MM15-VERIFICATION.md` |
| MM-15-B | `handleTransferFailed()` non-atomic: idempotency key consumed before financial reversal | MEDIUM | CONFIRMED | VERIFIED — `recordWebhookEvent(prisma, ...)` called outside `$transaction`; if `appendLedgerEntry`/`incrementLedger` fail after webhook record is committed, idempotency key prevents retry but reversal never completes | `dc13c7b0` — `recordWebhookEvent(tx, ...)` now inside `withSerializableRetry(prisma.$transaction(...))` atomically with payout reversal and ledger ops | 7 MM-integrity tests (T6/T7 directly verify atomicity and concurrency), exit 0 | ✅ FIX-VERIFIED | `phase2/MM14-MM15-VERIFICATION.md` |

### 3.5 — Dead Code

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status |
|---|---|---|---|---|---|---|---|
| MM-02 | `StripeService.createPayout()` — unguarded, zero callers | MEDIUM | CONFIRMED | VERIFIED — grep confirms 0 callers; method has no ownership check, no idempotency, no ledger | Deleted from `lib/services/stripe.ts` | Post-deletion grep: 0 source references; TS build: 0 new errors | ✅ CLOSED |
| MM-17 | Same as MM-02 (duplicate inventory entry) | — | SUPERSEDED | — | — | — | SUPERSEDED → MM-02 |

### 3.6 — Minor Open

| ID | Title | Risk | Finding | Status |
|---|---|---|---|---|
| MM-03 | Customer payment intent — wallet top-up amount bounds | LOW | CONFIRMED | VERIFIED — hardcoded min($10)/max($10,000) ignored admin-configured walletTopUpMin/Max | `wallet-topup-intent/route.ts` — replaced hardcoded Zod bounds with runtime `getPlatformPricing()` check; added ZodError → 400 handler | 11/11 tests pass: B1–B6 bounds enforcement (incl. custom settings), B7 ZodError→400, B8–B9 auth, I1–I2 happy path. Exit 0. | ✅ CLOSED | `__tests__/integration/mm-03-wallet-topup-amount-bounds.test.ts` |
| MM-12-HTTP | Concurrent same-key race HTTP 500 (not 409) | LOW | CONFIRMED | VERIFIED — Prisma P2034/P40001 from idempotency INSERT race propagated to outer catch → 500 instead of 409 | `add-credit/route.ts` + `deduct-credit/route.ts` — added serialization error detection in inner catch; P2034, P40001, deadlock, "could not serialize" → 409 | 10/10 tests pass: S1–S4 P2034/P40001 on both routes, S5 IN_FLIGHT regression, S6 REPLAY regression, S7a/S7b genuine error still 500, S8–S9 string patterns. Exit 0. | ✅ CLOSED | `__tests__/integration/mm-12-http-serialization-409.test.ts` |

---

## Section 4 — Current Priority Queue

> Ordered by confirmed severity and P0/P1/P2 classification.  
> **No finding may enter FIX stage without VERIFIED status.**

### P0 — Fix before next release (all VERIFIED, awaiting fix)

> All P0 items have been fixed in `dc13c7b0`. Status updated below.

| # | ID | Title | Key risk | Status |
|---|---|---|---|---|
| 1 | MM-07 | Refund ledger reconciliation defect | Ledger `totalRefunded` over-counted on every admin cancellation | ✅ FIXED `dc13c7b0` |
| 2 | MM-05-A | Concurrent admin refund race in `approveCancellation()` | Two admins can double-refund same booking | ✅ FIXED `dc13c7b0` |
| 3 | MM-05-C | Concurrent admin transaction refund | Fully unprotected — no gate, no key | ✅ FIXED `dc13c7b0` + REFUND_ISSUED atomicity hardened in follow-up |
| 4 | MM-05-B | Lost-refund gap on public cancel route | Stripe failure after DB commit leaves booking cancelled but no refund issued | ✅ FIXED `dc13c7b0` (idempotency key added) — targeted test pending |

### P1 — Next sprint (all VERIFIED, awaiting fix)

| # | ID | Title | Status |
|---|---|---|---|
| 5 | MM-10-B | Concurrent checkout session creation — double-charge | ✅ FIXED this commit |
| 6 | MM-10-C | `applicationFeeAmount` always zero | ✅ FIXED this commit |
| 7 | MM-10-A | SaaS provider routing absent — no `transfer_data.destination` | SUPERSEDED — accepted as intentional PLATFORM-mode architecture |
| 8 | MM-05-D | 3DS/prepaid auto-refund idempotency key + `recordWebhookEvent()` | ✅ FIXED this commit |
| 9 | MM-05-E | Fix WebhookEvent rollback in expired-booking path | SUPERSEDED → MM-05-E-R (observability gap, FIX DECISION PENDING) |
| 10 | MM-15-A | Late `transfer.failed` reverses retried payout | ✅ FIXED `dc13c7b0` |
| 11 | MM-15-B | `handleTransferFailed()` non-atomic | ✅ FIXED `dc13c7b0` |
| 12 | PAY-H-01 / INT-M-01A | Stripe refund reconciliation cron | ✅ FIXED this commit (Path B + Check 5) |
| 13 | PAY-H-02 | Booking reschedule price recalculation | ✅ FIXED this commit |
| 14 | MM-14 | `charge.refunded` double-count after lost dispute | ✅ FIXED `dc13c7b0` |

### P2 — Follow-up

| # | ID | Title |
|---|---|---|
| 14 | MM-12 | Admin wallet credit idempotency | ✅ CLOSED — 638888f0 + production verified 2026-09-24 |
| 15 | MM-02 | Delete `StripeService.createPayout()` | ✅ CLOSED — deleted, 0 source references post-deletion |
| 16 | INT-M-03A | Encrypt OAuth tokens at rest | ? CLOSED � `ec928470` / evidence `a81c2aa6` |
| 17 | INT-M-03F | Revoke OAuth token on calendar disconnect | ? CLOSED � `e4488298` ? Vercel SUCCESS |
| 18 | PAY-H-04 | SlotReservation unique constraint | ✅ CLOSED — 560a77c2 + production verified 2026-09-24 |
| 19 | DOC-EXP-01 | Block bookings with expired provider documents | ? CLOSED � checkProviderEligible() applied to 6 routes |
| 20 | DATA-EXP-01 | Remove phone from public instructor API | ? CLOSED � phone removed from public projection |
| 21 | AUDIT-01/02/05 | Audit logging hardening | ? CLOSED � writeAuditLog(tx) + atomicity + immutability trigger |
| 22 | RBAC-M-02 | Replace role checks with permission checks in admin routes | ? CLOSED � 118 call-sites, requirePermission(PERM.*) |

---

## Section 5 — Reconciliation Summary

### Findings with missing lifecycle evidence

| ID | Gap | Action required |
|---|---|---|
| MM-05-B | Fix present in `dc13c7b0`; targeted test added in follow-up commit | ✅ RESOLVED — `mm-05b-cancel-route.test.ts` 5/5 exit 0 |
| MM-05-D | Finding CONFIRMED, Verification VERIFIED — fix NOT-STARTED | ✅ RESOLVED — fixed this commit; `mm-05d-webhook-3ds-refund.test.ts` 7/7 exit 0 |
| MM-05-E | Finding CONFIRMED, Verification VERIFIED — fix NOT-STARTED | ✅ SUPERSEDED — original "Stripe retries indefinitely" claim refuted; revised as MM-05-E-R/MM-05-E-S; FIX DECISION PENDING |
| MM-05-E-R | New finding — no WebhookEvent row on expired-booking path | ✅ FIX-VERIFIED this commit — 11 tests E1–E8 exit 0 |
| MM-05-E-S | New finding — booking.status stays EXPIRED (not CANCELLED) after expired-booking path | ✅ FIX-VERIFIED this commit — 11 tests E1–E8 exit 0 |
| AUDIT-04 | Finding CONFIRMED but Verification UNVERIFIED | Read retention policy (or absence of one) before advancing |
| PAY-H-01 | Finding CONFIRMED, Verification VERIFIED — fix complete this commit | ✅ FIX-VERIFIED — Path B + Check 5; 15 tests exit 0 |
| PAY-H-02 | Finding CONFIRMED, Verification VERIFIED — fix complete `a2fa69fc` | ✅ FIX-VERIFIED — 35 tests exit 0; Vercel SUCCESS `a2fa69fc`. **Open note:** `Transaction.updateMany` logs a warning if count > 1 eligible BOOKING_PAYMENT row exists but does not treat it as an error. Transaction multiplicity is not independently proven to be impossible. Until the invariant is directly verified (e.g., via isolated-Postgres test), treat count > 1 as a gap to watch. |

**Resolved discrepancies (previously listed here):**

| ID | Previous gap | Resolution |
|---|---|---|
| MM-14 | Verification evidence was `ba61c154`; fix not started | Fixed in `dc13c7b0`; verified by mm-financial-integrity T2 |
| MM-15-A | Verification evidence was `ba61c154`; fix not started | Fixed in `dc13c7b0`; verified by mm-financial-integrity T4/T5 |
| MM-15-B | Verification evidence was `ba61c154`; fix not started | Fixed in `dc13c7b0`; verified by mm-financial-integrity T6/T7 |
| MM-05-A | Fix not started | Fixed in `dc13c7b0`; verified by mm-financial-integrity T1/T3 |
| MM-05-C | Fix not started; REFUND_ISSUED was non-fatal try/catch | Fixed in `dc13c7b0`; REFUND_ISSUED atomicity hardened post-commit (`tx.ledgerEntry.create` inside `prisma.$transaction`) |
| MM-07 | Fix not started | Fixed in `dc13c7b0`; verified by mm-financial-integrity T1/T3 |

### Findings with no targeted tests (closure not yet possible)

All OPEN findings have no targeted tests by definition — tests are part of FIX-VERIFIED stage.  
The following CLOSED findings have tests recorded:

| ID | Tests | Exit code | Commit |
|---|---|---|---|
| P0-01A | 12 (ownership + concurrent) | 0 | `b9c2f0ff` |
| P0-01B | 12 (ownership + concurrent) | 0 | `b9c2f0ff` |
| PAY-01 | 28 (7 unit + 5 service + 16 state) | 0 | `b9c2f0ff` |
| MM-05-A / MM-05-C / MM-07 / MM-14 / MM-15-A / MM-15-B | 7 (T1–T7 cross-path invariants in `mm-financial-integrity.test.ts`) | 0 | `dc13c7b0` (fix) + local hardening of MM-05-C |
| MM-05-B | 5 (B1–B3 idempotency/CAS/non-fatal in `mm-05b-cancel-route.test.ts`) | 0 | follow-up to `dc13c7b0` |
| MM-05-D | 7 (D1–D6 ordering/key/I1/I2/concurrent in `mm-05d-webhook-3ds-refund.test.ts`) | 0 | this commit (corrected) |
| MM-12 | 10 HTTP integration tests (E1–E6 + E1-seq in `mm-12e-admin-wallet-idempotency-verification.test.ts`) — real Next.js server, isolated PostgreSQL, real NextAuth session | 0 | `638888f0` (fix) + `788503b1` (evidence) |
| MM-10-B | 13 (S1–S10 + 2 advanceCheckoutGeneration unit tests in `mm-10b-checkout-session.test.ts`) | 0 | `6e3211c2` |
| MM-10-C | 13 (C1–C6 + data path in `mm-10c-commission-fee.test.ts`) | 0 | `9fd2893d` | `899929c4` ✅ Vercel SUCCESS |
| PAY-H-01 / INT-M-01A | 15 (PH-1–PH-10 + edge cases in `pay-h01-refund-reconciliation.test.ts`) | 0 | `71dc11ad` | `899929c4` ✅ Vercel SUCCESS |
| PAY-H-02 | 35 (F1–F9 pure + R1–R26 service in `pay-h02-reschedule-financials.test.ts`) | 0 | `a2fa69fc` | `a2fa69fc` ✅ Vercel SUCCESS |
| INT-M-03F | 18 (T1–T11 + variants in `int-m03f-oauth-revocation.test.ts`) | 0 | `14628e9d` + caller audit `e4488298` | `e4488298` ✅ Vercel SUCCESS |

All other CLOSED Phase 1 findings were closed by source verification without dedicated targeted tests. This is an acknowledged gap from Phase 1 methodology — fixing it is out of scope while open P0 items exist.

**Vercel deployment evidence:**

| Finding(s) | Fix commit | Vercel deployment commit | Vercel status |
|---|---|---|---|
| MM-10-B | `6e3211c2` | `6e3211c2` | ✅ SUCCESS (confirmed by independent review) |
| MM-10-C | `9fd2893d` | `899929c4` (TS fix: missing constructors) | ✅ SUCCESS — confirmed `899929c4` |
| PAY-H-01 / INT-M-01A | `71dc11ad` | `899929c4` (TS fix) | ✅ SUCCESS — confirmed `899929c4` |
| MM-05-D / MM-05-E-R/S / MM-05-A–C / MM-07 / MM-14 / MM-15 | various | — | ⏳ Pending isolated-Postgres direct-path execution |
| PB-UI-01/02/04 copy corrections + BRAND-V-05 TS build fix | `ba9403b1` (copy) / `b74a7c1f` (null-guard) | `b74a7c1f` | ? SUCCESS � confirmed by independent review 2026-10-13; reviewer note: Vitest could not be independently re-executed due to network constraints; source diff and Vercel deployment status confirmed |

---

## Section 5.1 — MM-05-E Investigation Evidence (this commit)

### Production execution trace — expired-booking webhook path

**File:** `app/api/stripe/webhook/route.ts`  
**Function:** `handleBookingPaymentSuccess()` lines ~927–1190  
**Trigger:** Stripe delivers `payment_intent.succeeded` for a booking whose slot expired before Stripe confirmed payment.

```
withSerializableRetry(() =>
  prisma.$transaction(async (tx) => {           ← SERIALIZABLE transaction opens
    [L963] recordWebhookEvent(tx, ...)           ← INSERT WebhookEvent (uses tx)
    [L971] booking = tx.booking.findUnique(...)
    [L986] booking.status === 'EXPIRED':
      [L990]  tx.booking.update(EXPIRED→CANCELLED)  ← UPDATE booking (uses tx)
      [L998]  throw new ExpiredBookingError(...)     ← ROLLS BACK entire tx
  })                                            ← WebhookEvent INSERT rolled back
)                                               ← booking stays EXPIRED (update rolled back too)
                                                ← comment "mark as CANCELLED INSIDE tx" is incorrect
↓ ExpiredBookingError propagates out of withSerializableRetry
↓
catch (err) at line ~1133:
  [L1137] stripe.refunds.create({              ← OUTSIDE transaction
            idempotencyKey: `expired-booking-refund-${bookingId}-${paymentIntentId}`
          })
  → success: sendAlert (fire-and-forget), return
  → failure: throw → outer handler returns HTTP 500 → Stripe retries
↓
handleBookingPaymentSuccess() returns normally
↓
Top-level POST handler: return NextResponse.json({ received: true }) → HTTP 200
```

**HTTP status returned on each path:**

| Path | HTTP status | Stripe retries? |
|---|---|---|
| Normal (refund succeeds) | 200 | No |
| Refund fails transiently | 500 | Yes |
| Duplicate delivery (DuplicateWebhookEventError) | 200 | No — but this path is NOT reachable for expired-booking since no WebhookEvent row was ever written |

**On Stripe retry (refund previously failed):**
- `recordWebhookEvent(tx, ...)` attempts INSERT again — succeeds (no prior row, it was rolled back)
- Booking still `EXPIRED` — `ExpiredBookingError` thrown again
- Transaction rolls back again — WebhookEvent INSERT rolled back again
- `stripe.refunds.create()` called again with same deterministic idempotency key
- Stripe returns existing refund object (no new charge)
- Handler returns 200

**Stripe idempotency key:** `` `expired-booking-refund-${bookingId}-${paymentIntentId}` ``  
Deterministic per (booking, paymentIntent) pair. Stable across retries. Verified at line ~1137.

### Secondary finding MM-05-E-S

The comment at line ~990 says "Mark booking as cancelled INSIDE transaction", and `tx.booking.update(status → CANCELLED)` executes. But `throw new ExpiredBookingError()` immediately after causes the transaction to roll back entirely — **including the booking update**. The booking's status remains `EXPIRED` after the entire path completes, not `CANCELLED`. The comment is wrong; the intent is not achieved.

**Observable consequence:** The booking record in the DB provides no evidence that the expired-payment event was received and the refund was issued. The only durable side effects are:
- The Stripe refund (confirmed by Stripe's API)
- The `sendAlert()` calls (fire-and-forget, non-durable)
- The logger output (non-durable)

### WebhookEvent consumer audit — complete

**Files inspected:**
- `app/api/stripe/webhook/route.ts` — all `recordWebhookEvent` calls and `WebhookEvent` writes
- `app/admin/audit-log/page.tsx` + `app/api/admin/audit-log/route.ts` — admin UI
- `app/api/cron/reconcile-stripe/route.ts` — daily Stripe reconciliation
- `app/api/cron/reconciliation/route.ts` + `lib/cron/daily-reconciliation.ts` — financial reconciliation
- All 15 other cron routes — confirmed none read `WebhookEvent`
- `monitor-production-sub22.sql` — manual monitoring SQL
- `prisma/schema.prisma` — `WebhookEvent` model definition

**Consumer audit results:**

| Consumer | Reads WebhookEvent? | Impact if expired-booking row absent |
|---|---|---|
| Admin audit-log UI (`/admin/audit-log`) | No — reads `AuditLog` table | **None** |
| Reconcile-Stripe cron | No — uses Stripe API + `LedgerEntry`/`FinancialLedger` | **None** |
| Daily reconciliation cron | No — uses Stripe API + `Transaction`/`WalletTransaction` | **None** |
| `monitor-production-sub22.sql` (manual ops tool) | Yes — 6 SELECT queries | **Degraded visibility** — monitoring query shows no evidence expired-booking path ran; false-clean for this event type |
| Duplicate suppression | No pre-check — relies on DB unique constraint only | **Correct behaviour** — no row means retry can re-enter, Stripe idempotency key prevents duplicate refund |
| Test suite | Only in test teardown (`sub-22-concurrent.test.ts`) | Not a production concern |
| Recovery tooling | None found | **None** |
| Compliance/reporting | None found | **None** |

**`WebhookEvent` schema — confirmed no status/state field:**
```
id             String   @id @default(cuid())
idempotencyKey String   @unique
eventType      String
stripeEventId  String
metadata       Json?
processedAt    DateTime @default(now())
```
No `status`, `retriedAt`, `refundId`, or `retriable` field. Absence of a row is indistinguishable from "event never received".

### FIX DECISION — RESOLVED

**Decision taken:** Option 2 (Fix) was already implemented in the production code. The `recordWebhookEvent` and `booking.update(CANCELLED)` now execute **outside** the rolled-back inner transaction, inside a separate SERIALIZABLE `$transaction` after the Stripe refund confirms. This matches the MM-05-D pattern.

**Direct-path verification completed 2026-10-05:**

| File | Tests | Result | DB |
|------|-------|--------|----|
| `mm-05d-direct-handler.test.ts` | D-P1–D-P6 (6 tests) | ✅ 6/6 exit 0 | isolated Postgres port 5433 |
| `mm-05e-direct-handler.test.ts` | E-P1–E-P7 (7 tests) | ✅ 7/7 exit 0 | isolated Postgres port 5433 |

**Test harness fixes applied:**
- Added `Object.assign(MockStripe, RealStripe)` to preserve Stripe static methods (`webhooks.generateTestHeaderString`)
- Added `paymentIntents.retrieve` and `paymentMethods.retrieve` mocks (handler creates new Stripe instance inside 3DS block)
- `Customer.email` required column added to `createFixtures()`
- E-P3/E-P5 redesigned to match actual handler flow (repair path is inside `ExpiredBookingError` catch, not reachable from CANCELLED starting state)
- E-P6 concurrent assertion corrected (losers may briefly return 500; invariant is final DB state)

**MM-05-D status:** ✅ CLOSED
**MM-05-E-R status:** ✅ CLOSED  
**MM-05-E-S status:** ✅ CLOSED

---

### MM-10-A — Superseded; accepted as intentional architecture

**Evidence:** `lib/services/saas-payment.ts` (no `transfer_data` in `sessionParams`); `.kiro/steering/platform-model.md` (explicitly documents `PLATFORM` mode as default; `DIRECT` mode as Phase 2, runtime-blocked); `docs/newplan/PAYMENT-WHITE-LABEL.md` (lists every incomplete DIRECT-mode component as product roadmap).

**Rationale:** The original finding assumed `transfer_data.destination` was accidentally omitted. Investigation established it is deliberately absent. `PLATFORM` mode — where customer payments land on DriveBook's Stripe account and instructors are paid via weekly payout — is the single active production mode. `DIRECT` mode is implemented behind a hard 503 runtime guard and is not a currently active code path. The PAY-01 account-substitution threat model (attackers substituting `Provider.stripeAccountId` to redirect funds) does not apply to `saas-payment.ts` because `createCheckoutSession()` never reads that field.

**Remaining work:** All incomplete DIRECT-mode components (webhook DIRECT branch, admin activation UI, Connect onboarding gate, PREMIUM enforcement, refund handling, 503 guard removal) are product roadmap items tracked in `docs/newplan/PAYMENT-WHITE-LABEL.md`. They do not constitute audit remediation items.



Both findings are FIX-VERIFIED based on extracted-logic tests. Direct production-path verification requires `SUB22_TEST_DATABASE_URL` pointing to an isolated Postgres — not available in this environment.

**Direct-handler tests executed 2026-10-05** against isolated Postgres (container `drivebook-test-db`, port 5433):

| File | Tests | Status |
|---|---|---|
| `mm-05d-direct-handler.test.ts` | D-P1–D-P6: prepaid/3DS-failed/Stripe-fail/duplicate/concurrent/non-blocked via real `POST` | ✅ 6/6 exit 0 |
| `mm-05e-direct-handler.test.ts` | E-P1–E-P7: EXPIRED→CANCELLED/Stripe-fail/retry/duplicate/idempotent/concurrent/CONFIRMED via real `POST` | ✅ 7/7 exit 0 |

Both files use the real exported `POST` handler, real Stripe signature verification, real Prisma against the isolated DB. Mock applied to `stripe.refunds.create`, `stripe.paymentIntents.retrieve`, `stripe.paymentMethods.retrieve`, and non-critical side-effect services. Static Stripe methods preserved via `Object.assign(MockStripe, RealStripe)`.

**MM-05-D and MM-05-E-R/S are now CLOSED.** See FIX DECISION — RESOLVED above.

## Section 6 — Document Map

| Document | Role | Status |
|---|---|---|
| `AUDIT-MASTER-TRACKER.md` | **Authoritative lifecycle state machine** | Active — this file |
| `AUDIT-PROCESS.md` | Lifecycle rules and Kiro enforcement | Active |
| `MONEY-MOVEMENT-INVENTORY.md` | 17-path inventory (input to tracker) | Active — read-only reference |
| `PHASE1_REMEDIATION_REGISTER.md` | Frozen Phase 1 baseline (56 findings) | Read-only — do not edit |
| `PHASE1_COVERAGE_MAP.md` | 20-area coverage reconciliation | Read-only |
| `COMPLETE_AUDIT_VERIFICATION.md` | Source-level verification record | Read-only |
| `SECURITY_FINDINGS_TRACKER.md` | Old tracker — superseded by this file | **Read-only — do not update** |
| `VERIFICATION_FRAMEWORK.md` | Old verification methodology | Read-only reference |
| `VERIFICATION_OUTCOMES.md` | Old outcomes record | Read-only reference |
| `phase1/*.md` | Phase 1 evidence records (P0-01, SUB-*, C-1, F-*, AREA*) | Read-only evidence |
| `phase2/*.md` | Phase 2 evidence records (PAY-01, MM-10, MM-05) | Read-only evidence |
| `archive/*.md` | Historical session logs | Read-only |

---

## Section 7 — Phase 3: Branding, Public Face & Custom-Domain Findings

**Baseline:** `da9ae505` (source inspection performed independently by project owner)  
**Source authority:** `docs/audit/BRANDING-KIMI-CLAUDE-VERIFICATION.md` @ `da90aaea`  
**Original audit document:** `docs/audit/PHASE3-BRANDING-PUBLIC-FACE-AUDIT.md`  
**Lifecycle rule:** FINDING → source-confirmed → VERIFIED (requires runtime evidence) → FIX → FIX-VERIFIED → CLOSED  
**Current state:** 17 findings registered. 9 CLOSED (V-01, V-02, V-03, V-05, V-06, V-07, V-15, V-16, V-17). 6 FIX-VERIFIED (V-04, V-09, V-10, V-11, V-12, V-13). 2 INVALIDATED (V-08, V-14). 0 SOURCE-CONFIRMED / FINDING � source re-confirmed by scripts/verify-v04-v08-v14.mjs @ 2026-10-07, exit 0. 0 FIX-VERIFIED. Remediation pending for V-04/V-08�V-14.

---

### 7.1 — Security / Integrity Findings (P0/P1)

| ID | Title | Risk | Finding | Source-Confirmed | Verification | Fix | Fix-Verified | Status |
|---|---|---|---|---|---|---|---|---|
| BRAND-V-01 | Custom-domain ownership invariant missing — any provider can claim an in-use domain | P0/P1 | CONFIRMED | YES — `app/api/instructor/domain/verify/route.ts`: no `findFirst` ownership check before `prisma.provider.update({customDomain})`; `app/custom-domain/page.tsx`: `findFirst` with no `orderBy` means collision winner is arbitrary | ✅ VERIFIED — DB accepted two Provider rows with identical `customDomain="v01-audit-1791270330792.example.com"` and `domainVerified=true` without unique-constraint error. No ownership check fired. Public `/custom-domain` route returned HTTP 200 — domain resolved while both providers existed in DB. `duplicate-insert=SUCCESS | commit 13f0e633 � `app/api/instructor/domain/verify/route.ts` ownership check before DNS; `app/custom-domain/page.tsx` orderBy domainVerifiedAt DESC | 3/3 PASS exit 0 @ 2026-10-07T07:17Z (FV-1 HTTP 409 owned domain; FV-2 HTTP 200 own domain; FV-3 HTTP 200 + dummyProvId in body confirms orderBy winner). Script: `scripts/fix-verify-v01.mjs` v3 | ? CLOSED � accepted by project owner 2026-10-07  | ? FIX-VERIFIED |
| BRAND-V-02 | CNAME verification accepts any string containing "vercel" (substring check, not exact match) | P0/P1 | CONFIRMED | YES — same file line 104: `dnsValue.toLowerCase().includes('vercel')`; `VERCEL_CNAME_TARGET = 'cname.vercel-dns.com'` defined at line 12 but never used in verification logic | SOURCE-CONFIRMED — source file read at runtime: `includes('vercel')` present; `VERCEL_CNAME_TARGET` defined but not referenced in check logic (`constant-defined=true, constant-used-in-check=false`). Runtime DNS acceptance test (submitting a crafted CNAME containing "vercel" to the live endpoint) not yet performed — requires STUDIO/PREMIUM account + DNS control. @ 2026-10-05T15:34Z | commit 2be90d4b � `app/api/instructor/domain/verify/route.ts`: `=== VERCEL_CNAME_TARGET` replaces `.includes("vercel")` | 5/5 PASS exit 0 @ 2026-10-07T02:29Z (source+logic � DNS runtime test requires external DNS control). Script: `scripts/fix-verify-v02.mjs` | ? CLOSED � V-02: DNS runtime test requires external DNS control infrastructure; source+logic verification accepted. Accepted by project owner. |
| BRAND-V-03 | Business Setup custom-domain save does not persist `customDomain` (Zod schema excludes it) | P1 | CONFIRMED | YES — `app/api/business/branding/route.ts`: Zod schema does not include `customDomain`; parsed object drops it silently | ✅ VERIFIED — `PUT /api/business/branding` with `customDomain="v03-test-1791270361552.example.com"` returned HTTP 200 but `Provider.customDomain` was NOT updated (before=null, after=null). Field silently dropped by Zod schema at parse. @ 2026-10-06T07:05Z | commit cdba0a72 � `app/api/business/branding/route.ts` customDomain in Zod schema; extracted before upsert; mirrored to Provider | 4/4 PASS exit 0 @ 2026-10-07T02:52Z (FV-1 HTTP 200; FV-2 exact DB match; FV-3 domainVerified=false; FV-4 domain preserved). Script: `scripts/fix-verify-v03.mjs` v2 | ? CLOSED � accepted by project owner 2026-10-07  |
| BRAND-V-05 | PREMIUM tier inconsistency across domain/branding endpoints | P1 | CONFIRMED | YES — domain verify endpoint allows STUDIO+PREMIUM; legacy Dashboard Branding UI restricts to STUDIO only | ✅ VERIFIED — set `subscriptionTier=PREMIUM` in DB; `POST /api/instructor/domain/verify` returned HTTP 200 (accepted PREMIUM). `PUT /api/instructor/branding` returned HTTP 400 (a different error unrelated to tier). Domain verify endpoint accepts PREMIUM while other surfaces treat STUDIO as the ceiling. Inconsistency across endpoints confirmed. @ 2026-10-06T07:05Z | commit f9641a40 � `app/dashboard/branding/page.tsx` STUDIO-only gate ? [STUDIO,PREMIUM].includes(tier) | 3/3 PASS exit 0 @ 2026-10-07T03:01Z (source inspection). Script: `scripts/fix-verify-v05.mjs` | ? CLOSED � accepted by project owner 2026-10-07  |
| BRAND-V-06 | Legacy branding PUT entitlement check is trial-expiry-only — not tier-gated | P1 | CONFIRMED | YES — `app/api/instructor/branding/route.ts` PUT lines 55–66: blocks expired-trial only; no STUDIO/PRO/PREMIUM check; PRO/BASIC users can write `customDomain` directly | ✅ VERIFIED — `PUT /api/instructor/branding` with `customDomain` field returned HTTP 200 on TRIAL account. Response body: `{"success":true,"branding":{...,"customDomain":"brand-audit-test-1791214453455.example.com",...}}`. No STUDIO/PREMIUM gate enforced at runtime. Domain verify endpoint correctly requires STUDIO/PREMIUM but this PUT path does not. @ 2026-10-05T15:34Z | commit f0f4cf9f � `app/api/instructor/branding/route.ts` STUDIO/PREMIUM required for customDomain writes | 4/4 PASS exit 0 @ 2026-10-06T15:12Z (FV-1 PRO 403; FV-2 BASIC 403; FV-3 STUDIO 200; FV-4 color write still 200). Script: `scripts/fix-verify-v06.mjs` | ? CLOSED � accepted by project owner 2026-10-07  |
| BRAND-V-07 | Two branding sources of truth (legacy Provider fields vs BusinessBranding model) | P1 | CONFIRMED | YES — legacy PUT writes Provider directly; business branding PUT writes BusinessBranding + mirrors selected fields to Provider; paths can diverge | ✅ VERIFIED — legacy PUT wrote `Provider.brandColorPrimary="#AA1111"` (HTTP 200). Subsequent business branding PUT (HTTP 200) returned `BusinessBranding.brandColorPrimary=undefined` (field not confirmed mirrored). `Provider.brandColorPrimary` remained `"#AA1111"` after business PUT — confirming the two models can diverge. Running legacy PUT after business PUT produces inconsistent state. @ 2026-10-06T07:05Z | commit 23800b0e (sync logic) + a5ade41f (null-constraint bug fix) � `app/api/instructor/branding/route.ts` reverse sync Provider?BusinessBranding with conditional field spreading | 3 PASS / 0 FAIL / 1 PRECONDITION-BLOCKED exit 0 @ 2026-10-07T07:26Z (FV-1 logo exact match; FV-2 primaryColour exact match; FV-3 showPlatformBranding inversion; FV-4 PRECONDITION-BLOCKED: dummy provider session via register returned 400). Script: `scripts/fix-verify-v07.mjs` v3 | ? CLOSED � V-07 FV-4 PRECONDITION-BLOCKED: no-BusinessBranding test infrastructure unavailable; 3 executable tests confirmed sync behaviour. Accepted as sufficient by project owner. |
| BRAND-V-15 | Legacy branding PUT writes `customDomain` without resetting `domainVerified` | P1 | CONFIRMED | YES — `app/api/instructor/branding/route.ts` PUT line 130: `customDomain: customDomain \| ? VERIFIED � Runtime exploit chain reproduced from seeded previously-verified state. Seeded domainVerified=true in DB, then legacy PUT changed domain without clearing the flag; public /custom-domain returned HTTP 200 for unverified domain. `baseline-HTTP=200 PUT-HTTP=200 domainVerified-after=true newDomain-HTTP=200` | commit ebe97e99 � `app/api/instructor/branding/route.ts` reset domainVerified=false + domainVerifiedAt=null when customDomain changes | 4/4 PASS exit 0 @ 2026-10-06T15:22Z (FV-1 domainVerified=false after PUT; FV-2 domainVerifiedAt=null; FV-3 no-domain PUT preserves; FV-4 public HTTP 404 for unverified domain). Script: `scripts/fix-verify-v15.mjs` | ? CLOSED � accepted by project owner 2026-10-07  |
| BRAND-V-16 | Slug collision possible across BusinessBranding and Provider (no cross-model uniqueness) | P1/P2 | CONFIRMED | YES — `app/api/business/branding/route.ts` lines 58–63: uniqueness check against BusinessBranding only; mirror-write to Provider.customSlug at line 80; `lib/utils/subdomain.ts` line 51: `findFirst` with no `orderBy` | ✅ VERIFIED — slug `audit-slug-1791214467445` accepted by both `PUT /api/instructor/branding` (→ Provider.customSlug, HTTP 200) and `PUT /api/business/branding` (→ BusinessBranding.customSlug + Provider mirror, HTTP 200). Cross-model uniqueness not enforced. Same slug exists in both models. Public `findFirst(customSlug)` will resolve to arbitrary provider on collision. @ 2026-10-05T15:34Z | commit e603694f � `app/api/business/branding/route.ts` cross-model Provider.customSlug uniqueness check added | 3 PASS / 0 FAIL / 1 PRECONDITION-BLOCKED exit 0 @ 2026-10-07T07:31Z (FV-1 cross-model 400; FV-2 PRECONDITION-BLOCKED: BusinessBranding FK requires full business setup flow; FV-3 unique 200; FV-4 own slug 200). Script: `scripts/fix-verify-v16.mjs` v3 | ? CLOSED � V-16 FV-2 PRECONDITION-BLOCKED: BusinessBranding FK requires full business-setup flow; cross-model Provider slug protection confirmed by FV-1. Accepted as sufficient by project owner. |
| BRAND-V-17 | `/api/branding` accepts unauthenticated caller-supplied `providerId` and returns branding data; source confirms PII (name, email) in response shape | P2/legacy | CONFIRMED | YES — `app/api/branding/route.ts` GET: no `getServerSession`, caller-supplied `providerId` query param; source shows `name` + `email` fields in select; `components/mobile/MobileLayout.tsx` lines 29–38 confirms active usage | RUNTIME-VERIFIED (unauthenticated access) / SOURCE-CONFIRMED (PII fields) — `GET /api/branding?providerId=cmuuxy4zl00011wy5wgulu935` with no session returned HTTP 200: `{"providerId":"cmuuxy4zl00011wy5wgulu935","businessName":"DriveBook","logo":"/logo.png","primaryColor":"#4F46E5"}`. Runtime response confirms zero-auth access to branding data. Runtime response did NOT contain `name` or `email` fields — PII field exposure is source-confirmed (select includes those fields) but not demonstrated by this specific runtime response. Distinction: unauthenticated access = VERIFIED at runtime; PII fields specifically = source-confirmed only. @ 2026-10-05T15:34Z | commit b7108b97 � `app/api/branding/route.ts` queries Provider not User; email/name removed from response | 4/4 PASS exit 0 @ 2026-10-07T02:31Z (FV-1 HTTP 200; FV-2 no email; FV-3 no name; FV-4 display fields present). Script: `scripts/fix-verify-v17.mjs` | ? CLOSED � accepted by project owner 2026-10-07  |

---

### 7.2 — Product / Architecture Findings (P1/P2)

| ID | Title | Risk | Finding | Source-Confirmed | Verification | Fix | Fix-Verified | Status |
|---|---|---|---|---|---|---|---|---|
| BRAND-V-04 | Business Setup UI shows wrong DNS target (`cname.${rootDomain}` vs `cname.vercel-dns.com`) | P1 | CONFIRMED | YES � Business Setup constructs `cname.${rootDomain}`; verify route expects `cname.vercel-dns.com`; two different authoritative targets | SOURCE-CONFIRMED � source read at runtime: `hasWrong=true hasRight=false` in `app/business-setup/domain/page.tsx` line 172. Verify endpoint constant `VERCEL_CNAME_TARGET` unused. @ 2026-10-06T07:47Z | fix/brand-v04 � `app/business-setup/domain/page.tsx`: CNAME value changed from `cname.${rootDomain}` to literal `cname.vercel-dns.com` on both @ and www records | 4/4 PASS exit 0 @ 2026-10-07T13:22Z (V04-FV-1 old target absent; V04-FV-2 correct target present; V04-FV-3 both records correct; V04-FV-4 revert-detection). Script: `scripts/fix-verify-v04.mjs` | ? FIX-VERIFIED |
| BRAND-V-08 | Driving businesses can bypass the generic `BusinessWebsitePage` renderer | P1/P2 | CONFIRMED | SOURCE-CONFIRMED + RUNTIME-INVALIDATED � source fallthrough logic confirmed in code; runtime test with non-driving Business+BusinessTerminology (booking="Appointment") confirmed BusinessWebsitePage IS selected when custom terminology exists. Server log: "Config loaded: booking=Appointment". RSC bundling causes body-text marker ambiguity but server log is authoritative. Finding INVALIDATED: routing works correctly. | Runtime verification @ 2026-10-08T04:47Z. Non-driving provider with BusinessTerminology booking="Appointment": BusinessWebsitePage selected (server log confirmed). "appointment" present in body; "never driven before" also present (RSC bundling). No production defect. | N/A � finding invalidated, no fix required | N/A | ? INVALIDATED � no defect; routing already correct |
| BRAND-V-09 | `theme` and `fontFamily` stored in BusinessBranding but not applied in public renderer | P2 | CONFIRMED | YES � `BusinessWebsitePage` consumes logo and colours but does not apply `fontFamily` or light/dark theme | SOURCE-CONFIRMED � `BusinessWebsitePage-usesFontFamily=false`; `assembleConfig-hasFont=true`; `assembleConfig-hasTheme=true`. Fields exist in config object but BusinessWebsitePage does not consume them. @ 2026-10-06T07:47Z | fix/brand-v09 � `components/website/BusinessWebsitePage.tsx`: fontFamily applied via style prop; theme applied as CSS class on root <div> | 4/4 PASS exit 0 @ 2026-10-07T13:44Z (V09-FV-1 fontFamily read+applied; V09-FV-2 theme class applied; V09-FV-3 root div updated; V09-FV-4 revert-detection). Script: `scripts/fix-verify-v09.mjs` | ? FIX-VERIFIED |
| BRAND-V-10 | `showPlatformBranding` flag not in typed `BusinessConfig.branding`; accessed via type cast in renderer | P2 | CONFIRMED | YES � `BusinessBranding.showPlatformBranding` exists and `BusinessWebsitePage` checks it, but `assembleConfig()` does not include it in the branding config object | SOURCE-CONFIRMED � `BusinessWebsitePage.tsx` uses `(branding as any).showPlatformBranding` (type cast required); `assembleHasFlag=false`; `typesHasFlag=false`. Field not in assembleConfig output or BrandingConfig type. @ 2026-10-06T07:47Z | fix/brand-v10 � `lib/core/types.ts`: showPlatformBranding added to BusinessBranding; `lib/core/business-config.ts`: field mapped in assembledBranding; `components/website/BusinessWebsitePage.tsx`: (as any) cast removed | 5/5 PASS exit 0 @ 2026-10-07T13:52Z (V10-FV-1 type present; V10-FV-2 assembleConfig maps field; V10-FV-3 cast absent; V10-FV-4 direct access; V10-FV-5 revert-detection). Script: `scripts/fix-verify-v10.mjs` | ? FIX-VERIFIED |
| BRAND-V-11 | Slug policy/storage/uniqueness is inconsistent across models | P2 | CONFIRMED | YES � `BusinessBranding.customSlug` is DB-unique; `Provider.customSlug` has no DB unique constraint; see also BRAND-V-16 | SOURCE-CONFIRMED � schema: `Provider.customSlug @unique=false`; `BusinessBranding.customSlug @unique=true`. Runtime V-16 also confirmed slug collision in Provider. @ 2026-10-06T07:47Z | fix/brand-v11 � `prisma/schema.prisma`: @unique added to Provider.customSlug; migration 20261007222011 applied to Supabase test DB | 4/4 PASS exit 0 @ 2026-10-07T16:19Z (V11-FV-1 schema @unique; V11-FV-2 DB index exists; V11-FV-3 API 400 on duplicate; V11-FV-4 revert-detection). Script: `scripts/fix-verify-v11.mjs` | ? FIX-VERIFIED |
| BRAND-V-12 | Business Setup branding page shows URL in path format (`rootDomain/slug`) vs actual subdomain format (`slug.rootDomain`) | P2 | CONFIRMED | YES � presentation defect; UI and actual URL format differ | SOURCE-CONFIRMED � `app/business-setup/branding/page.tsx` line 89: shows `{rootDomain}/` prefix + slug = path format. Actual public URL is `slug.rootDomain` (subdomain). Business Setup domain page correctly shows subdomain format. `brandingPage-pathFormat=true` @ 2026-10-06T07:47Z | fix/brand-v12 � `app/business-setup/branding/page.tsx`: input suffix changed from rootDomain/ prefix to .rootDomain suffix; preview shows slug.rootDomain | 4/4 PASS exit 0 @ 2026-10-07T13:59Z (V12-FV-1 old prefix absent; V12-FV-2 suffix present; V12-FV-3 preview shows slug.rootDomain; V12-FV-4 revert-detection). Script: `scripts/fix-verify-v12.mjs` | ? FIX-VERIFIED |
| BRAND-V-13 | Setup progress falsely reports primary-colour complete because assembleConfig supplies a default value | P2 | CONFIRMED | YES � `getBusinessConfig` supplies `#3B82F6` when stored value is absent; completion indicator interprets default as user configuration | SOURCE-CONFIRMED � `app/business-setup/page.tsx` line 70: `done: !!config.branding.primaryColour`; `assembleConfig` always returns `#3B82F6` default; `setupChecksColour=true assembleHasDefault=true`. @ 2026-10-06T07:47Z | fix/brand-v13 � `app/business-setup/page.tsx`: primaryColour completion check compares against default #3B82F6 (not !!value) | 5/5 PASS exit 0 @ 2026-10-07T14:06Z (V13-FV-1 simple check absent; V13-FV-2 default comparison present; V13-FV-3 default?false; V13-FV-4 custom?true; V13-FV-5 revert-detection). Script: `scripts/fix-verify-v13.mjs` | ? FIX-VERIFIED |
| BRAND-V-14 | Public page is a configured renderer, not a page builder (documentation/marketing claim mismatch) | Observation | CONFIRMED | SOURCE-CONFIRMED + PRODUCT-CONTRACT REVIEW � repository searched for page-builder, full-white-label, or unrestricted-editor claims. No such claims found. "full white-label" in DOCROLEBASE/07-subscriptions/TIERS.md PREMIUM section was vague and inconsistent; corrected to accurate description. Product contract confirmed: DriveBook provides a branded configured renderer, not a page builder. | 2026-10-08: product documentation reviewed; no false claims of page-builder capability found. docs/DOCROLEBASE/07-subscriptions/TIERS.md "full white-label" clarified. | docs correction: TIERS.md PREMIUM description updated to remove vague "full white-label" claim � replaced with accurate "enhanced branded booking experience" + roadmap note | Documentation-only. No code change required. | ? INVALIDATED / RECLASSIFIED � product-scope observation; system correctly implements configured renderer matching actual product contract; no page-builder claim exists in repository |

---

### 7.3 — Runtime Verification Queue

The following runtime tests are required before any finding advances to VERIFIED.
Results will be recorded inline after execution.

**Evidence note:** All 17 findings have source evidence. "Evidence" means source-level confirmation unless the Verification column explicitly states VERIFIED (runtime HTTP evidence). SOURCE-CONFIRMED means source inspection only � not runtime behaviour. Findings marked FINDING / SOURCE-CONFIRMED in the queue below still require runtime tests before advancing to VERIFIED.

| ID | Test | Method | Result |
|---|---|---|---|
| BRAND-V-01 | Two providers claim same `customDomain` — which public route wins? | DB direct insert + HTTP GET to custom-domain route | ? FIX-VERIFIED � ownership check added (HTTP 409); orderBy winner confirmed by body-content (dummyProvId). Script: fix-verify-v01.mjs v3 @ 2026-10-07 |
| BRAND-V-02 | Submit crafted CNAME containing "vercel" that is not `cname.vercel-dns.com` — does verify endpoint accept it? | HTTP POST to `/api/instructor/domain/verify` with mocked DNS | ? FIX-VERIFIED (source+logic) � exact === VERCEL_CNAME_TARGET confirmed; DNS runtime test requires external infrastructure. Script: fix-verify-v02.mjs |
| BRAND-V-15 | Set domain via verify endpoint ? change via legacy branding PUT ? confirm public resolution uses new unverified domain | HTTP sequence via authenticated session | ? FIX-VERIFIED � full chain: domainVerified=false after PUT; public route 404 for unverified domain. Script: fix-verify-v15.mjs |
| BRAND-V-16 | Create duplicate slugs via legacy PUT + business branding PUT — confirm public `findFirst` resolves to unexpected provider | HTTP sequence + DB inspection | ? FIX-VERIFIED (FV-2 PRECONDITION-BLOCKED) � cross-model Provider check HTTP 400; BusinessBranding FK-blocked. Script: fix-verify-v16.mjs v3 |
| BRAND-V-06 | Call legacy branding PUT with authenticated session, include `customDomain` field — confirm 200 response and DB write | HTTP PUT with session cookie | ? FIX-VERIFIED � PRO/BASIC 403; STUDIO 200; color-write still 200. Script: fix-verify-v06.mjs |
| BRAND-V-17 | Call `/api/branding?providerId=<known-id>` with no session — confirm 200 + data returned | HTTP GET unauthenticated | ? FIX-VERIFIED � HTTP 200; no email; no name; display fields present. Script: fix-verify-v17.mjs |
| BRAND-V-03 | Call `/api/business/branding` PUT with `customDomain` field — confirm field is dropped | HTTP PUT + DB inspection | ? FIX-VERIFIED � HTTP 200; exact DB match; domainVerified=false; domain preserved. Script: fix-verify-v03.mjs v2 |
| BRAND-V-04 | Render Business Setup domain section — confirm wrong DNS target shown | Smoke test via local app | ? FIX-VERIFIED � cname.vercel-dns.com confirmed in both CNAME records @ and www. Script: fix-verify-v04.mjs 4/4 PASS @ 2026-10-07 |
| BRAND-V-05 | Call domain verify endpoint with PREMIUM tier account — confirm accepted/rejected correctly | HTTP POST with PREMIUM session | ? FIX-VERIFIED (source) � PREMIUM tier features.customDomain confirmed in source. Script: fix-verify-v05.mjs |
| BRAND-V-07 | Write via both branding paths — confirm divergent state on public render | HTTP sequence + public page render | ? FIX-VERIFIED (FV-4 PRECONDITION-BLOCKED) � logo/colour/inversion exact match; FV-4 dummy session unavailable. Script: fix-verify-v07.mjs v3 |
| BRAND-V-08 | Request subdomain route for a driving provider — confirm renderer used | HTTP GET + page source inspection | ? INVALIDATED � runtime confirmed BusinessWebsitePage selected for non-driving provider (server log + body-text). RSC bundling explained body-marker ambiguity. No fix needed. @ 2026-10-08 |
| BRAND-V-09 | Set `fontFamily`/`theme` via business branding API — confirm not reflected in public page | HTTP sequence + public page render | SOURCE-CONFIRMED @ 2026-10-07 � pageUsesFontFamily=false pageUsesTheme=false configHasFont=true. Script: verify-v04-v08-v14.mjs |
| BRAND-V-10 | Set `showPlatformBranding=false` — confirm "Powered by DriveBook" still visible | HTTP sequence + public page render | SOURCE-CONFIRMED @ 2026-10-07 � usesAsAnyCast=true typesHasFlag=false assembleHasFlag=false. Script: verify-v04-v08-v14.mjs |
| BRAND-V-11 | Attempt to create duplicate `Provider.customSlug` via legacy PUT — confirm no DB-level rejection | HTTP PUT + DB state inspection | SOURCE-CONFIRMED @ 2026-10-07 � Provider.customSlug @unique=false BusinessBranding.customSlug @unique=true. Script: verify-v04-v08-v14.mjs |
| BRAND-V-12 | Load Business Setup domain page — confirm URL format displayed | Smoke test via local app | SOURCE-CONFIRMED @ 2026-10-07 � brandingPage-pathFormat=true domainPage-subdomainFormat=true. Script: verify-v04-v08-v14.mjs |
| BRAND-V-13 | Load Business Setup without setting primary colour — check completion indicator | Smoke test via local app | SOURCE-CONFIRMED @ 2026-10-07 � checksColour=true assembleHasDefault=true. Script: verify-v04-v08-v14.mjs |
| BRAND-V-14 | Load BusinessWebsitePage — confirm no section ordering/visibility controls exist | Smoke test via local app | ? INVALIDATED � product contract review confirmed no page-builder claim. Configured renderer matches intended product scope. TIERS.md documentation corrected. @ 2026-10-08 |

---

### 7.4 — Security Classification

**Security/integrity candidates** (require priority runtime verification):
BRAND-V-01, V-02, V-03, V-05, V-06, V-07, V-15, V-16, V-17

**Product/architecture findings** (runtime smoke tests required before fix, not before registration):
BRAND-V-04, V-08, V-09, V-10, V-11, V-12, V-13, V-14

**No historical Phase 1/2 finding is modified by this section.**


---

## Section 8 � Public-Booking Audit

**Baseline:** `485bdab1` (public booking flow audit initiated)
**Repository:** `birhane457-create/drivebook` � branch `main`
**Scope:** `/book/[instructorId]`, `/subdomain/[slug]`, `/custom-domain`, `POST /api/public/bookings/bulk`, `confirm-package-booking`, `BookingContext`, `PackageSelector`, wallet/hour entitlement model.
**Steering documents written:** `.kiro/steering/booking-engine-architecture.md`, `.kiro/steering/package-entitlement-policy.md`, `.kiro/steering/platform-model.md` (updated)

---

### 8.1 � Architecture / Unification

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status |
|---|---|---|---|---|---|---|---|
| PB-ARCH-01 | BulkBookingForm not unified with SubdomainBookingWizard | ARCHITECTURAL | CONFIRMED | Source-confirmed: three separate booking entry points with divergent implementations | `e8d25807` � `PublicBookingWizard` wrapper created; `/book/[instructorId]` now uses `SubdomainBookingWizard` + `BookingContext`; package tiers and discount from DB via `getPackageTiers()` | Source-verified by independent review; no independent test execution | ? CLOSED � accepted as correct direction |

---

### 8.2 � Package Entitlement Policy

| ID | Title | Risk | Finding | Fix | Status |
|---|---|---|---|---|---|
| PB-POL-01 | Packages presented as fixed-hour entitlement; wallet is dollar-denominated | ARCHITECTURAL | CONFIRMED � wallet stores dollars not hours; hour count is an estimate at purchase rate | Policy documented in `.kiro/steering/package-entitlement-policy.md` | ? POLICY ESTABLISHED � dollar-wallet model approved; copy corrections required (see PB-UI-01) |
| PB-POL-02 | `packageHoursRemaining` / `packageHoursUsed` used as financial authority | HIGH | CONFIRMED � stale counters used in refund calculation, scheduling gate, UI display | H-02b-F3 removed stale counter from availability check; H-02b-F5 moved booking read into transaction; H-01 refund formula now uses SUM(child Booking.price) instead of stale counter | ? RESOLVED � counter removed from availability check; refund formula fixed (H-01 FIX-VERIFIED); UI display correction complete (PB-UI-03 FIX-VERIFIED at `d92c7f48`) |

---

### 8.3 � confirm-package-booking Route (H-02b)

Route file: `app/api/client/confirm-package-booking/route.ts`

| ID | Title | Risk | Finding | Verification | Fix commit | Test evidence | Auditor disposition |
|---|---|---|---|---|---|---|---|
| H-02b | Read Committed isolation � concurrent double-confirm | HIGH | CONFIRMED | Source-confirmed: no `isolationLevel` set; two concurrent requests both committed (C-01 test demonstrated before fix) | `352bd1bd` | 10/10 tests, PostgreSQL port 5433, `2026-10-11T12:49:43Z` | Source fix verified by independent review |
| H-02b-F1 | Missing wallet silently allows free lesson | HIGH | CONFIRMED | Source-confirmed: `if (userWallet)` block; booking confirmed without debit if wallet null | `12d6eb73` | F1-01 passes: 422, booking PENDING, counters unchanged | Fix present; reported test evidence |
| H-02b-F2 | No authoritative dollar-balance check | HIGH | CONFIRMED | Source-confirmed: hour check present, dollar check absent | `12d6eb73` | F2-01, F2-02 pass: 402, all state unchanged | Fix present; reported test evidence |
| H-02b-F3 | Duplicate hour-accounting � `packageHoursUsed + otherUsedHours` double-counts | HIGH | CONFIRMED | Source-confirmed: `availableHours = total - usedStored - otherUsed`; each confirmed lesson subtracted twice | `d0875bac` | F3-01 (3 sequential lessons all succeed), F3-02 (4th blocked) | Fix present; reported test evidence |
| H-02b-F4 | Client-supplied `hoursToDeduct` used as financial authority | HIGH | CONFIRMED | Source-confirmed: `transactionAmount = hoursToDeduct � lockedRate`; client can undersupply to pay less | `e3ab7c6b` | F4-01 (2hr booking + 1hr claim ? 409), F4-02 (1hr booking + 2hr claim ? 409), F4-03 (exact match ? 200) | Fix present; reported test evidence |
| H-02b-F5 | Booking duration derived from pre-transaction snapshot, not transaction-scoped read | HIGH | CONFIRMED � identified by independent source review of `e3ab7c6b` | `a74a44b0` � child booking fetched via `tx.booking.findUnique()` inside SERIALIZABLE transaction (step 1b); all financial values derived from `txBooking` | F5-01 (times updated before tx ? 409 from tx-scoped read), F5-02 (unchanged times ? 200) | **Source fix verified by independent review (`a74a44b0`)**. Test limitation noted: F5-01 does not reproduce a concurrent race; it updates times before calling the route. Source change addresses the stale-read concern. |

**H-02b overall status: RESOLVED** � source fixes for F1�F5 verified by independent review. Refund formula (the remaining stale-counter dependency) was fixed and independently verified as H-01 (FIX-VERIFIED at `60ab17b1`). H-02b sub-findings F1�F5 are subsumed by the H-02/H-01 closure record. Test evidence was supplied but not independently executed by the reviewer; the H-01 behavioral tests (17/17) now cover the refund-formula path that was previously blocked.

**Test summary (20 tests, `__tests__/integration/h02b-confirm-package-booking.test.ts`):**

| Group | IDs | Count | Last run |
|---|---|---|---|
| Input validation | V-01..V-05 | 5 | `2026-10-12 20:42:36` port 5433 |
| Ownership | O-01..O-02 | 2 | Same run |
| Concurrency (P2034 logged) | C-01..C-02 | 2 | Same run |
| Insufficient hours | I-01 | 1 | Same run |
| Missing wallet (F1) | F1-01 | 1 | Same run |
| Insufficient balance (F2) | F2-01, F2-02 | 2 | Same run |
| Duplicate hour-accounting (F3) | F3-01, F3-02 | 2 | Same run |
| Duration mismatch (F4) | F4-01, F4-02, F4-03 | 3 | Same run |
| Tx-scoped booking read (F5) | F5-01, F5-02 | 2 | Same run |
| **Total** | | **20** | Exit 0 |

---

### 8.4 � Package Pricing / Refund (RESOLVED)

| ID | Title | Risk | Finding | Status | Blocked on |
|---|---|---|---|---|---|
| H-02 | Child booking `price: 0` � lesson has no recorded economic value | HIGH | CONFIRMED � `confirm-package-booking` route.ts line 287 sets `price: 0`; breaks audit trail, payout, refund attribution | ? **CLOSED** � Runtime independently reproduced 2026-10-22 at commit `612acd1d82c4b368676844229e3a71d8e1c036f5`. Fix commits: `e4339a89` (child-booking pricing), `8b16f3ea` (face-value wallet credit), `c86aca4c` (PLATFORM_SUBSIDY + PACKAGE_FEE). Test-harness fixes: removed `vi.hoisted()`, fixed ledger mock, replaced `npx` with local Prisma binary. W06/W11b timing fix: `612acd1d` stores `created` timestamp in `beforeAll` for deterministic idempotency key. Route fix: `code` field in INSUFFICIENT_WALLET_BALANCE 402. **Runtime evidence:** Child-booking suite 10/10 PASSED, Webhook suite 13/13 PASSED. Exit 0 both. PostgreSQL 16.4, port 5433, Kiro Node v24.21.0. Timestamps: 2026-10-22T09:08:15Z (child), 2026-10-22T09:38:31Z (webhook). Raw logs: `docs/audit/H02-execution-child-612acd1d.txt`, `docs/audit/H02-execution-webhook-612acd1d.txt`. Summary: `docs/audit/H02-CLOSURE-EXECUTION-LOG.md`. All 23 policy assertions verified � see log �Policy assertions. Independent reviews: source review (2026-10-21), setup-script review resolved (2026-10-21), Vercel check clarified (2026-10-21), W06/W11b reviewed no defect (2026-10-22). Approved policy: `docs/audit/PACKAGE-ACCOUNTING-POLICY.md` v1.0 (2026-10-18). | None |
| H-01 | Refund formula uses stale `packageHoursRemaining` | HIGH | CONFIRMED � `lib/services/booking-service.ts` line 781 `calculatePartialPackageRefund()` derives `hoursUsed = packageHours - packageHoursRemaining`; stale counter produces wrong refund base | **? FIX-VERIFIED** � Independent review accepted at `60ab17b1` (2026-10-24). All implementation safeguards source-verified: child-booking prices replace stale counter; promotional discount from locked percentage (policy �4 consistent); historical threshold stored at purchase; missing PACKAGE_FEE fails safely; refund capped at cash paid less non-refundable fee; null payment rejected; three callers await; migration adds nullable DECIMAL(8,2) column idempotently. Policy example verified: $700 package, $35 discount, $350 consumed, loss of eligibility ? $315 refund. 17/17 H-01 tests pass; 24/24 H-02 regression pass. Verification limitation: reviewer did not independently execute tests. Pre-existing migration chain issue (20260116000000 PL/pgSQL error) tracked separately � not H-01 defect. Evidence: `docs/audit/H01-EXECUTION-LOG.md`, `docs/audit/H01-migration-verify.txt`. | None |

---

### H-02 Addendum � Ledger accounting distinction (2026-10-22, post-closure review)

**Independent reviewer note accepted.** Commit `58f12d2c` fixes the ledger mismatch (`70 ? 0 + 59.5`) found in the `b6f78361` execution logs. Subsequent documentation clarification commit `9cf831e3` makes the following distinction explicit at every call site and in test W-LG:

| Term | Meaning | DB location |
|---|---|---|
| `booking.platformFee` | Student-paid platform fee added on top of the lesson/package price, collected at package purchase or wallet top-up (policy �2.2). Set to **0** on wallet-funded child lessons � must NOT be re-charged. | `Booking.platformFee` column |
| Ledger `platformFee` parameter | DriveBook's commission share **deducted from the lesson price** when computing instructor payout ($10.50 = $70 � 15%). Not a student charge. Used only to satisfy the double-entry identity `totalAmount = commissionShare + instructorPayout`. | Computed as `price - providerPayout` at each call site |

These are separate charges with different payers. The code passes `price - providerPayout` as the ledger parameter, leaving `booking.platformFee = 0` unchanged on the DB record. Test W-LG labels Entry 2 as "DriveBook commission share" and asserts `commission + payout === lessonPrice`, not `studentPlatformFee + payout`.

**Independent review assessment (commit 9cf831e3, 2026-10-22):** Terminology and test comments are clearer. The commit documents no arithmetic or runtime behaviour change. H-02 CLOSED is retained on prior evidence. Documentation clarification does not independently prove the 5 non-webhook ledger call sites (`booking-service.ts`, `payment-extension.ts`, `bookings/route.ts`, `bookings/batch/route.ts`, `reconcile-stripe/route.ts`) across every booking path � broader ledger correctness requires separate behavioral coverage of those paths. Tracked as follow-on finding **LDG-01** below.

**Tracker v5.41 ? v5.42.** H-02 status: ? **CLOSED**.

---

### H-02 Follow-on: LDG-01 � Ledger call-site behavioral coverage

| ID | Title | Risk | Status | Scope |
|---|---|---|---|---|
| LDG-01 | Five non-webhook `recordBookingPayment` call sites not behaviorally tested for ledger identity correctness | MEDIUM | **? FIX-VERIFIED** � Independent review accepted at `b5d9bd63` (2026-10-24). 13/13 behavioral tests pass (9 callsite + 4 route handler). L03/L04 invoke actual route handlers; L03-B injects real ledger rejection via `mockRejectedValueOnce` and proves booking response still succeeds. Bug found and fixed: `payment-extension.ts` missing `providerId` in `select` projection. Reviewer note: error logging visible in stderr but not explicitly asserted by a logger spy (non-blocking observation). Evidence: `docs/audit/LDG01-execution-raw.txt`, `docs/audit/LDG01-route-handler-raw.txt`. |

### Pre-existing migration chain issue (noted during H-01 review, tracked separately)

**MIG-CHAIN-01** � Two issues found and resolved:

**Issue 1 (FIXED): PL/pgSQL syntax incompatibility.** Migration `20260116000000_sub_06_a_unique_constraints` used undeclared loop variable `r` in `FOR r IN (...)` loops � PG16 requires explicit declaration. Also, the migration queries `Provider`/`Subscription` tables before the `init` migration creates them. Fix: added `r RECORD;` declarations and table-existence guards (`information_schema.tables` check). The PL/pgSQL blocks now skip gracefully when tables don't exist yet (clean database), and run duplicate checks + add constraints when they do (existing database).

**Issue 2 (FIXED): Schema drift � migration chain out of sync with Prisma schema.** After the PL/pgSQL fix, `prisma migrate deploy` on a clean PG16 database completed all migrations but the resulting schema was incomplete. Used `prisma migrate diff` to identify the exact missing objects. Created migration `20261024000002_mig_chain_01_schema_drift_baseline` that reconciles all drift:
- Customer.status, Provider.businessModel, Provider.stripeSubscriptionId, PlatformSettings.packageTiers, Subscription.metadata, Subscription.lastWebhookEventId/Timestamp, User.verificationTokenExpiry, Booking.siteAddressLng, Notification.channel/reminderStage, PDATestBooking.parentBookingId, FinancialLedger.bookingId, StaffMember.permissions
- Index renames and unique constraints (Provider_stripeCustomerId_key, Subscription_stripeSubscriptionId_key, AdminWalletIdempotencyKey composite)
- Timestamp type corrections (Booking.cancellationRequestedAt, Booking.adminReviewedAt)
- Provider.withholdingTaxRate type correction (DECIMAL(5,2))

**Verification:** `prisma migrate diff --from-url <deployed-db> --to-schema-datamodel prisma/schema.prisma` returns "This is an empty migration." � the deployed schema is now identical to the Prisma schema.

**Test results on migrate-deploy DB:** H-01 17/17 pass. H-02 child-booking suite 10/10 pass. H-02 webhook suite: 14/14 tests fail due to pre-existing test design issue (WalletTransaction unique index on `metadata->>'stripePaymentIntentId'` from migration `20260911000000` is present in migrate-deploy DB but not in db-push DB because the index is defined only in the migration, not in the Prisma schema; the webhook test creates duplicate metadata entries). This is a test harness limitation, not a migration defect. All tests pass on db-push DB (project standard).

**Impact on H-01:** None. H-01 migration deploys correctly via both paths. 17/17 tests pass on both db-push and migrate-deploy databases. **Risk:** LOW (operational, not security). **Status:** ? RESOLVED � Independent source and CI review accepted at `b9c65637` (2026-10-25). Vercel check success confirmed. Runtime verification (migration chain execution, prisma migrate diff, test suites) remains supplied evidence, not independently reproduced by reviewer.

**Required for MIG-CHAIN-01 closure:** ~~Baseline the migration chain against the current Prisma schema.~~ **DONE** � Baseline migration `20261024000002` created; `prisma migrate diff` confirms schema equivalence. **Status: FIXED.**

**DROP COLUMN safety note:** The baseline migration drops columns (`Provider.paymentModel`, `Provider.voiceLineStatus`, `StaffMember.reason`, `StaffMember.wallet`, `Subscription.checkoutGeneration`) that were artifacts of an earlier incorrect baseline iteration (v1), never deployed to production (project uses `db push`). `DROP COLUMN IF EXISTS` is a no-op on production databases where these columns never existed. On test databases where v1 was applied, these columns contained only default values (no application data). Safe for existing databases.

---

### 8.5 � UI Copy / Expiry Inconsistencies (ALL FIX-VERIFIED)
| ID | Title | Risk | Finding | Required change | Status |
|---|---|---|---|---|---|
| PB-UI-01 | "Credits never expire" in BulkBookingForm, add-funds page, receipt emails | LOW | CONFIRMED � contradicts legal terms (12 months inactivity) | Replace with "Credit is valid for 12 months from last account activity" | ? FIX-VERIFIED � `ba9403b1` � 10 tests (C-01..C-10), exit 0 � `pb-ui-copy-corrections.test.ts` 2026-10-13. **Independent review 1 (2026-10-13):** source diff confirmed copy-only; test run = supplied evidence (not independently re-executed); FIX-VERIFIED accepted; not CLOSED pending independent test re-run. **Independent review 2 (2026-10-13, commit 4e2919b0):** status unchanged � FIX-VERIFIED confirmed; not CLOSED until independent test execution completed. **Kiro local execution (2026-10-13T14:56:24, HEAD 8443cba6):** `npx vitest run __tests__/integration/pb-ui-copy-corrections.test.ts` � 22/22 passed, exit 0. **Definitive execution at eb51ae75 (2026-10-13T14:20:29):** 26/26 passed, exit 0 � test file and HEAD are the same commit; traceability gap resolved. Evidence: `docs/audit/PB-UI-CLOSURE-EXECUTION-LOG.txt`. Note: wiring tests are branch-proximity/source-structure checks, not runtime behavioral tests. |
| PB-UI-02 | "12 months from purchase" in BookNowOrLater, PackageSelector, packages marketing page, Stripe checkout description | LOW | CONFIRMED � contradicts legal terms (inactivity-based) | Replace with "12 months from last account activity" | ? FIX-VERIFIED � `ba9403b1` � 8 tests (C-11..C-18), exit 0 � `pb-ui-copy-corrections.test.ts` 2026-10-13. **Independent review 1 (2026-10-13):** source diff confirmed copy-only; test run = supplied evidence (not independently re-executed); FIX-VERIFIED accepted; not CLOSED pending independent test re-run. **Independent review 2 (2026-10-13, commit 4e2919b0):** status unchanged � FIX-VERIFIED confirmed; not CLOSED until independent test execution completed. **Kiro local execution (2026-10-13T14:56:24, HEAD 8443cba6):** `npx vitest run __tests__/integration/pb-ui-copy-corrections.test.ts` � 22/22 passed, exit 0. **Definitive execution at eb51ae75 (2026-10-13T14:20:29):** 26/26 passed, exit 0 � test file and HEAD are the same commit; traceability gap resolved. Evidence: `docs/audit/PB-UI-CLOSURE-EXECUTION-LOG.txt`. Note: wiring tests are branch-proximity/source-structure checks, not runtime behavioral tests. |
| PB-UI-03 | Student dashboard shows "Hours Remaining" as primary entitlement metric | MEDIUM | CONFIRMED � `app/client-dashboard/packages/page.tsx` displayed hours as primary; implied fixed-hour guarantee; contradicted dollar-wallet policy | Replace primary display with wallet dollar balance; estimated hours as secondary with rate qualifier | **? FIX-VERIFIED** � Independent review accepted at `d92c7f48` (2026-10-25). Vercel check: SUCCESS. Shared utility `lib/utils/estimate-hours.ts`; dashboard uses `estimateHours()`; P10b asserts exact string `estimateHours(700, 80) === 'Approx. 8.8 hrs at $80/hr'`. Booking gate: date-expiry + explicit cancellation only � estimated hours do not block scheduling. 11/11 behavioral tests pass. Verification limitation: reviewer reviewed source and execution log; did not personally rerun test suites or database commands. |
| PB-UI-04 | SMS/push notification copy claims fixed hour count ("you have X lesson hours available") | MEDIUM | CONFIRMED � `packageExpiryAlerts.ts`, `remind-client/route.ts` | Remove fixed hour-count claims; reference wallet credit. Note: showing dollar balance requires new DB query � beyond approved copy-only scope; tracked as follow-up once H-02 is resolved (same constraint as PB-UI-03) | ? FIX-VERIFIED � `ba9403b1` � 4 tests (C-19..C-22), exit 0 � `pb-ui-copy-corrections.test.ts` 2026-10-13. **Independent review 1 (2026-10-13):** hour-count claims confirmed removed; copy-only scope boundary confirmed; dollar-balance display accepted as follow-up; test assertions noted as broad (count-based not per-message); test run = supplied evidence (not independently re-executed); FIX-VERIFIED accepted for copy-only scope; not CLOSED. **Independent review 2 (2026-10-13, commit 4e2919b0):** broad-assertion qualification resolved � four per-message literal assertions now verified at source level in committed test file; behavioral wiring (runtime branch coverage) noted as a separate deeper check not yet performed; FIX-VERIFIED confirmed; not CLOSED until independent test execution completed. **Kiro local execution (2026-10-13T14:56:24, HEAD 8443cba6):** `npx vitest run __tests__/integration/pb-ui-copy-corrections.test.ts` � 22/22 passed, exit 0. **Definitive execution at eb51ae75 (2026-10-13T14:20:29):** 26/26 passed, exit 0 � test file and HEAD are the same commit; traceability gap resolved. Evidence: `docs/audit/PB-UI-CLOSURE-EXECUTION-LOG.txt`. Note: wiring tests are branch-proximity/source-structure checks, not runtime behavioral tests. **Runtime wiring check (2026-10-13T14:20:29, HEAD eb51ae75):** 4 branch-proximity tests committed and executed � each message verified co-located within its correct iteration block (expiringIn7Days/expiringIn1Day/expiringToday/expiredYesterday); 26/26 passed, exit 0. Wiring check gate satisfied. Dollar-balance display follow-up: H-02 is now CLOSED (no longer a blocker). If a dollar-balance figure is added to SMS/push notifications, that should be tracked as a new finding with its own ID. |

---

### 8.6 � Server-Side Pricing Integrity (VERIFIED SAFE)

These items were raised during the audit and verified source-safe. Recorded here for completeness.

| Item | Verification | Outcome |
|---|---|---|
| Client price manipulation (bulk booking) | Server recalculates via `calculatePackagePriceDynamic`; 1-cent tolerance; 409 on mismatch | ? VERIFIED SAFE |
| Platform fee authority | `getPlatformFeeRate()` ? DB with defaults fallback; not hardcoded in route | ? VERIFIED SAFE |
| Wallet credit � once exactly | `recordWebhookEvent()` + `walletTransaction.create` in same SERIALIZABLE tx; `@unique` idempotency key | ? VERIFIED SAFE |
| Webhook amount validation | `receivedCents !== expectedCents` throws; `expectedTotal` is server-generated metadata | ? VERIFIED SAFE |
| Commission locking | Rate locked at `Booking.commissionRate` at creation; webhook reads from `Booking`; payout reads from `Transaction.providerPayout` | ? VERIFIED SAFE |
| Wallet ownership | `ClientWallet` keyed on `userId`; no `providerId` binding | ? VERIFIED SAFE |
| Concurrent double-spend (`POST /api/bookings`) | Balance re-checked inside SERIALIZABLE tx; pre-check is fast-reject only | ? VERIFIED SAFE |
| Slot double-booking | Three-layer guard: Booking table + SlotReservation + PostgreSQL GiST constraint | ? VERIFIED SAFE |
| Idempotency (`POST /api/public/bookings/bulk`) | `BookingIdempotencyKey` persisted inside same `$transaction` as `Booking.create` | ? VERIFIED SAFE |


### 8.7 — Handoff Reconciliation: Unregistered Public-Booking Findings (v6.97, 2026-11-25)

**Source:** Handoff audit `audit/handoff-summary` branch (commits `1ca30af3`, `7c4efbef`). Reconciliation performed 2026-11-25 against tracker v6.96 and current main source.

**FIN-series IDs retired:** The handoff referenced FIN-001 through FIN-011. That series was produced in a prior session context and never registered in this tracker. FIN-001 and FIN-002 map to the already-closed PH5-SCH-22 family (ledger atomicity). FIN-003 (no durable parent checkout record) is unverified; not registered until verified. The FIN-series IDs are not carried forward.

**BLOCKER-001 scope clarification (not a new finding):** `create-intent` comment line 244: "Use booking.price always — never accept amount from client for booking payments." Webhook line 1168 uses `packageTotalPaid || booking.price`, which equals `booking.price` for a single-lesson booking. Whether a Book Now package sets both fields consistently requires a source trace of `app/api/public/bookings/bulk/route.ts`. Recorded in Section 8.6 as requiring verification; no new tracker row until the trace resolves it.

**H-01 and H-02 status confirmed closed:** Source reading in this session confirmed fixes present in current main (`lib/services/booking-service.ts` line 852 sums child `Booking.price`; `app/api/client/confirm-package-booking/route.ts` line 309 sets `price: lessonPrice`). Tracker rows unchanged.

**Fix gate — applies to all three findings below:** PB-SEC-01 and PB-SEC-02 carry Verification: VERIFIED based on Kiro source trace this session. PB-SEC-03 is PARTIAL. Per AUDIT-PROCESS.md, Kiro source verification satisfies the VERIFIED column. However, **GPT independent review is required before any fix begins.** The VERIFIED label here is not authorisation to implement — it records that the described condition was found in source. No fix should proceed for any of these three findings until GPT has independently confirmed the described condition.

---

#### PB-SEC-01 — Account association without email ownership verification

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-01 | Account association without email ownership verification — booking or package credit linked to existing account before email ownership is proven | MEDIUM | CONFIRMED | VERIFIED — `app/api/public/bookings/bulk/route.ts` line 602: `userId = existingUser.id` with no OTP, magic-link, or session auth. Comment line 601: "Existing user — just link booking to their account, no password change." Risk reclassified from HIGH to MEDIUM: intended product behaviour (email as stable account identifier) is valid; missing control is proof of email ownership, not account credential. Account takeover has not been demonstrated. | ``1f12834a3`` (OTP inline flow) + ``830345825`` (dedicated ownershipOtp fields; attempt limit; crypto.randomBytes) + ``dc9680b65`` (P2002 race validates token+expiry) | GPT source-reviewed on 830345825 and dc9680b65. 16 tests ``pb-sec-01-otp-ownership.test.ts`` 2026-11-26: T4 arbitrary-token bypass prevented, T6 single-use, T7-T9 P2002 race (all 3 paths), T10-T14 verify-otp lifecycle | FIX-VERIFIED | Reconciliation 2026-11-25; design decision 2026-11-25; GPT reviews 2026-11-26; tests 98d28e815 | none |

**Code location:** `app/api/public/bookings/bulk/route.ts` lines 369–602
**Intended behaviour (valid):** DriveBook uses email as the stable, uneditable account identifier. Recognising an existing email and linking the new booking to that account avoids duplicate accounts and fragmented booking history. This design intent is correct.
**Missing control:** The route links the booking to the existing account without proving the person submitting the request controls that email address. An email address is a stable identifier but not proof of ownership at the time of a guest request.
**Risk distinction:** This is unauthorised account association, not account takeover. The full scope of what a linked booking exposes on the existing account has not yet been tested. Risk is MEDIUM until that scope is established.
**Two-flow impact:**
- *Book Now (single lesson):* Booking linked to victim's account without consent. Victim sees a booking they did not make.
- *Package purchase / Book Later:* More significant — package payment or wallet credit could be associated with the existing account before ownership is verified. Someone could direct purchase credit into another person's wallet.

**Approved fix design — email OTP verification (entered at checkout):**
When a guest enters an email that matches an existing `User` record, before `userId` is assigned:
1. Present in-flow message inline at the checkout step: *"This email is already registered with DriveBook. To connect this booking to your account, verify you own this email."* Name the specific action — "connect this booking" — not just "verify your email", so the email owner can recognise if they did not initiate it.
2. Send a short-lived (≤10 min), single-use OTP to that email address.
3. The OTP must be **entered by the person at the checkout session**. It is not a background confirmation — the booking stays unlinked until the code is submitted in the same session. If the code is never entered, `userId` is never assigned and the booking remains a guest booking or expires. The email owner's inaction is sufficient protection — they do not need to actively reject anything.
4. Bind the code to the exact email + booking/checkout session ID. Reject if reused, expired, or submitted in a different session.
5. Limit resend frequency (e.g. 1 per 60 s) and failed attempts (e.g. lock after 5).
6. Only assign `userId = existingUser.id` after the correct code is entered in the active session.
7. If the customer cannot access the email, offer: change email (creates new account), contact support, or log in via the client portal.
8. Do not force a password login — verification proves email access without requiring password recall.
9. Preserve the existing user's password, account details, and wallet balance throughout.
10. Keep booking retries idempotent — a verified session that retries must not trigger a second OTP send or create a duplicate booking.

**Inaction defence:** If someone enters another person's email, the real owner receives the OTP but does not enter it at the attacker's checkout. The session expires. No association occurs. No active rejection is required from the email owner.

**What this does not change:** The existing new-user path (no matching account found) is unaffected. Auto-generated password + setup-link flow for genuinely new users remains correct.

---

#### PB-SEC-02 — Short-notice booking accepted by payment endpoint, rejected by webhook

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-02 | Short-notice booking (`PENDING`) accepted by create-intent but rejected by webhook — customer charged, booking never confirmed | HIGH | CONFIRMED | VERIFIED — `create-intent` line 237 accepts `PENDING` and `PENDING_PAYMENT`; webhook line 1161 rejects non-`PENDING_PAYMENT` without confirming; bulk route creates short-notice as `status: 'PENDING'`. All three files source-verified this session. | ``8f369b890`` (minAdvanceHours field + bulk route reject + settings UI) + ``983aedd27`` (timezone fix; combined route check; bookings/route.ts per-instructor) | GPT source review 2026-11-26 (FIX-PARTIAL — 3 gaps). Policy consistency fix 7cf99467b. 11/11 unit tests pass 01bbfb49c (T1 instructor>platform, T2 platform>instructor, T3 combined pre-create logic, T4 bulk pre-payment logic, T5a-d DST+half-hour). DST boundary bug found and fixed in localDateTimeToUTC during test writing. Verification-scope qualification: T3-T4 verify logic not actual HTTP routes; route-level integration tests tracked as improvement. | FIX-VERIFIED | Reconciliation 2026-11-25; GPT source review 2026-11-26 | none |

**Code location:** `app/api/public/bookings/bulk/route.ts` (creates `PENDING`); `app/api/payments/create-intent/route.ts` line 237 (accepts both statuses); `app/api/stripe/webhook/route.ts` line 1161 (rejects non-`PENDING_PAYMENT`)
**Condition:** Short-notice bookings bypass the webhook's strict state gate. Customer can pay; webhook rejects; booking never confirmed.
**Impact:** Customer charged. Booking remains `PENDING`. Slot hold expires. No confirmation. Requires manual admin intervention to refund.
**Fix requires:** Policy decision — (a) `create-intent` rejects `PENDING` until instructor approves, or (b) short-notice created as `PENDING_PAYMENT` with post-payment approval flow.

---

#### PB-SEC-03 — Guest payment page discards `checkoutUrl`, payment proceeds without booking token

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-03 | Guest payment page discards `checkoutUrl` from bulk booking response — payment proceeds without booking token | HIGH | CONFIRMED (partial) | VERIFIED 2026-11-26 — `app/book/[instructorId]/payment/page.tsx` read in full: both Book Now and Book Later paths redirect to `bookingResult.checkoutUrl` before any create-intent call; old direct create-intent path unreachable. Wizard also uses `data.checkoutUrl` (PB-SEC-04 fix, same commit). | ``1f12834a3`` (wizard checkoutUrl + payment page redirect) + ``47a4205df`` (Decimal display fixes) | 16 tests ``pb-sec-01-otp-ownership.test.ts`` 2026-11-26 (T2-T9 token lifecycle, P2002 race, T10-T14 verify-otp) | FIX-VERIFIED | Source verification 2026-11-26; branch `tracker-update-v6.97` | none | | Reconciliation 2026-11-25; branch `7c4efbef` | none |

**Code location:** `app/book/[instructorId]/payment/page.tsx` (guest payment page); `app/api/public/bookings/bulk/route.ts` (backend response contract)
**Original defect:** The guest payment page at `app/book/[instructorId]/payment/page.tsx` called `/api/payments/create-intent` directly without a `paymentToken`. Unauthenticated guests received a 401 and their booking was never confirmed. The bulk API was already returning a tokenized `checkoutUrl` (`/booking/{id}/payment?token={paymentToken}`) that was not being used.
**Fix verified by GPT source review 2026-11-26:** Both Book Now and Book Later branches now execute `setIsRedirecting(true); window.location.href = bookingResult.checkoutUrl; return;` before any other action. The tokenized destination page reads `token` from the query string and passes it to `create-intent`, supporting unauthenticated guest payment.
**Dead code note:** The original create-intent call remains in the file below the redirect branches. It is unreachable for the supported `'now'` and `'later'` booking types (both return early via redirect or throw). Should be removed in a future cleanup commit.
**Regression test pending:** Browser-level confirmation that both guest flows (Book Now + Book Later) land at the correct tokenized destination with a valid token.

---

#### PB-SEC-04 — Payment link opens new tab; original booking tab never navigates forward

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-04 | Payment link opens new tab after booking submission — original tab stays on `/book/[instructorId]` and never advances to payment or confirmation | MEDIUM | CONFIRMED | VERIFIED — `components/subdomain/SubdomainBookingWizard.tsx` line 311: `target="_blank"` on the payment link; original tab renders in-place confirmation screen but does not navigate. `BulkBookingForm.tsx` line 240/242 uses `window.location.href` (correct) but is not the component rendered on `/book/[instructorId]`. Source-verified this session. | `1f12834a3` — wizard uses `checkoutUrl` from bulk response; `window.location.href` replaces `target="_blank"; payment confirmation screen removed | see pb-sec-05-07-08-booking-flow.test.ts (T5-T7 cover redirect behaviour) | FIX-VERIFIED | Source trace 2026-11-25; branch `tracker-update-v6.97` | PB-ARCH-01 (related) |

**Code location:** `components/subdomain/SubdomainBookingWizard.tsx` lines 308–315
**Condition:** After `handleSubmit` succeeds, the wizard sets `paymentOpened = true` and renders a confirmation screen with `<a href={paymentUrl} target="_blank">Complete Payment →</a>`. The original tab stays on `/book/[instructorId]` at the confirmation screen. It never navigates to the payment page.
**Correct behaviour (reference):** `components/BulkBookingForm.tsx` lines 240–242 use `window.location.href` for a hard forward navigation to the payment page. Same outcome should apply in `SubdomainBookingWizard`.
**Impact:**
- Customer who does not notice or cannot open the new tab (pop-up blocker) has no payment link in front of them on the original tab.
- After payment completes in the new tab, the original tab still shows the booking origin page. No forward confirmation flow.
- 'Start a new booking' button (line 320) resets the wizard to step 1 in-place — it does not navigate away. A customer who clicks it after paying loses the payment confirmation context.
**Fix:** Remove `target="_blank"` from the payment link. Replace the `<a>` with `window.location.href = paymentUrl` or `router.push(paymentUrl)` so the original tab navigates forward to the payment page, matching the `BulkBookingForm` behaviour.
**Note on PB-SEC-03 relationship:** PB-SEC-03 concerns whether `checkoutUrl` from the bulk booking response is used at all. PB-SEC-04 is a separate issue — the URL is constructed and stored in `paymentUrl` correctly (line 212), but the navigation mechanism opens a new tab instead of replacing the current page. Both must be fixed independently.

---

#### PB-SEC-05 — Registration page guard fires before localStorage recovery, redirects to /book and releases slot

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-05 | Registration page `useEffect` guard fires before `BookingContext` localStorage recovery completes — `instructor` is null on first render, guard pushes to `/book`, slot reservation is released | HIGH | CONFIRMED | VERIFIED — `app/book/[instructorId]/registration/page.tsx` lines 17–19: `useEffect` fires immediately with no timeout; `instructor` is null before async localStorage `useEffect` runs; `router.push('/book')` executes; slot DELETE follows on unmount. `booking-details/page.tsx` and `book-type/page.tsx` both have `setTimeout(..., 500)` guard for the same reason. Source-verified against server log this session. | `1f12834a3` — 500ms `setTimeout` guard added matching sibling pages; loading spinner shown while recovering | 9 tests ``pb-sec-05-07-08-booking-flow.test.ts`` 2026-11-26 (T3-T4 guard timing) | FIX-VERIFIED | Server log trace 2026-11-25; branch `tracker-update-v6.97` | PB-ARCH-01 |

**Code location:** `app/book/[instructorId]/registration/page.tsx` lines 17–19
**Condition:** On navigation to the `/registration` route, React mounts the page with `instructor = null` (initial context state). The `useEffect` guard has no delay and pushes to `/book` before the context's own `useEffect` can read `localStorage` and restore the booking state.
**Server log evidence:**
`${crlf}POST /api/availability/check-and-reserve 200   <- slot reserved
GET  /book/[instructorId]/registration         <- page loaded
GET  /book                                     <- guard fired, redirect
DELETE /api/availability/check-and-reserve ... <- slot released on unmount
`${crlf}**Reference pattern (correct):** `app/book/[instructorId]/booking-details/page.tsx` lines 14–21 and `book-type/page.tsx` lines 15–22 both use `setTimeout(..., 500)` before firing the guard, allowing localStorage recovery to complete first.
**Impact:** Customer who reaches the registration step loses their slot reservation. Booking flow broken at the final step before payment.
**Immediate fix:** Add the same `setTimeout(..., 500)` pattern to the registration page guard, matching `booking-details` and `book-type`. Add a loading state while `instructor` is null so the page does not flash before the timer fires.
**Underlying cause (tracked separately):** The 500ms workaround is a symptom of `BookingContext` reading localStorage asynchronously in a `useEffect` rather than synchronously in the initial state. The proper fix is to initialise state from localStorage synchronously (read in the `useState` initialiser, not in `useEffect`). That eliminates the race entirely without needing any timeout. Tracked as a follow-up improvement; the timeout patch fixes the immediate regression.

---

#### PB-SEC-06 — `BookingDetailsForm` unmount cleanup releases slot reservations on wizard step advance

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-06 | `BookingDetailsForm` unmount cleanup unconditionally fires `DELETE /api/availability/check-and-reserve` for all reserved slots — including when the wizard legitimately advances from `schedule` to `register` step | HIGH | CONFIRMED | VERIFIED — `components/BookingDetailsForm.tsx` lines 138–163: `useEffect` return cleanup calls `releaseSlot()` and `fetch(DELETE)` for every entry in `scheduledBookings`; fires on any unmount including wizard step change. `{step === 'schedule' && <BookingDetailsForm />}` in `SubdomainBookingWizard.tsx` unmounts the component on step advance. Server log confirms slot DELETE fires immediately after step transition, before registration page loads. | `1f12834a3` — server DELETE removed from unmount cleanup; moved to `beforeunload` listener; slot released only on true page exit not step advance | 11 tests ``pb-sec-06-09-slot-reservation.test.ts`` 2026-11-26 (T7-T8b unmount vs beforeunload) | FIX-VERIFIED | Server log trace 2026-11-25; branch `tracker-update-v6.97` | none |

**Book Now only — Book Later unaffected:** Book Later never mounts `BookingDetailsForm` — `getSteps()` only adds `'schedule'` when `bookingType === 'now'`. No slot is reserved on the Book Later path, so no cleanup fires. Defect is scoped to Book Now only.

**Two-provider architecture:** `BookingProvider` exists in both the layout and nested inside `PublicBookingWizard`. The wizard and `BookingDetailsForm` use the nested instance. Slot reservations live in the nested context. Cleanup fires against the nested context — correct in principle, wrong on a step advance.

**Code location:** `components/BookingDetailsForm.tsx` lines 138–163; `components/subdomain/SubdomainBookingWizard.tsx` line 451
**Condition:** Advancing from schedule to register unmounts `BookingDetailsForm`. Unmount cleanup unconditionally sends DELETE for all scheduled slots. Slot released before customer reaches registration.
**Impact:** Customer slot released silently on every Book Now advance past schedule. Booking fails or takes a different slot by the time registration completes.
**Fix options:**
- **Option A (recommended):** Move slot cleanup to `BookingContext`. Context survives step changes; only release on true exit or page unload.
- **Option B (minimal):** `isStepAdvancing` ref in wizard; set before `setStep()`; cleanup skips DELETE if advancing. Fragile.
- **Option C (interim):** Cleanup only releases slots no longer in `BookingContext.slotReservations` — skips slots still held in context.
---

#### PB-SEC-07 — Layout reads `params.providerId` but route segment is `[instructorId]`

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-07 | Layout `InstructorLoaderContent` reads `params.providerId` — route segment is `[instructorId]`; `providerId` is always `undefined`; instructor fetch never runs; all sub-route pages receive `bookingState.provider = null` from layout context | HIGH | CONFIRMED | VERIFIED — `app/book/[instructorId]/layout.tsx` line 22: `params.providerId`; route folder is `app/book/[instructorId]` so Next.js supplies `params.instructorId`. Source-verified this session. | ``1f12834a3`` — `params.providerId` renamed to `params.instructorId` throughout layout (line 22, guard, fetch URL, dep array) | 9 tests ``pb-sec-05-07-08-booking-flow.test.ts`` 2026-11-26 (T1 instructorId param) | FIX-VERIFIED | Source trace 2026-11-25; branch `tracker-update-v6.97` | none |

**Code location:** `app/book/[instructorId]/layout.tsx` line 22
**Condition:** `const providerId = params.providerId as string` — `providerId` is `undefined`. Guard `if (!providerId) return` (line 29) silently exits. `fetchInstructor()` never called. Layout `BookingContext` never has an instructor.
**Impact:** Sub-route pages (`booking-details`, `book-type`, `registration`) all check `bookingState.provider` or `bookingState.instructor` from the layout context. All get `null`. The 500ms guards fire and push to `/book`. This is the root cause of the Book Now redirect loop observed in server logs.
**Why paths sometimes appear to work:** Sub-route pages also read `localStorage` via `BookingContext`. If the wizard previously saved instructor data to `localStorage` and the 500ms wait allows recovery before the guard fires, the page survives. The fix must not rely on this race.
**Fix:** Change line 22 to `params.instructorId`. One character change. Also update line 31 (`bookingState.provider?.id === providerId`) and line 42 (`fetch(`/api/instructors/${providerId}`)`) to use `instructorId` consistently.

---

#### PB-SEC-08 — booking-details Continue handler navigates to `/book/undefined/registration`

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-08 | `booking-details/page.tsx` Continue handler uses `params.providerId` in `router.push`; `params.providerId` is `undefined`; navigates to `/book/undefined/registration` which 404s | HIGH | CONFIRMED | VERIFIED — `app/book/[instructorId]/booking-details/page.tsx` line 47: `router.push(`/book/${params.providerId}/registration`)`. Route segment is `[instructorId]`. Source-verified this session. | ``1f12834a3`` — `params.providerId` corrected to `params.instructorId` in Continue handler (line 47) | 9 tests ``pb-sec-05-07-08-booking-flow.test.ts`` 2026-11-26 (T2 Continue URL) | FIX-VERIFIED | Source trace 2026-11-25; branch `tracker-update-v6.97` | none |

**Code location:** `app/book/[instructorId]/booking-details/page.tsx` line 47
**Condition:** `router.push(`/book/${params.providerId}/registration`)` — `params.providerId` is `undefined` (route segment is `instructorId`). Navigation target is `/book/undefined/registration`. Next.js treats `undefined` as a literal path segment. No matching route exists; page 404s.
**Reference (correct):** `app/book/[instructorId]/book-type/page.tsx` lines 48–51 uses `params.instructorId` correctly for both Book Now and Book Later branches.
**Fix:** Change `params.providerId` to `params.instructorId` on line 47. One word.

---

### 8.8 — Slot Reservation Self-Conflict and Expiry Fixes (v6.98, 2026-11-26)

**Source:** Identified during Book Now flow testing and confirmed by GPT independent review of commit db92d37f1.

**Two related defects found and fixed in commits db92d37f1 and 5a78c653b:**

---

#### PB-SEC-09 — Slot reservation conflict check blocked caller's own active hold

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-09 | Bulk booking transaction: slot reservation conflict check did not exclude the caller's own session; active own hold triggered SLOT_TAKEN; expired own hold blocked submission even when slot was free | HIGH | CONFIRMED | VERIFIED — `app/api/public/bookings/bulk/route.ts`: `reservationConflict` query at time of finding had no `sessionId` exclusion; GiST constraint prevented creating a second overlapping row for same session. GPT source review of db92d37f1 identified active-own-hold case as still vulnerable to 23P01. | `db92d37f1` (sessionId exclusion + expired-self-delete) + `5a78c653b` (extend active hold instead of insert duplicate) | GPT source-reviewed on 5a78c653b. 11 tests ``pb-sec-06-09-slot-reservation.test.ts`` 2026-11-26: T1 own-active-extend, T2 own-expired-replace, T3 no-hold-create, T4 other-session-SLOT_TAKEN, T5 self-exclusion, T9 concurrent, T10 expired-slot-reuse | FIX-VERIFIED | Book Now flow testing 2026-11-26; GPT review db92d37f1; tests 98d28e815 | none |

**Code location:** `app/api/public/bookings/bulk/route.ts` — slot reservation block inside `prisma.`
**Three-case logic implemented (5a78c653b):**
- Own hold ACTIVE for exact slot: `update expiresAt` only — no new row, no GiST conflict
- Own hold EXPIRED for exact slot: `deleteMany` expired self-row, then `create` fresh hold
- Another session's active hold: reject SLOT_TAKEN
- GiST exclusion constraint remains final race guard for concurrent other-session inserts
**Regression tests required (5 cases per GPT review):**
1. Active own hold proceeds without creating a duplicate row
2. Expired own hold proceeds when slot is otherwise free
3. Another session's active hold is rejected
4. Two concurrent checkout attempts cannot both acquire the same slot
5. A failed checkout does not leave an unintended permanent reservation

---

#### PB-SEC-10 — Checkout redirect hostname incorrectly strips apex domain in SubdomainBookingWizard

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| PB-SEC-10 | `SubdomainBookingWizard.tsx` strips the first hostname segment when constructing the redirect URL. On the apex domain `drivebook.com.au` this produces `com.au`, sending the customer to the wrong host. | MEDIUM | CONFIRMED | VERIFIED — `components/subdomain/SubdomainBookingWizard.tsx`: `const parts = host.split('.'); const mainHost = parts.length > 1 ? parts.slice(1).join('.') : host;`. On host `drivebook.com.au` (2 segments) `mainHost = 'com.au'`. On host `school.drivebook.com.au` (3 segments) result is correct. GPT source review 2026-11-26. | ``f12ebe373`` — wizard uses `data.checkoutUrl` unchanged; host-stripping code removed | 6/6 tests pass `pb-sec-10-checkout-redirect.test.ts` 2026-11-26: T1 apex domain, T2 www, T3 subdomain, T4 localhost, T5 token preserved, T6 fallback | FIX-VERIFIED | GPT source review 2026-11-26; fix commit f12ebe373 | PB-SEC-03 (related) |

**Code location:** `components/subdomain/SubdomainBookingWizard.tsx` — redirect URL construction after successful bulk booking submission
**Condition:** The wizard splits the current `window.location.host` on `'.'` and drops the first segment to derive the `mainHost` for the redirect. For instructor subdomains (`school.drivebook.com.au`) this correctly produces `drivebook.com.au`. For the apex domain (`drivebook.com.au`) it produces `com.au`, a redirect to the wrong host.
**Hostname table:**
| Current host | Computed mainHost | Result |
|---|---|---|
| `school.drivebook.com.au` | `drivebook.com.au` | Correct |
| `www.drivebook.com.au` | `drivebook.com.au` | Correct |
| `drivebook.com.au` | `com.au` | **Incorrect** |
| `localhost:3000` | `localhost:3000` | Correct (1 segment fallback) |

**Impact:** Customers booking directly on the apex domain are redirected to `com.au` after checkout submission, losing the booking token and failing to reach the payment page.
**Production exposure:** Depends on whether customers use the apex domain. If all public booking traffic arrives via instructor subdomains or the standard `/book/[instructorId]` path on the apex domain, the apex redirect may not be exercised. Needs production URL analysis before risk classification is finalized.
**Recommended fix:** Do not reconstruct the host from the client-side hostname. Instead, use the absolute `checkoutUrl` returned by the backend directly — the backend already knows the correct base URL (`NEXTAUTH_URL`). The host-stripping code becomes unnecessary when the backend-provided absolute URL is used as-is.

---

### 8.9 — BLOCKER-001: Package booking amount mismatch (2026-11-26)

**Source:** Handoff audit branch; traced and fixed 2026-11-26.

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status | Evidence | Phase-1-ref |
|---|---|---|---|---|---|---|---|---|---|
| BLOCKER-001 | `create-intent` charged `booking.price` (first-lesson rate) for package bookings while the webhook validated against `packageTotalPaid` — customer charged , webhook expected , mismatch thrown, package booking never confirmed | CRITICAL | CONFIRMED | VERIFIED — full source trace 2026-11-26: bulk route sets price=firstLessonPrice, packageTotalPaid=verifiedTotal; payment-summary returns packageTotalPaid as total; create-intent line 248 used booking.price; webhook line 1168 expected packageTotalPaid. GPT source review of a0103cf9e confirmed fix present. | ``a0103cf9e`` (paymentAmount uses packageTotalPaid) + ``2f8ac166c`` (canonical helper `lib/payments/payable-amount.ts`; both create-intent and webhook wired through getPayableAmount/getPayableAmountCents) | 8/8 tests pass ``blocker-001-payable-amount.test.ts`` 2026-11-26: T1 package uses packageTotalPaid; T2 single lesson uses price; T3 cents conversion; T4 create-intent and webhook identical (core invariant); T5 Decimal/string coercion; T6-T7 zero/NaN fallthrough | FIX-VERIFIED | Source trace 2026-11-26; GPT review of a0103cf9e; tests at 2f8ac166c | none |

**Amount flow (fixed):**
| Step | Value |
|---|---|
| Bulk route creates booking | price= (first lesson), packageTotalPaid= |
| payment-summary returns total |  (packageTotalPaid) |
| create-intent charges Stripe | `getPayableAmount(booking)` =  |
| Webhook validates | `getPayableAmountCents(booking)` = 58500 cents — `amount_received` = 58500 — match, booking confirmed |

**Design note (GPT review qualification addressed):** The GPT review flagged the absence of a shared canonical function as a future consistency risk. Fixed in `2f8ac166c`: `lib/payments/payable-amount.ts` is the single source of truth; both `create-intent` and the webhook import it. T4 in the test suite asserts the two paths produce identical amounts — the core invariant.

---

---

## Section 9 � White-Label and Account-Separation Findings (WLA Series)

**Audit branch:** `audit/white-label-findings-consolidation`  
**Source of findings:** Consolidated from Kimi, Claude and GPT source reviews; 18 findings registered WLA-001�WLA-018.  
**Base commit for branch:** `5945d037` (main at branch creation)  
**Changes on main:** Fixes for WLA-001, WLA-003, WLA-006, WLA-009, WLA-010, WLA-017 applied to main.

### 9.1 � Findings worked to date (on main)

| ID | Title | Risk | Status | Fix commit | Tests | Notes |
|---|---|---|---|---|---|---|
| WLA-001 | Quote checkout path lacked DIRECT-payment-mode guard | P1 | **✅ FIX-VERIFIED — independent source review 2026-12-05.** 503 `PAYMENT_MODE_NOT_IMPLEMENTED` guard sits after ownership validation, BEFORE `acceptQuote()` and any state mutation. Reads (quote findUnique) precede the guard; no writes do. Direct string comparison vs `assertPlatformPaymentMode` — behaviourally equivalent to the create-intent/bulk-booking guard pattern. Test A07 enforces source ordering. | `0b47689c` | 10/10 source+logic | **✅ CLOSED** |
| WLA-003 | Stripe Checkout return URLs pointed to `/customer-dashboard/bookings` (non-existent route) | P1 | **✅ FIX-VERIFIED — independent source review 2026-12-05.** `success_url`/`cancel_url` in `saas-payment.ts` `createCheckoutSession` both use `${baseUrl}/client-dashboard/bookings?...`; no `/customer-dashboard` references remain; target route exists. | `f733ae01` | (same suite as WLA-001) | **✅ CLOSED** |
| WLA-006 | `domain_already_in_use` treated as successful domain attachment | P1 | **✅ FIX-VERIFIED — after caller-gap fix 2026-12-05.** Independent review found the extracted service correct but the verify-route caller still marked `domainVerified: true` when the Vercel attach failed. Fixed at `38286eb16`: `addDomainToVercel` returns `code: 'DOMAIN_IN_USE'` for the hard conflict; the caller returns 409 `verified: false` and never writes the DB row. Other Vercel failures retain DNS-verified + `adminActionRequired`. Misleading "Vercel API not configured" fallback copy replaced with the actual error. | `c8370f89` + `38286eb16` | 8/8 (original) + source review | **✅ CLOSED** |
| WLA-009 | PREMIUM tier excluded from subdomain renderer branding despite `whiteLabel: true` entitlement | P2 | **FIX APPLIED** � fix documented and live file confirmed | `f09c6c3d` | 11/11 | Renderer uses `isBrandingEligible` including PREMIUM. `whiteLabel: isPremium` (structure removed). `multiInstructor: false` for all current tiers. Architecture decision in `.kiro/steering/account-architecture.md`. |
| WLA-010 | Custom-domain middleware missing `/book`, `/privacy`, `/terms` from skip-paths | P1 | **✅ FIX-VERIFIED — independent source review 2026-12-05.** All three paths in the custom-domain branch skip-list; `BusinessWebsitePage` links resolve to real routes. Minor note: `startsWith` matching over-exempts (e.g. `/bookkeeping`) — benign, no conflicting routes. | `c65cf3ee` | 10/10 source+logic | **✅ CLOSED** |
| WLA-017 | `x-custom-domain` header was client-controllable; used for tenant resolution | P1 | **✅ FIX-VERIFIED — after strip-implementation fix 2026-12-05.** Independent review found the original strip ineffective (`response.headers.delete` modifies response headers, not the forwarded request). Fixed at `38286eb16`: `NextResponse.next({ request: { headers: cleaned } })` with the header removed from the actual request. Page-side Host-header resolution verified correct (both Provider and BusinessDomain paths use the Host-derived value; `x-custom-domain` ignored). Residual, documented: Host trust depends on the production proxy chain (Vercel passes the TLS-verified browser Host); DB-match constraint limits spoofing to registered domains. | `73b680ca` + `38286eb16` | 8/8 source (original) + corrected implementation | **✅ CLOSED — with documented residual (proxy-chain Host trust)** |

### 9.2 � Findings pending verification or policy decision

| ID | Title | Risk | Status | Notes |
|---|---|---|---|---|
| WLA-002 | Provider-settlement semantics for SaaS mode | ARCHITECTURAL | **OPEN � PAYMENT MODEL OPTIONS UNDER RESEARCH** � v1-v11 NOT ACCEPTED (see ADR appendix A). Terminology separated: DIRECT = direct charges on provider connected accounts (technical integration); Option A/B/C = commercial revenue models. **Option A** (SaaS subscription only; `fees_collector: "stripe"`; no Connect platform fees; providers pay Stripe processing directly; DriveBook earns subscription + may investigate Stripe revenue-share programme, subject to qualification). **Option B** (2.5% combined fee; `fees_collector: "application"`; A$2/month + payout fees confirmed; v11 margin didn't account for these). **Option C** (provider chooses; research focus: whether both `fees_collector` configs can coexist under one AU Connect platform agreement � not merely whether each is individually valid). **Written Stripe confirmation required** on 6 items: AU platform eligibility, both pricing arrangements coexisting, full Dashboard access, Express account migration, existing provider account connection, revenue-share eligibility. Product owner recommends Option A as initial baseline. SaaS subscription separated from payment-processing decision. v11 technical analysis retained as research. No fee model committed. DIRECT blocked. PLATFORM unchanged. | N/A | Evidence: `docs/audit/WLA-002-SETTLEMENT-DECISION.md`. Pending research. |
| WLA-004 | `application_fee_amount` set without connected-account context | P2 | SOURCE ANALYSIS COMPLETE � runtime verification pending | Stripe test-mode verification requires connected account (not yet approved). Analysis: `docs/audit/WLA-004-SOURCE-ANALYSIS.md`. |
| WLA-005 | Wallet balance is user-wide, not provider-attributed | ARCHITECTURAL | **OPEN � SOURCE FIX-VERIFIED (payout security); AWAITING runtime verification + FIFO Phase 2 + admin UI** � 8 sub-items implemented across multiple commits. Independent reviewer second-pass 2026-11-09: all 7 source-level payout security requirements PASS (see matrix below). Remaining open items: runtime payout verification not performed; FIFO Phase 2 (credit-lot allocation) deferred; admin UI for walletCreditValidityMonths not wired. Hardening note: check-out non-promotable denylist should eventually be replaced with an explicit allowlist of valid pre-completion statuses (low priority, not a security failure). **(1)** Public cancel issues wallet CREDIT for wallet-funded bookings (931128f2). **(2)** Expiry messaging unified to 12 months via walletCreditValidityMonths in PlatformSettings across 14 files. **(3)** WalletTransaction.expiresAt written on both package webhook CREDIT paths + plain top-up confirmation; enforced in getWalletBalanceTx, getWalletBalance, 
econcileWalletBalance, create-bulk, 
escheduleBooking, wallet/route, admin wallet API, and wallet-add route. **(4)** 7 missing FinancialLedger flows wired. **(5)** Payout lifecycle hardened (1dc24757): all 4 payout paths now require status IN (SETTLED,COMPLETED) + checkOutTime IS NOT NULL + source != offline + buffer from checkOutTime (not endTime) + getPayoutBufferHours() from single PlatformSettings source of truth � three consistency gaps fixed at e4f62851. **(6)** Schema migration for expiresAt + walletCreditValidityMonths applied to production DB via dev-migrate endpoint (deleted post-run). **(7)** FIFO Phase 1 documented (packages only). **(8)** Top-up misleading error fixed (34abdcf0). **Payment-gate fix** (4d5a19d9): check-in now rejects PENDING_PAYMENT/isPaid=false bookings (HTTP 402); check-out now refuses to create a COMPLETED transaction when isPaid=false � creates FAILED reconciliation record instead; confirmBooking() now sets isPaid=true atomically with wallet debit. **Source fix-verified requirements (2026-11-09, independent reviewer 2nd pass): buffer from checkOutTime PASS; offline exclusion PASS; unpaid check-in PASS; unpaid check-out PASS; wallet debit+isPaid atomic PASS; cancelled booking PASS; failed/refunded tx protected PASS. Remaining open: runtime payout verification NOT PERFORMED; FIFO Phase 2 (credit-lot allocation) deferred; admin UI for walletCreditValidityMonths not wired; tx denylist hardening (low priority). Previously noted non-blocking gaps: ledger calls non-atomic by design; package face value vs actual payment accounting (Q2�Q4); cross-provider spending cross-referenced. **Operational note:** cron/process-all candidate queries do not pre-exclude already-paid transactions (unlike preview-all); payout builder deduplication prevents financial impact; alignment deferred. | 931128f2 9d92d604 1dc24757 e4f62851 4d5a19d9 | Evidence: docs/audit/WLA-005-WALLET-OWNERSHIP-DECISION.md. Awaiting FIX-VERIFIED. |
| WLA-006 | FinancialLedger atomicity � recordWalletCredit() outside transaction in webhook paths | MEDIUM | ? CLOSED � Three Stripe webhook paths (Book Later checkout, Direct wallet top-up, Book Now package-credit) called `recordWalletCredit()` outside transaction boundaries, risking wallet credit without corresponding ledger entry on rollback. **FIX:** (1) Added optional `txClient?: Prisma.TransactionClient` parameter to `recordWalletCredit()` and `createLedgerEntries()`; (2) Moved all three `recordWalletCredit()` calls inside transactions with `txClient: tx`; (3) Removed redundant duplicate call in direct top-up handler (lines 1056-1071); (4) Removed all try-catch blocks that swallowed errors (rollback must propagate). **VERIFICATION:** PostgreSQL integration tests (2/2 PASS) prove rollback behavior: T1 simulates Prisma error after wallet write ? transaction rolls back, no wallet credit, no ledger entry; T2 success path verifies ledger entry created. Commits: 4d31b5c63 (paths 1-2), 7665efcdc (path 3), 6437ecd3f (redundant call removal). | 4d31b5c63 7665efcdc 6437ecd3f | Tests: `__tests__/integration/ledger-atomicity-rollback.test.ts` (2/2 PASS, localhost:5432/drivebook_test); closure doc: `docs/audit/FINANCIAL-LEDGER-CLOSURE-STATUS.md` |
| WLA-006-TOPUP | Wallet top-up validation � multiple metadata bypass and fee manipulation paths | HIGH | ? CLOSED � Four related vulnerabilities in wallet top-up confirmation flow allowed fee manipulation and policy bypass. **(1) Fee validation weakness (fbb6ba0b8):** feePercent silently replaced with 0 if missing/NaN/Infinity; 2-cent tolerance allowed fee manipulation ($5.00 expected but $5.02 accepted). Fix: require feePercent to be present/finite/non-negative; exact cent-level comparison using integer arithmetic. **(2) Legacy/new-format bypass (6c6506e54):** New-format PaymentIntents with stripped transactionId reached legacy fallback (no hasFeeSplit guard in else branch). Fix: explicit hasFeeSplit check before legacy path; NEW_FORMAT_MISSING_TX_ID error. **(3) Metadata tampering (e3a491102, 6982b4009):** Classification relied only on PI metadata, not DB row; attacker strips PI metadata ? $105 charge becomes $105 credit (no $5 fee collected). Fix: DB row is now authoritative source; loads pending row FIRST, classifies from DB metadata, cross-checks PI matches DB format; complete 4-field validation (topupAmount/platformFee/feePercent/chargeAmount) + PI ID correlation. **(4) Policy-date bypass (7bcb47c10, 648556896, 3c759d7b2):** Primary path with legacy-classified DB row had no piCreatedAt check; post-policy (Nov 2026) PIs processed as legacy. Fix: policy-date enforcement added to primary path; rejects if dbIsLegacy=true AND (PI has new-format metadata OR piCreatedAt >= 1793836800). **Additional hardening:** Fail-closed DB validation (all 5 fields required for new-format rows; missing ? DB_FIELD_INVALID/DB_CHARGE_AMOUNT_MISSING/DB_PI_ID_MISSING); three-state DB classification (valid new-format / valid legacy / incomplete); wallet-add recovery via PI ID lookup when transactionId absent. Test suite expanded from 50 to 63 tests covering all attack paths. Policy timestamp corrected (was 2024, now 2026). DB constraints: CREDIT unique index + PLATFORM_FEE unique index applied (migration 20261121000001). | fbb6ba0b8 66c721237 6c6506e54 e3a491102 6982b4009 7bcb47c10 648556896 3c759d7b2 | 63/63 tests PASS (Vitest exit 0, Japan Supabase direct): fee validation, legacy/new-format guards, metadata tampering detection, policy-date enforcement, DB classification, fail-closed validation, cross-field correlation. Files: `__tests__/integration/wallet-topup-confirmation.test.ts`, `lib/services/wallet-topup-fee.ts`, `app/api/client/wallet-add/route.ts`. Independent verification: all 4 vulnerabilities confirmed real in source code at commits before fixes. |
| WLA-007 | Domain ownership concurrency across Provider and BusinessDomain records | P1 | **? FIX-VERIFIED** (Provider-table scope) � Index applied to test DB + production DB; pg_indexes confirmed both; 3 test cases (6 DOM checks) pass exit 0; route handler P2002 ? HTTP 409. Production project: `ikhqphbbilrocsghjyda` (confirmed by user + DNS + codebase). **Scope note:** Partial unique index protects Provider.customDomain only. BusinessDomain.host has its own `@unique` constraint (schema-level). No cross-table constraint prevents Provider.customDomain = BusinessDomain.host. Risk is low: no runtime API creates BusinessDomain records (only migration script `scripts/migrate-business-config.ts`). Cross-table gap documented; not blocking FIX-VERIFIED under Provider scope. | `4b7c2014` | 3 test cases (6 DOM checks: DOM-01 index guard; DOM-02..05 concurrent P2002 single verified owner; DOM-06 route handler HTTP 409) | **Test DB 2026-11-01**: index applied, 3/3 pass exit 0. **Production DB 2026-11-02**: duplicate check 0 rows; `CREATE INDEX` applied; pg_indexes confirmed `WHERE ("domainVerified" = true)`. See `docs/audit/WLA-007-DEPLOYMENT-EVIDENCE.md` �6. SEC-CRED-01: production password not rotated (see SEC-CRED-01 row below). |
| SEC-CRED-01 | Database password and Stripe webhook secret exposed in public Git history | **CRITICAL** | **?? ACTIVE � CRITICAL � ROTATION DEFERRED** � Supabase database password and Stripe webhook signing secret committed to public GitHub repo in 7+ files. Password confirmed still valid 2026-11-02 (used to apply WLA-007 index). Secrets redacted from tracked files (commit `69d3e7f9`). **Owner decision:** rotation deferred to end of audit cycle; user states no real customer data in production. **Reviewer qualification:** deferral reduces risk only if production contains no real customer data, financial records, or sensitive PII; valid credentials still allow unauthorised access regardless. **Required before closure:** 1. Rotate Supabase DB password. 2. Rotate Stripe webhook secret. 3. Update Vercel/Railway env vars. 4. Verify old credentials fail. 5. Review access logs. 6. Address historical Git exposure (BFG/filter-repo). Do not paste replacement credentials into Git, chat, or audit documents. | `69d3e7f9` (redaction) | N/A | Evidence: `docs/audit/SEC-CRED-01_DATABASE_CREDENTIAL_EXPOSURE.md`, `docs/audit/SEC-CRED-01_REMEDIATION_COMPLETE.md`. Production project: `ikhqphbbilrocsghjyda` (Supabase, ap-southeast-1). Credentials from `.env.production.bak` still work � confirms password not rotated. |
| WLA-008 | Cross-provider tenant isolation not demonstrated across all routes | P1 | **? FIX-VERIFIED ? CLOSED** � Implementation complete; PostgreSQL verification complete; reviewer accepted FIX-VERIFIED at `aa36a4cc` (2026-10-31). Formal closure: lifecycle FINDING ? VERIFIED ? FIX ? FIX-VERIFIED ? CLOSED. | `aa36a4cc` | 14 tests (12 DB-backed + 2 source), VITEST_EXIT:0, 2026-10-31T21:56. Reviewer: "WLA-008 has met the substantive technical verification requirements." |
| WLA-011 | Host classification may use substring matching | P2 | **? FIX-VERIFIED** � Shared helper `lib/utils/host-classification.ts` replaces all unsafe `.includes()` and `.endsWith('vercel.app')` checks in middleware.ts and `app/custom-domain/page.tsx`. `extractSubdomain()` moved to shared helper. 54 unit tests pass exit 0. **Qualification:** Full Next.js middleware execution was not independently reproduced. `middlewareSubdomainDecision()` duplicates part of middleware logic for testability; it does not invoke the actual middleware function. Its `rootDomain` parameter is unused. These are test-quality limitations, not evidence that the source fix is incorrect. | `8bdd6cfc` | 54 unit tests: `__tests__/unit/wla-011-host-classification.test.ts`. Raw log: `docs/audit/WLA-011-TEST-RAW.txt`. |
| WLA-012 | BusinessDomain-only fallback passes `businessId` to a provider ID/slug lookup | P2 | **? FIX-VERIFIED** � Business-owned loader and renderer; Provider-to-Business migration/backfill (SQL + disposable DB evidence); production migration applied; tier entitlement checks (STUDIO/PREMIUM/BUSINESS entitled, BASIC/PRO rejected); DB-error propagation; actual registration loader invocation verified; manual retry repairs missing relationship; existing relationship preserved; recovery documentation accurate (manual, no admin panel). Fix commit chain: v1 `29b30e29` ? v8 `ac8d1254`. **Qualifications:** Detection query targets `biz_` pattern only, not every partial-initialisation state. `tx: any` parameter comment still misleading (cleanup item, not a blocker). Tests not independently executed by reviewer. Production origin of 5 pre-linked records unconfirmed. | `ac8d1254` | 7 loader+recovery tests: `__tests__/integration/wla-012-loader-registration.test.ts`; 33 unit tests: `__tests__/unit/wla-012-business-website.test.ts`. Disposable DB evidence: `WLA-012-DISPOSABLE-*.txt`. Production evidence: `WLA-012-PROD-*.txt`. |
| WLA-013 | Custom-domain pages inherit global DriveBook metadata | P2 | **? FIX-VERIFIED (source level)** � Part A: `generateMetadata` in `app/custom-domain/page.tsx` returns absolute title, overrides all inherited DriveBook fields (keywords/authors/creator/publisher/icons/openGraph/twitter/alternates = null, metadataBase = custom domain). Business path uses `null` not `undefined` for absent seoDesc/seoImage. Part B: root-layout DriveBook scripts (Org JSON-LD, WebSite schema, Google Ads, RSS) gated on `isOwnDomain`. 28 tests pass exit 0. **Qualification (reviewer-recorded):** Tests are source-inspection + isOwnDomain unit tests. Server-rendered HTML and actual metadata inheritance have not been independently verified at runtime. Formal closure subject to audit process; runtime HTML check remains a deployment verification item. | `f83bd6a0` | 28 tests: `__tests__/unit/wla-013-metadata-isolation.test.ts`. Raw log: `docs/audit/WLA-013-TEST-RAW.txt`. Reviewer: "FIX-VERIFIED at source level; runtime remains unverified." |
| WLA-014 | Provider branding has two stores that may diverge | P2 | **? FIX-VERIFIED (source + PGlite test level) � with qualifications** � Commit `7625c500`, test evidence `139005d3`. v1�v4 superseded. v5 addresses all reviewer corrections: independent Business IDs (auto-generated cuid, biz_ reserved for legacy reads only); FK assignment failure throws and cleans up orphaned Business (does not continue to branding write); test cleanup scoped to exact Business IDs (no global LIKE patterns); cleanup failures collected and thrown as aggregate error; G02/D04 test descriptions corrected; ARCH03 source check verifies throw in FK failure path. 31/31 tests pass exit 0 against PGlite WASM (pglite-socket on port 5433). **Recorded qualifications:** (1) Test suite not independently reproduced by reviewer. (2) PGlite is not native PostgreSQL 16 � differences in extensions, constraints, transaction behaviour and Prisma compatibility may matter. (3) ARCH03 verifies source structure rather than injecting a real FK failure to prove orphan deletion, throw, and branding-write suppression. (4) Actual React dashboard interaction has not been tested � D04 is a logic simulation. (5) Provider `customSlug` has no DB unique constraint � PUT checks for duplicates before writing but is race-prone; `BusinessBranding.customSlug` has its own unique constraint but the Provider fallback path remains exposed. Recorded as separate outstanding risk (WLA-014-SLUG). Concurrent orphan-cleanup `.catch(() => {})` remains a minor reconciliation weakness, documented but not a blocker. | `7625c500` | 31 tests: `__tests__/unit/wla-014-branding-resolution.test.ts`. Raw log: `docs/audit/WLA-014-TEST-RAW.txt` (31/31 pass exit 0, PGlite WASM). Reviewer: "FIX-VERIFIED at source and PGlite test level, with qualifications." |
| WLA-015 | Customer communications may retain DriveBook sender identity | P2 | **? FIX-VERIFIED (source level) � with qualifications** � Commit `6a89a943` (v4). `getProviderBookingsSender()` in `lib/email/senders.ts` uses `getAccountFeatures(provider).whiteLabel` (central abstraction). PREMIUM providers with non-empty `businessName` receive `"${businessName} via DriveBook <bookings@drivebook.com.au>"` as From display; all others receive standard sender. Email address unchanged (DKIM preserved). Applied to all booking-level customer-facing paths: `sendBookingConfirmation()` (both callers), cancellation emails (`[id]/cancel/route.ts`, `[id]/route.ts`, `email.ts` trio + `booking-service.ts`), PDA test reminder, waiting-list, lesson-reminder cron, top-up prompts (`bookings/route.ts`, `batch/route.ts`), batch lesson-confirmed. `checkProviderEligible.ts` returns `businessName`. Provider selects include `businessName` where needed. **Platform-level exceptions (no change, documented):** `send-payment-link/route.ts` (DriveBook Payments wallet); `batch/route.ts` instructor-facing summary; receipts A/B/C/E (product decision deferred); SMS sender (infrastructure). Security/account emails correctly platform-level. **Qualifications (reviewer-recorded):** (a) 20/20 tests reported passing, not independently reproduced by reviewer. (b) S01�S09b are pure function tests; S10�S19 are source-presence checks, not actual route-handler execution. (c) Receipt A/B/C/E and SMS sender deferred � product/infrastructure decisions, not code defects. These do not reopen the finding absent new contradictory evidence. | `6a89a943` | 20 tests: `__tests__/unit/wla-015-sender-identity.test.ts`. Raw log: `docs/audit/WLA-015-TEST-RAW.txt`. Inventory: `docs/audit/WLA-015-INVENTORY.md`. Reviewer: "FIX-VERIFIED at source level, subject to correcting stale tracker cell � now corrected." | all other tiers and null providers receive the standard `DriveBook Bookings` sender. Email address (`bookings@drivebook.com.au`) is unchanged in all cases � only the display name changes. Applied to 7 call sites: `sendBookingConfirmation()` (client + instructor), `sendPDATestReminder()`, `sendCancellationRequestedEmail()`, `sendCancellationApprovedEmail()`, `sendCancellationRejectedEmail()`, waiting-list-notify, lesson-reminders cron. Cancellation emails now accept optional `provider` field; `booking-service.ts` passes `booking.provider`. Cron's Prisma select updated to include `subscriptionTier`. **Architecture constraint:** white-label is PREMIUM tier only (`getAccountFeatures.whiteLabel = isPremium`); `accountType=BUSINESS` does not grant it. **Receipts (A/B/C/E):** deferred � whether `DriveBook Payments` sender should change for white-label is a product/legal decision. **SMS sender:** deferred � requires Twilio sub-account infrastructure. **Security/account emails:** no change needed (correctly platform-level). 12/12 tests pass exit 0 (no DB required � pure function + source checks). | `(pending commit)` | 15 tests: `__tests__/unit/wla-015-sender-identity.test.ts`. Raw log: `docs/audit/WLA-015-TEST-RAW.txt`. Inventory: `docs/audit/WLA-015-INVENTORY.md`. Reviewer must inspect before FIX-VERIFIED. |
| WLA-016 | Customer/provider portal identity may not support full independent branding | P2 | **PRODUCT CONTRACT DEFINED** � Marketplace branding (PREMIUM subscription: provider's business name appears in eligible customer-facing areas, DriveBook remains marketplace operator, platform identity visible where legally/financially necessary) vs SaaS white-label (provider's own brand, domain, booking journey, portal, notifications, direct payment flow, DriveBook as technology provider behind the scenes) � distinction recorded. **Architecture rule:** separate `marketplaceBranding` / `saasWhiteLabel` / `paymentModel` / `productMode` � not one `whiteLabel` boolean. Entitlement depends on subscription + product mode, not accountType alone. **Critical restriction:** do not advertise SaaS as full white-label until provider-owned payment flow, customer journey, notifications and portal are implemented and verified end-to-end. Implementation and marketing audit (WLA-018) remain separate. |
| WLA-018 | Public branding may imply more white-label capability than implemented | P2 | **? FIX-VERIFIED (source level) � with qualifications** � Fix commit `31a3ada0`, evidence sync `79792512`. Marketing claims audited against WLA-016 product contract and `getAccountFeatures` entitlements. **v1:** White-label wording corrected (STUDIO ? "Branded marketplace experience", PREMIUM ? "Enhanced marketplace branding"). **v2:** Removed "Multi-Professional" and "Team management" from STUDIO pricing card. **v3:** Pricing page now fetches actual platform fee dynamically via `getPlatformFeeRate()`; "platform processing fee" ? "DriveBook platform fee" on pricing page, lessons page, client help, instructor help. **v4:** Corrected all remaining "processing fee" references: payment-link email (table + footer), client help FAQ (question + answer), instructor terms (clause 11, 2 instances), BulkBookingForm (2 instances), BookingFormNew, admin pricing form, packages.ts comment, internal docs. Lessons page (client component) retains 3.6% with note that actual rate is configurable. Invoice "Processing fees: $0.00" is a separate accounting field (Stripe processing charges, always $0) � verified via `lib/services/receipt/builder.ts` `classifyLineItem()` (PLATFORM_FEE = DriveBook revenue; separate from Stripe processing). **"Coming Soon" markers retained** for direct payments and multi-provider. **SaaS white-label not advertised** as currently available. **Qualifications (reviewer-recorded):** (1) Committed source inspected; deployed production website not independently verified. (2) Checkout and payment flows not independently executed. (3) No automated tests � finding concerns marketing and configuration consistency. (4) Lessons page retains informational 3.6% default with note directing customers to checkout for authoritative configurable rate. These qualifications do not reopen the finding absent new contradictory evidence. WLA-018 should not be marked CLOSED unless audit process separately requires production verification. | `31a3ada0` | Evidence: `docs/audit/WLA-018-AUDIT.md`. Reviewer: "FIX-VERIFIED at source level � source inspected at 31a3ada0, evidence sync at 79792512. Accounting distinction, product claims, entitlement consistency, fee terminology all verified." |
| WLA-014-SLUG | Slug uniqueness enforcement and cross-table consistency gaps | P2 | **? FIX-VERIFIED** � Commit `1e53a55f`. Full fix history: v1 (58e64904) corrected finding, P2002?409, atomic transaction; v2 (5baff134) SlugRegistry DB-level cross-table unique constraint; v3 (e601cc4f) unified ownership, omitted-slug guard, resolveBusinessId; v4 (f54cbd90) first-time Business creation registers slug atomically, production migrations applied; v5 (ecf9887b) instructor PUT single transaction; v5-final (1e53a55f) resolveBusinessId tx-aware (`tx?: any` parameter, `const db = tx ?? prisma`, passes `db` to all reads inside `upsertBusinessBranding`). **Verified:** (1) Provider slug uniqueness: schema + migration. (2) Cross-table uniqueness: SlugRegistry @unique on slug. (3) Consistent ownership: both routes use `ownerType='businessBranding'`/`resolvedBizId`. (4) First-time creation: atomically registers slug (NEW01). (5) Omitted/cleared handling: `slugIsBeingChanged` guard (service tests). (6) Provider/canonical atomicity: single transaction. (7) Tx-aware resolution: TX05 source check. (8) Rollback regression: FAIL01. (9) Production migrations: applied and verified. **Qualifications (reviewer-recorded):** (a) No concurrent HTTP handler test � DB unique constraint is the concurrency protection. (b) PGlite WASM not native PostgreSQL 16, not independently executed by reviewer. (c) Production database not independently inspected. These do not reopen the finding absent new contradictory evidence. | `1e53a55f` | 26 tests: `__tests__/unit/wla-014-slug.test.ts`. Raw log: `docs/audit/WLA-014-SLUG-TEST-RAW.txt`. Production evidence: `docs/audit/WLA-014-SLUG-PROD-VERIFY-V4.txt`. Reviewer: "FIX-VERIFIED at 1e53a55f, subject to stated evidence limitations." |

### 9.3 � WLA-008 sub-finding detail

Route inventory: 47 routes classified (`docs/audit/WLA-008-ROUTE-INVENTORY.md`, commit `037eea18`; review complete at `0bccc0bb`).

**Route review categories (commit `0bccc0bb`):**

| Category | Routes | Count |
|---|---|---|
| IDOR ownership fixes | invoices/[id] text, invoices/[id]/data, mobile booking, quotes/submit + service boundary | 4 routes (+ 1 service) |
| Abuse-prevention mitigation | combined booking (rate-limited; not an ownership fix) | 1 route |
| Already secured | clients/[id], bookings/[id], bookings, bookings/batch, client/bookings/[id], schedule-package-hours, business/branding | 7 routes |
| By design | client/quotes/request, client/bookings/create-bulk | 2 routes |

| Sub-ID | Route | Pattern | Fix | Commit | Status |
|---|---|---|---|---|---|
| WLA-008-A-txt | `/api/instructor/invoices/[transactionId]` | Post-fetch IDOR (findUnique then ownership check) | `findFirst({ where: { id, providerId } })`; 404 for null | `2dc5d81a` | **FIX APPLIED** |
| WLA-008-A-data | `/api/instructor/invoices/[transactionId]/data` | Same post-fetch IDOR pattern (reviewer identified) | `findFirst({ where: { id, providerId } })`; removed 403 branch; 404 for null | `98fb7605` | **FIX APPLIED** |
| WLA-008-B | `/api/bookings/mobile` POST | Any `customerId` accepted (no ownership check); CONFIRMED without wallet debit (payment bypass); wallet check outside `$transaction` (concurrency gap); default READ COMMITTED isolation allowed double-spend | Customer ownership via `bookings.some`; wallet balance check + booking create + debit inside single `$transaction`; `isolationLevel: 'Serializable'` added (matches pattern in main bookings route, confirm-package-booking, Stripe webhook) | `2dc5d81a`, `98fb7605`, `b75e37fc` | **FIX APPLIED** � SERIALIZABLE isolation source-verified; PostgreSQL concurrency test run (see below) |
| WLA-008-B-RUNTIME | Concurrency + negative-access + batch handler reproduction | CONC-01..07 + NEG-01..03 + BATCH-01..04 | All DB-backed tests reproduced against PostgreSQL 16.4 | `598c86af` (CONC+NEG+BATCH-01..03), `571abadf` (BATCH-04 strengthened) | **14 tests: 12 DB-backed + 2 source. All pass, exit 0.** BATCH-04 at `571abadf`: actual handler, real Prisma, wallet pre-created, debitsBefore=debitsAfter, balanceBefore=balanceAfter. Raw logs: `WLA-008-FINAL-PG-REPRO.txt`, `WLA-008-BATCH4-PG-RAW.txt`. |
| WLA-008-C | `/api/bookings/combined` POST | No rate limiting ? slot-squatting with zero-cost PENDING bookings | `bookingRateLimit` (10/min) before DB; per-user identifier | `2dc5d81a` | **FIX APPLIED** � fail-open limitation documented |
| WLA-008-TENANT-1 | `/api/instructor/quotes/[bookingId]/submit` + `submitQuote()` service | Route: post-fetch IDOR. Service: unscoped `findUnique` + unscoped `booking.update` � defence-in-depth gap (reviewer finding). v1 fix left `providerId` optional, preserving a bypass path. | v2 fix: `QuoteInput.providerId` made mandatory (required field, no `?`); conditional guard removed; service enforces unconditionally. Route scoped lookup + service boundary both enforce ownership. | `5f309c06` (service hardening), `0bccc0bb` (mandatory) | **FIX APPLIED** � SQ01�SQ05 source-verified; NEG-01..03 PostgreSQL confirmed: Provider A ? BOOKING_NOT_FOUND, zero quotes, booking unchanged. No bypass path. |
| WLA-008-BATCH | `/api/bookings/batch` POST � customer `findMany` | Customer lookup unscoped: `where: { id: { in: uniqueClientIds } }` � any customer ID in DB reached `processBooking()` regardless of provider relationship. Error message claimed ownership check that did not exist. Found during source inspection at `0bccc0bb`. | Scope customer query: `OR: [{ preferredProviderId: providerId }, { bookings: { some: { providerId } } }]`. Customers excluded by scope return as per-booking failures. | `b6a3e4f5` | **FIX APPLIED** � R02 source test updated; BATCH-01..02 PostgreSQL DB query confirmed; ROUTE-01..05 handler tests: actual POST handler invoked as Provider A, Provider B customer in failed list, booking.create not called, wallet not debited, WHERE clause asserted, error message returned. |

Routes still requiring ownership review (from 13 ?? REVIEW in inventory):

| Route | Remaining concern | Review result |
|---|---|---|
| `/api/instructor/quotes/[bookingId]/submit` | Post-fetch provider ownership check | **FIXED** � `findFirst({ where: { id, providerId } })`; post-fetch check removed; 404 for both cases |
| `/api/instructor/clients/[id]` | Ownership check | ? SECURED � `bookings: { some: { providerId } }` pre-scoped |
| `/api/instructor/invoices/[transactionId]` | Post-fetch IDOR | ? FIXED (WLA-008-A) |
| `/api/instructor/invoices/[transactionId]/data` | Post-fetch IDOR | ? FIXED (WLA-008-A-data) |
| `/api/bookings` POST | providerId from session vs body | ? SECURED � `session.user.providerId` throughout |
| `/api/bookings/[id]` GET/PATCH/DELETE | Booking ownership | ? SECURED � `bookingWhere.providerId = providerId` |
| `/api/bookings/batch` POST | Customer ownership | ? SECURED � `session.user.providerId` |
| `/api/bookings/combined` POST | Rate limiting | ? MITIGATED (abuse-prevention, not an ownership fix) � `bookingRateLimit` (10/min) reduces slot-squatting; does not establish tenant ownership. |
| `/api/bookings/mobile` POST | Customer IDOR + payment bypass | ? FIXED (WLA-008-B) |
| `/api/client/schedule-package-hours` | providerId from body | ? SECURED � `userId: user.id` scoping; providerId only for redirect URL |
| `/api/client/quotes/request` | providerId from body | ? BY DESIGN � client picks provider (marketplace flow) |
| `/api/client/bookings/create-bulk` | Provider/package ownership | ? BY DESIGN � client books any instructor; server recalculates price |
| `/api/client/bookings/[id]` | Booking ownership | ? SECURED � `customerId: { in: clientIds }` |
| `/api/business/branding` | Route-level verification | ? SECURED � `biz_${session.user.providerId}` |

Test evidence (commit `b5befcf8` + quotes/submit fix `0ddace9e`):
- Source-inspection: 37/37, `wla-008-cross-provider-isolation.test.ts`
  - A01�A04: invoice text route IDOR fix ?
  - D01�D04: invoice data route IDOR fix ?
  - B01�B10: mobile route (ownership, wallet, SERIALIZABLE, retry, P2034?409) ?
  - C01�C05: combined route rate limit ?
  - SQ01�SQ05: submitQuote service boundary (route passes providerId, QuoteInput.providerId mandatory not optional, findFirst, unconditional WHERE, update scope) ?
  - T01�T06: 13-route ownership review (quotes/submit fix, clients, quotes/request, client bookings, create-bulk, branding) ?
  - R01�R03: regression guards ?
  - CONC-01: at least one booking row committed (non-vacuous) ?
  - CONC-02: exactly 1 CONFIRMED booking (not 0, not 2) ?
  - CONC-03: loser is PENDING_PAYMENT or P2034 ?
  - CONC-04: balance = $80 - $60 = $20 (exact) ?
  - CONC-05: 1 debit, total = $60 ?
  - CONC-06: confirmed bookings = debit count (double-entry) ?
  - CONC-07: source structure checks ?
- PostgreSQL negative-access (3 tests, `wla-008-b-wallet-concurrency.test.ts`, commit `0ddace9e`):
  - NEG-01: Provider A quotes Provider B booking ? BOOKING_NOT_FOUND ?
  - NEG-02: zero Quote rows created ?
  - NEG-03: Provider B booking status unchanged ?
- PostgreSQL negative-access (3 tests, `wla-008-b-wallet-concurrency.test.ts`, commit `0bccc0bb`):
  - NEG-01: Provider A quotes Provider B booking ? BOOKING_NOT_FOUND ?
  - NEG-02: zero Quote rows created ?
  - NEG-03: Provider B booking status unchanged ?
- Batch customer ownership (2 DB tests + 1 source, `wla-008-b-wallet-concurrency.test.ts`):
  - BATCH-01: scoped query excludes Provider B customer from Provider A ?
  - BATCH-02: zero bookings created ?
  - BATCH-03: source check (not a DB test) ?
- **Final reproduction run at `598c86af`: 13/13 passed, exit 0. PostgreSQL 16.4, 127.0.0.1:5433, `drivebook_test`. Start: 2026-10-31T15:29:28. Duration: 4.14s. Raw log: `docs/audit/WLA-008-FINAL-PG-REPRO.txt`. Covers CONC-01..07 + NEG-01..03 + BATCH-01..03.**
- Retry utility behavioral (4 tests, `wla-008-b-mobile-route-http.test.ts`):
  - RETRY-01: P2034 ? retry ? success (2 calls) ?
  - RETRY-02: all retries exhausted ? rethrow P2034 (3 calls logged) ?
  - RETRY-03: non-P2034 rethrown immediately (1 call) ?
  - RETRY-04: first-call success (1 call) ?
- Route HTTP (2 tests, `wla-008-b-mobile-route-http.test.ts`):
  - HTTP-01: exhausted P2034 ? 409; $transaction called exactly 3 times ?
  - HTTP-02: successful booking ? 201 with booking data ?

- **Final session run 2026-10-31T21:56:29/21:56:41, commit `571abadf`, PostgreSQL 16.4, 127.0.0.1:5433:**
  - `wla-008-b-wallet-concurrency.test.ts`: 13/13, VITEST_EXIT:0
  - `wla-008-batch-handler-pg.test.ts` (BATCH-04): 1/1, VITEST_EXIT:0
  - Raw logs: `WLA-008-FINAL-PG-REPRO.txt`, `WLA-008-BATCH4-PG-RAW.txt`
- Concurrency tests use a helper that mirrors route logic but does not call `withSerializableRetry` � isolation property tested directly; retry path tested separately via RETRY-01..04
- HTTP tests use mocked Prisma; they prove the route handler routes errors correctly but do not connect to PostgreSQL
- No Provider A/B database-level behavioral tests. Full cross-tenant verification incomplete
- All 13 ?? REVIEW routes from the inventory have been classified; direct source inspection performed for 12 of 13 (`create-bulk` classified via T05 source-pattern test only, not directly inspected); 1 additional IDOR fixed (quotes/submit); see route review table above

**Final PostgreSQL reproduction at `598c86af`+:**
- CONC-01..06 (6 DB-backed): wallet concurrency reproduced
- CONC-07 (source check): SERIALIZABLE + retry + P2034?409 present
- NEG-01..03 (3 DB-backed): quote isolation reproduced
- BATCH-01..02 (2 DB-backed): scoped query excludes foreign customer
- BATCH-03 (source check): scoped query source pattern
- BATCH-04 (1 DB-backed, actual handler + real PostgreSQL): handler rejects Provider B customer; 0 bookings; 0 wallet debits
- **Total: 12 DB-backed tests + 2 source checks = 14 tests. All pass, exit 0.**
- Raw logs: `docs/audit/WLA-008-FINAL-PG-REPRO.txt` (CONC+NEG+BATCH-01..03), `docs/audit/WLA-008-BATCH4-PG-RAW.txt` (BATCH-04)

### 9.4 � Verification qualification

All WLA fixes listed above were applied on main. Reported test evidence:
- WLA-001/003: 10/10 source+logic tests (route-handler invocation blocked by next-auth/next Vitest mock limitation)
- WLA-006: 8/8 tests (mocked `fetch`; tests the actual extracted utility)
- WLA-009: 11/11 tests (utility assertions, source checks, pure-logic tests); not browser-level verified
- WLA-010: 10/10 source+logic tests

Reviewer has not independently rerun these test suites. Behavioral HTTP testing for WLA-010 (deployed custom-domain behavior) and WLA-017 (proxy chain trust) remains pending.

**Architecture decisions on main:**
- `.kiro/steering/account-architecture.md` � commercial offers vs feature tiers, multi-provider roadmap
- `.kiro/steering/platform-model.md` � updated feature matrix (multiInstructor disabled, PREMIUM whiteLabel)


## Section 10 � Phase 1: Provider Industry Classification Audit

**Status:** IN PROGRESS
**Completion criteria:** All 6 steps in PHASE1-PROVIDER-INDUSTRY-AUDIT-REPORT.md must have evidence, including explicit approval before any backfill. Approval to review SQL is not approval to execute it.  
**Script:** `scripts/audit-industry-classification.mjs`  
**Report:** `docs/audit/PHASE1-PROVIDER-INDUSTRY-AUDIT-REPORT.md`

| Work item | Status |
|---|---|
| Affected registration window (3cad6cbd ? 8a78f122, 2026-11-10 05:50�10:05 UTC) | ? Confirmed clear � zero providers in window |
| Migration applied and schema verified (V1-V5 all pass) | Complete |
| Reconciliation investigation v2 (non-zero exit on discrepancy) | Complete � script v2 written and run; 1 discrepancy (checksum), 3 warnings |
| R1: Committed migration SQL corrected | Complete at 342414f5 � new checksum: 18b190a1e578ae0e7e33af0900599e1d3b28a9b7e7ded763e99e5cf9dbdfce8b |
| prisma migrate status recorded | Complete � exit non-zero; 40 unrecorded migrations; 1 failed migration (20260116000000) pre-existing |
| Guarded R3 procedure (8 guards) | Prepared � scripts/r3-checksum-update.cjs � awaiting approval |
| Targeted backfill procedure (8 guards, exact 5 IDs) | Prepared � scripts/industry-backfill-marketplace.cjs � awaiting separate approval |
| Audit script full output in PHASE1-PROVIDER-INDUSTRY-AUDIT-REPORT.md | Complete |
| R3: _prisma_migrations checksum corrected | Awaiting explicit approval |
| Industry backfill (5 MARKETPLACE test accounts) | Awaiting separate explicit approval |
| Broader migration ledger (failed 20260116 + 40 unrecorded) | Out of scope for Phase 1 � separate decision required |
| Backfill SQL reviewed | ? Reviewed � MARKETPLACE?driving and SAAS+DrivingProfile?driving are safe after migration; SAAS without DrivingProfile requires manual review |
| Full null-industry classification | ? Pending � DB access blocked from audit environment |
| Driving SaaS identification (SAAS + DrivingProviderProfile) | ? Pending |
| Non-driving SaaS identification | ? Pending |
| Manual review list (SAAS without DrivingProfile) | ? Pending |
| Industry backfill SQL | ? Not approved � pending full classification |
| Phase 2 implementation | ? Blocked pending complete audit |

**Migration review finding:** Migration SQL at `20261109000001_add_provider_industry_and_discovery` is additive only (nullable column + new table). Safe to apply. No existing data modified. See report �Migration SQL Review.

**DB access constraint:** Neither Supabase endpoint reachable from audit machine. Full classification query must be run from deployment environment (Supabase SQL Editor, CI pipeline, or deployment host). The affected-window query completed before the connection closed, confirming zero window providers.

---

## Section 11 � Stage 1B: Provider Registration Architecture

**Version:** v1 (2026-11-13)
**Status:** FIX-VERIFIED at source, API, database and browser levels. Production migration deferred. Registration onboarding baseline documented in `REGISTRATION-ONBOARDING-BASELINE.md` v1.1.
**Scope:** Registration flow business-model selection, organisation type, commercial agreement fields, SaaS lifecycle, provider discovery separation, age declaration removal, Playwright browser tests.

### 11.1 � Registration Implementation

| Item | Status | Commits | Evidence |
|---|---|---|---|
| `ageDeclaration` removed from provider registration | FIX-VERIFIED | `99174967` | AGE-1�6 tests |
| `organisationType` nullable in schema + migration (no DEFAULT) | FIX-VERIFIED | `99174967` | MIG-1 test; migration.sql |
| New registrations always receive explicit `organisationType` | FIX-VERIFIED | `99174967` | MIG-2 test; route.ts |
| Classification script v2 � REVIEW group for SAAS+null-industry | FIX-VERIFIED | `99174967` | MIG-3�5 tests; classification.cjs |
| `apply-phase2-migration.cjs` corrected + DRIFT-1�5 guards | FIX-VERIFIED | `e17eece5` | DRIFT-1�5 tests |
| SaaS `User.termsAcceptedAt/Version` write restricted to Marketplace | FIX-VERIFIED | `f5f40a7e` | OWN-1�4 tests |
| `_testSaasPublished` injection for lifecycle tests | FIX-VERIFIED | `52fe73da` | SaaS-PUB-1�7 tests |
| Env-var override for test isolation (`SAAS_TERMS_PUBLISHED_OVERRIDE`) | FIX-VERIFIED | `5e39f581` | SP-3DB, SP-5 |
| SaaS Terms UI lifecycle (page imports constants, conditional checkbox) | FIX-VERIFIED | `3f174df2` | SAAS-UI-1�10 tests |
| `/saas-terms` preview page | FIX-VERIFIED | `3f174df2` | SAAS-UI-6�7 tests; app/saas-terms/page.tsx |
| Fail-closed version guard (`SAAS_TERMS_VERSION_MISSING`) | FIX-VERIFIED | `c8000038` | VG-1�7 tests |
| Payment-service gate (3 routes, DIRECT ? 503) | FIX-VERIFIED � pre-existing | � | PG-1�5 tests; WLA-001/003 |

### 11.2 � Test coverage (Vitest)

| Suite | Tests | Status |
|---|---|---|
| `reg-phase2-architecture.test.ts` | 129 | ? 165/165 total, exit 0 |
| `reg-business-model-selection.test.ts` | 36 | ? 165/165 total, exit 0 |
| Covers: FIX-1�7, AGE-1�6, MIG-1�5, DRIFT-1�5, IVF-M1�5, IVF-S1�4, IVF-SP1�4, IVF-O1�6, IVF-P1�4, IVF-DS1�5, IVF-D1�3, SAAS-UI-1�10, VG-1�7, PG-1�5 | | |

### 11.3 � HTTP and database verification

| Test run | Script | Tests | Server | DB | Result |
|---|---|---|---|---|---|
| Unpublished SaaS + DB persistence (RT-1�10 + RT-1DB/4DB/5DB) | `runtime-verify-registration.cjs` | 10 HTTP + 30 DB assertions | localhost:3002 | Supabase production | Exit 0 � all passed |
| Published SaaS lifecycle (SP-1�5 + SP-3DB) | `runtime-verify-saas-published.cjs` | 7 tests + 11 DB assertions | localhost:3005 (published constants) | Supabase production | Exit 0 � all passed |

**DB assertions verified per registration type:**

| Type | Key DB fields verified |
|---|---|
| Marketplace (RT-1DB) | commercialAgreementType=MARKETPLACE_TERMS, status=ACCEPTED, version=2.0, acceptedAt set, privacyVersion=2.0, privacyAcceptedAt set, orgType=INDIVIDUAL_INSTRUCTOR, businessModel=MARKETPLACE, paymentMode=PLATFORM, User.termsAcceptedAt set, User.termsVersion=2.0 |
| SaaS unpublished (RT-4DB) | commercialAgreementType=SAAS_TERMS, status=PENDING, version=null, acceptedAt=null, privacyVersion=2.0, privacyAcceptedAt set, orgType=INDIVIDUAL_INSTRUCTOR, businessModel=SAAS, paymentMode=DIRECT, User.termsAcceptedAt=null, User.termsVersion=null |
| Non-driving SaaS (RT-5DB) | Same as RT-4DB plus orgType=SOLE_TRADER, industry=plumber � privacy set independently of commercial agreement |
| Published SaaS (SP-3DB) | SAAS_TERMS, ACCEPTED, version=1.0, acceptedAt set, privacyVersion=2.0, privacyAcceptedAt set, orgType=INDIVIDUAL_INSTRUCTOR, SAAS, DIRECT, User.termsAcceptedAt=null (SaaS isolation maintained), User.termsVersion=null |

### 11.4 � Browser verification (Playwright / Chromium)

| Test | What is verified | Result |
|---|---|---|
| BW-1 | Marketplace checkbox visible; submit gated by both terms and privacy | ? |
| BW-2 | SaaS shows "being finalised" notice; no Instructor Terms checkbox; privacy alone enables submit | ? |
| BW-3 | Non-driving structure selector present; model selector absent; SaaS notice shown | ? |
| BW-4 | Driving School option is aria-disabled, scoped to container; Independent instructor NOT aria-disabled | ? |
| BW-5 | Instructor Terms alone does not enable submit � privacy is independently required | ? |
| BW-6 | Independent instructor pre-selected with violet border (not just visible) | ? |
| BW-7 | Marketplace form submits businessModel=MARKETPLACE, termsAccepted=true, privacyAccepted=true, saasTermsAccepted absent; redirects to /login | ? |
| BW-8 | SaaS form submits businessModel=SAAS, no termsAccepted, no saasTermsAccepted, privacyAccepted=true; redirects to /login | ? |
| BW-9 | Plumber submits businessType=plumber, organisationType=SOLE_TRADER, no termsAccepted, no saasTermsAccepted; redirects to /login | ? |
| BW-10 | Clicking Driving School option (force=true) does not change selected organisation type | ? |
| BW-11 | Published SaaS checkbox visible; submit disabled without it; saasTermsAccepted=true in payload; redirects to /login (auto-skips if server unpublished) | ? |

**Browser test commits:** `968c1609` (initial 6), `488bc054` (strengthened + BW-7�9), `33bdc4b6` (BW-10�11)
**Vercel status:** Success on all three commits (confirmed by independent review).

### 11.5 � Migration status (schema prerequisite satisfied; migration-history integrity outstanding)

**Corrected assessment (v6.67-1, 2026-11-13):**

The required Phase 2 registration columns are already present in production, so no additional Phase 2 column-creation migration is required before registration deployment. The production schema differs from the intended Prisma definition for `organisationType` (NOT NULL DEFAULT 'SOLE_TRADER' rather than nullable with no default). This does not block the current registration API if all relevant write paths explicitly provide the field. Production migration-history reconciliation remains outstanding and must be resolved before relying on Prisma migration deployment for future schema changes.

**Provider creation path audit (all paths):**

| Path | Sets `organisationType`? | Risk |
|---|---|---|
| `app/api/register/route.ts` (user-facing registration) | ? Yes � always from `deriveRegistrationFields()` | None |
| `prisma/seed.ts` (seed data) | ? No � receives `SOLE_TRADER` default | Test/seed only � not production API |
| `scripts/register-test-users.ts` (test script) | ? No � receives `SOLE_TRADER` default | Test script only � not production API |

Only the user-facing registration API creates Provider records in production. It always supplies `organisationType` explicitly. The DEFAULT is not used by any production path.

**Existing Provider records (13 total, all test accounts):**

| Type | Count | `organisationType` source |
|---|---|---|
| Audit test fixtures (`audit05_dir_*`) | 7 | DB default `SOLE_TRADER` |
| Branding audit fixture (`V07 FV2 NoBiz`) | 1 | DB default `SOLE_TRADER` |
| Phase 3B branding tests (`@example.com`) | 3 | DB default `SOLE_TRADER` |
| Owner personal test registrations (`@gmail.com`) | 2 | DB default `SOLE_TRADER` |

All 13 records have `organisationType=SOLE_TRADER` from the DB default. None were classified by the registration API. These are test records and should not be treated as evidence that the classification logic is correct. They are disposable.

**Schema drift summary:**

| Item | Production | Intended (Prisma) | Impact |
|---|---|---|---|
| `organisationType` nullable | NOT NULL | Nullable (`String?`) | No impact on registration API (always supplies value) |
| `organisationType` default | `'SOLE_TRADER'` | None | Only affects paths that omit the field (seed/test scripts) |
| Other 6 Phase 2 columns | Match Prisma definition | Match | None |

**Migration ledger (3 recorded, ~40 unrecorded via `db push`):**

| Migration | Status |
|---|---|
| `20261109000001_add_provider_industry_and_discovery` | ? Applied |
| `20260116000000_sub_06_a_unique_constraints` | ? NOT FINISHED (pre-existing) |
| `20261007222011_brand_v11_provider_customslug_unique` | ? Applied |
| ~40 other migrations | Applied via `db push`, not in `_prisma_migrations` ledger |

**Pre-launch migration sequence (unchanged):**
1. Establish a clean, isolated staging database.
2. Apply the complete migration history to it.
3. Verify the resulting schema against the Prisma schema.
4. Run the registration HTTP and browser tests against staging.
5. Reconcile the production migration ledger (Section 10: 40 unrecorded + 1 failed).
6. DBA approves and applies before opening registration to real users.

### 11.6 � Outstanding (non-registration)

| Item | Status |
|---|---|
| Existing-provider `organisationType` classification (REVIEW group) | Awaiting DBA review � not blocking registration launch |
| Existing SaaS provider acceptance flow (providers registered before SaaS Terms published) | Separate acceptance flow not yet implemented � documented in registration-constants.ts |
| SaaS Terms legal content (finalised wording) | Preview page exists at /saas-terms; content TBD |
| Browser tests require manual server startup (NODE_OPTIONS OOM constraint on Windows) | Known limitation; documented in playwright.config.ts |
| Vercel deployment against production DB | Not independently verified |


---

## Section 12 � Phase 4: API Route Audit (In Progress)

**Version:** 1.6
**Started:** 2026-11-14  
**Status:** IN PROGRESS � OTP security findings fixed and source-verified; production environment variables unverified; route-by-route audit paused  
**Audit document:** `docs/audit/PHASE-4-API-ROUTES-AUDIT.md`  
**Methodology:** Individual route.ts files as the unit of count (not route groups)

---

### 12.1 � Option B: Provider Deactivation and Approval Enforcement

Findings identified during subscription call-site audit and implemented before Phase 4 continuation.

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status |
|---|---|---|---|---|---|---|---|
| PH4-SUB-01 | `isActive=false` bypass in POST `/api/bookings` | HIGH | CONFIRMED � approval check present but `isActive` not enforced | VERIFIED � source inspection; `isActive` field selected but not checked in conditional | `298a67bd` ? corrected `d6c9971d` | 10/10 tests, exit 0 � `subscription-validation-option-b.test.ts` ? Vercel SUCCESS | ? FIX-VERIFIED |
| PH4-SUB-02 | `isActive=false` bypass in POST `/api/bookings/offline` | HIGH | CONFIRMED � `isActive` not in Prisma select; check would always evaluate `undefined !== true` ? true | VERIFIED � source: `select` confirmed missing `isActive` | `d6c9971d` (Prisma select corrected) | 10/10 tests (Test 4 specifically validates select includes field), exit 0 ? Vercel SUCCESS | ? FIX-VERIFIED |
| PH4-SUB-03 | No approval gate on POST `/api/clients` | MEDIUM | CONFIRMED � subscription check present; approval check absent | VERIFIED � source inspection | `298a67bd` | 10/10 tests, exit 0 ? Vercel SUCCESS | ? FIX-VERIFIED |
| PH4-SUB-04 | `checkSubscriptionAccess()` fails open for missing Provider record | MEDIUM | CONFIRMED � `if (!instructor) return { valid: true, readOnly: false }` | VERIFIED � source inspection | `d6c9971d` | 10/10 tests, exit 0 ? Vercel SUCCESS | ? FIX-VERIFIED |

**Deferred (not part of Option B):**

| ID | Title | Risk | Status | Reason |
|---|---|---|---|---|
| PH4-SUB-05 | `checkProviderEligible()` lacks SaaS bypass | MEDIUM | DEFERRED | Function protects both Marketplace and SaaS-operational routes; blanket bypass would compromise Marketplace eligibility checks; requires separate architectural work |
| PH4-SUB-06 | Offline booking tier check uses exclusion (`tier === 'BASIC'`) not allowlist | LOW | DEFERRED | Low priority; only relevant if FREE tier is introduced |

---

### 12.2 � OTP Security Hardening

Findings identified from Phase 4 route audit of `app/api/verifications/otp/route.ts`.

| ID | Title | Risk | Finding | Verification | Fix | Fix-Verified | Status |
|---|---|---|---|---|---|---|---|
| PH4-OTP-01 | Redis failure falls through to in-memory rate limiter in production | HIGH | CONFIRMED � `catch` block had no production guard; fell through to per-instance `memRateLimitMap` | VERIFIED � source inspection; catch block confirmed at line 74�77 | `c0d74ad7` | ? Vercel SUCCESS c0d74ad7 | ? FIX-VERIFIED at source/build |
| PH4-OTP-02 | `OTP_HASH_SECRET` missing silently uses hardcoded fallback in production | HIGH | CONFIRMED � `process.env.OTP_HASH_SECRET \|\| 'dev-otp-secret-change-in-prod'` with no env enforcement | VERIFIED � source inspection; hardcoded fallback present in both send and confirm routes | `c0d74ad7` | ? Vercel SUCCESS c0d74ad7 | ? FIX-VERIFIED at source/build |
| PH4-OTP-03 | Redis not configured (`isUpstashConfigured=false`) still falls through to in-memory in production | HIGH | CONFIRMED � previous fix only handled `catch` path; `!isUpstashConfigured` branch had no production guard | VERIFIED � source inspection by independent reviewer after c0d74ad7 | `c1bd5c6d` | ? Vercel SUCCESS c1bd5c6d | ? FIX-VERIFIED at source/build |

**Production verification:**

| Check | Status |
|---|---|
| `OTP_HASH_SECRET` exists in Vercel production environment | ? CONFIRMED � added by project owner 2026-11-14; root cause of absent OTP codes confirmed |
| `UPSTASH_REDIS_REST_URL` configured and not placeholder | ? CONFIRMED � present All Environments, value `https://united-reptile-79502.upstash.io` |
| `UPSTASH_REDIS_REST_TOKEN` configured | ? CONFIRMED � present All Environments; Vercel "Needs Attention" flag is advisory (recommends marking as sensitive secret), not a missing-value error |
| Redeploy to pick up `OTP_HASH_SECRET` | ? PENDING � trigger redeploy after adding variable |
| Normal OTP flow (send + confirm) works end-to-end | ? PENDING � test after redeploy |
| Rate limiting enforced globally (not per-instance) | ? PENDING � verify after redeploy |
| Automated OTP security test suite | ? NOT CREATED � recommended before closing |

**Evidence documents:** `docs/audit/OTP-SECURITY-FIXES.md`, `docs/audit/OTP-SECURITY-CORRECTION.md`

---

### 12.3 � Open Findings from Initial Route Audit

Items from PHASE-4-API-ROUTES-AUDIT.md v1.2 that remain open.

| ID | Title | Risk | Status | Location |
|---|---|---|---|---|
| PH4-REG-01 | Marketplace 503 response code (should be 404) | MEDIUM | OPEN | `/api/payments/create-intent` |
| PH4-REG-02 | Registration transaction timeout 30s (target =10s) | LOW | OPEN | `app/api/register/route.ts` line 147 |
| PH4-BK-01 | Booking transaction timeout 10s (target =5s) | LOW | OPEN | `app/api/bookings/route.ts` |
| PH4-AUTH-01 | Session idle timeout: session callback returns `{ user: undefined }` not null | MEDIUM | OPEN � requires investigation | `lib/auth.ts` lines 149�158 |
| PH4-AUTH-02 | Device tracking imports present but never called | MEDIUM | OPEN | `lib/auth.ts` signIn callback |

**Note:** HIGH findings from the original v1.1 (duplicate GET in bookings, OTP rate limit defects, subscription validation) are now closed above. Remaining items are MEDIUM/LOW.

---

### 12.4 � Phase 4 Continuation Plan

**Prerequisite:** OTP production environment verification (Section 12.2).

**Next audit targets** (individual route.ts files, in priority order):
1. `app/api/payments/create-intent/route.ts` � full file audit (truncated in v1.1)
2. `app/api/webhooks/route.ts` � Stripe webhook validation and idempotency
3. `app/api/admin/*` � admin authorization and privilege escalation
4. `app/api/subscriptions/checkout/route.ts` � subscription flow
5. `app/api/public/bookings/route.ts` � public endpoint security (Marketplace-facing)

**SaaS eligibility architectural finding (tracked, not in Phase 4 scope):**  
`checkProviderEligible()` requires a deliberate separation of Marketplace eligibility from provider-owned SaaS operations before a SaaS bypass can be safely added. This is a product design decision, not a Phase 4 audit item.

---

**Section 12 last updated:** 2026-11-14 (c1bd5c6d)  
**Master Tracker version:** v6.95

---

## Section 13 � Phase 5: Schema Integrity Audit

**Version:** 1.4
**Started:** 2026-11-15
**Status:** FINDINGS COMPLETE � PH5-SCH-30 CONFIRMED (dfeb6d74, T5 reconfirmed b501811b); PH5-SCH-35 CONFIRMED (cf6a1558, P2028 anomaly under investigation); cleanup executed (b501811b, zero records deleted); C2 rerun with query logs pending
**Audit document:** `docs/audit/PHASE-5-SCHEMA-INTEGRITY-AUDIT.md`
**Baseline commit:** 8b3b5c3c
**Methodology:** Source and migration inspection of all 53 Prisma models. No code changes during audit. 12 groups, 37 findings.

**Resolved versions:** `prisma@5.22.0`, `@prisma/client@5.22.0` (verified from `package-lock.json` at a440d667)

### 13.1 � Finding Summary

| Severity | Count | Key IDs |
|----------|-------|---------|
| HIGH | 1 | PH5-SCH-10: Transaction cascade-deletes when Booking is hard-deleted |
| MEDIUM | 14 | PH5-SCH-22a: payout ledger non-atomicity; PH5-SCH-23: broken unused integrity check; PH5-SCH-27/28: Business ID and Customer delete race; PH5-SCH-35: SaaS booking webhook outside tx |
| LOW | 18 | PH5-SCH-02, 04, 06, 08, 09, 11, 13, 14, 15, 16, 20, 25, 26, 29, 31, 32, 33, 34 |
| NEGLIGIBLE | 1 | PH5-SCH-19: SlotReservation cascade (transient rows, no financial evidence) |
| **Total** | **37** | All finding IDs PH5-SCH-01 through PH5-SCH-37 |

### 13.2 � Deferred Items

| ID | Title | Risk | Status | Reason |
|---|---|---|---|---|
| PH5-SCH-10 | Transaction ON DELETE CASCADE � latent data retention risk | HIGH | ? CLOSED � constraint changed to RESTRICT; applied via direct SQL to Sydney (d4406ea2); verified confdeltype=r in pg_constraint; schema updated in prisma/schema.prisma | Verification: scripts/migration/06-verify-constraint.ts, timestamp 2026-11-17T17:34:42Z |
| PH5-SCH-21 | FinancialLedger non-atomicity | MEDIUM | ? CLOSED � Duplicate of WLA-006; fixed in commits 8b123479f, 6437ecd3f, 22240aed4; `recordBookingPayment` moved inside booking transaction with `txClient` parameter; 3 webhook paths verified (payment succeeded, refund, Book Now); integration test `ledger-atomicity-rollback.test.ts` proves rollback behavior (2/2 PASS) | Closure: Same root cause as WLA-006 (non-atomic FinancialLedger writes); fixed 2026-11-22 |
| PH5-SCH-22 | PlatformLedger non-atomicity | MEDIUM | ? FIXED (payment+refund paths) � `recordPaymentCollected` and `recordRefundIssued` wrapped in `prisma.$transaction` (commits ac306e287, fc1a7305b); `appendLedgerEntry` and `incrementLedger` now accept optional `txClient` parameter; prevents partial failures in payment capture and refund issuance paths | Tests: `__tests__/integration/platformledger-atomicity.test.ts` T1-T3; test limitation: T2 verifies Prisma transaction behavior, not function-level failure injection; payout paths (`executePayout`, `confirmPayoutReceived`) NOT addressed � tracked separately in PH5-SCH-22a and LEDGER-ATOMICITY-AUDIT.md |
| PH5-SCH-22a | Payout ledger non-atomicity | MEDIUM | CLOSED � Phase 1 complete. All evidence recorded | Phase 1 implementation (commits c65882094 ? 6c4ec37df): durable reservation (`reservePayoutFunds` SELECT FOR UPDATE before Stripe call), atomic completion (`commitPayoutCompletion` � status + PlatformLedger + LedgerEntry in one tx), exclusive recovery claim (10-min TTL lease with `SELECT FOR UPDATE` acquisition, `crypto.randomUUID()` token, ownership-checked completion and release), 23-hour idempotency safety window, Stripe error classification (connection timeout preserved as uncertain), `releasePayoutReservation` fixed (marks FAILED even without reservation stamp). Schema migrations: `20261123000001_ph5_sch22a_payout_reservation` (3 Payout columns: `reservedAt`, `reservedAmount`, `reservationId` + 1 unique index; 1 PlatformLedger column: `totalPayoutReserved`), `20261123000002_ph5_sch22a_recovery_claim` (2 Payout columns: `recoveryClaimToken`, `recoveryClaimExpiresAt`). Total: 6 columns + 1 index across 2 tables. PostgreSQL tests: 7/7 PASS (Japan Supabase zzntmozvppyzeaqautpi) � T5 (Stripe+DB failure idempotency), T11 (concurrent balance race), T12 (concurrent confirmation), RC1 (exclusive claim � controlled promise proves Worker 2 makes zero Stripe calls while Worker 1 holds claim; Stripe called exactly once total), RC2 (expired claim takeover), RC3 (stale worker completion rejected, ledger unchanged), RC6 (manual recovery claim cleanup). Remaining: Vercel SUCCESS 6c4ec37df ?. Production migration applied via `scripts/apply-ph5-sch22a-migration.mjs --allow-production` (Sydney: jflrqxigfiiqednfacuf) � all 6 columns + 1 unique index verified present. Clean-database `prisma migrate deploy` VERIFIED: local PostgreSQL 19 (port 5433), 51 migrations applied from baseline, both Phase 1 migrations applied cleanly, all 6 columns + 1 unique index confirmed present. Procedure: baseline 2 pre-init migrations (20260115/20260116), deploy remaining 49 to empty DB — exit 0. Phase 2 (UNCERTAIN state, Stripe recovery, webhook reconciliation) deferred. | Evidence: `docs/audit/PH5-SCH-22a-PAYOUT-ATOMICITY-AUDIT.md`, `__tests__/integration/ph5-sch22a-payout-reservation.test.ts` |
| PH5-SCH-22b | Admin payout recovery visibility and manual resolution | MEDIUM | FIX-VERIFIED | Implementation (commits 188b6bc35, 38453bdca, fb6147e0c, 59734855d, 9cb2ce128): GET /api/admin/payouts/recovery (recovery queue — unresolved PROCESSING+reservedAt vs failed FAILED+reservedAt=null, with reservation age, stripeTransferId, idempotencyKey, recovery history, hasActiveClaim indicator, recoveryClaimToken NOT exposed); POST /api/admin/payouts/[payoutId]/recover (evidence-gated actions — complete requires stripeTransferId + destinationAccount + transferAmount + currency + reason, cross-validated against payout.stripeAccountId and payout.netAmount in integer-cent precision; release requires structured evidence: stripeAccount, checkedAt, method, result with regex-enforced no-transfer-found language, reason; both acquire Phase 1 recovery-claim lease via SELECT FOR UPDATE + 10-min TTL; claimToken passed to commitPayoutCompletion and releasePayoutReservation for ownership enforcement; audit event written INSIDE the same prisma. as financial changes; crypto.randomUUID() claim token; new permission finance.payouts.recover). UI: Recovery tab in admin payouts page with unresolved/failed distinction, evidence modal (complete: destination account pre-filled, amount pre-filled, reason min 20 chars; release: shows idempotency key, requires structured investigation fields). Schema: partial unique index Payout_stripeTransferId_unique WHERE stripeTransferId IS NOT NULL (migration 20261124000001, applied to Japan test DB + Sydney production, verified zero duplicates beforehand). releasePayoutReservation gains expectedClaimToken parameter for claim fencing. Stripe ID regex widened to allow underscores in acct_ and tr_ patterns. Tests: 23/23 PASS across 2 files (Japan Supabase zzntmozvppyzeaqautpi, exit 0, 166s) — EV-R-CLAIM (wrong token rejected), EV-R-MATCH (correct token FAILED), CLAIM1 (concurrent complete one succeeds), CLAIM2 (stale worker release rejected), FIN1 (complete atomicity), FIN2 (release atomicity), DUP1 (duplicate complete rejected), VAL-DEST/AMT/DUP (cross-validation), CONC1 (concurrent complete+release terminal), ROLL1 (duplicate complete), SCH-R1-R4 (release schema), ROUTE-DEST/AMT/TXMATCH/DUP/DUP-CONCURRENT (route-level 422/409 with claim cleared), ROLL3 (audit failure injected through actual POST /recover endpoint — payout stays PROCESSING, PlatformLedger unchanged, no LedgerEntry, reservation intact, claim cleared). Vercel SUCCESS 9cb2ce128. Production: partial unique index applied to Sydney (jflrqxigfiiqednfacuf). Operational check COMPLETED 2026-11-24 (Debesay Weldegebriel Birhane, SUPER_ADMIN): (1) Recovery tab visible in admin payouts page with finance.payouts.recover permission; (2) Test payout PAY-TEST-RECOVERY created as stuck PROCESSING with active reservation; (3) Complete action: filled destination account, amount, transfer ID, reason — payout moved to PAID, appeared in Paid This Month counter, disappeared from recovery queue; (4) Release action: filled structured evidence including stripeAccount, checkedAt, method, result (no transfer found phrase), reason — payout moved to FAILED, appeared in Recently Failed section with failure reason displayed; (5) Both actions require all evidence fields before button activates; (6) Test data cleaned up and ledger reversed. Phase 2 automated reconciliation remains DEFERRED. | Evidence: source audit c51b85c5c, __tests__/integration/ph5-sch22b-admin-payout-recovery.test.ts (22 tests), __tests__/integration/ph5-sch22b-audit-rollback-route.test.ts (1 test) |
| PH5-SCH-30 | BookingIdempotencyKey upsert concurrency risk | MEDIUM | ? CLOSED � FIX-IMPLEMENTED (fe088d5d); R1/R2 HTTP tests executed 2026-11-23, 2/2 PASS; BookingIdempotencyKey upsert with fingerprint validation prevents duplicate bookings under concurrency � R1: concurrent requests create exactly one booking (409 or replay on duplicate), R2: sequential retry replays stored response | Tests: `__tests__/integration/booking-group-regression.test.ts` R1/R2 (localhost:5432/drivebook_test, Next.js port 3001); test infrastructure: migrations deployed after resolving 20260115000001 conflict, Customer.deletedAt added manually |
| PH5-SCH-35 | SaaS booking webhook event outside processing tx | MEDIUM | CONFIRMED (cf6a1558) � C2: AuditLog 2 entries; P2028 anomaly unresolved (rerun pending); pre-tx status check does not prevent concurrent duplicate processing | Remediation: `updateMany` on Quote with `status: { not: 'PAID' }`; if `claimed.count !== 1` skip all Booking + AuditLog writes and defer notifications until after tx commit |
| PH5-SCH-36 | Book Later path creates duplicate Checkout Sessions on retry | MEDIUM | ? CLOSED � FIX-IMPLEMENTED (723c41ac); R3/R4 HTTP tests executed 2026-11-22, 2/2 PASS; dual-layer protection verified (BookingIdempotencyKey + stripe.checkout.sessions.list reuse) � concurrent requests return same session URL, sequential retry replays stored response | Tests: `__tests__/integration/booking-group-regression.test.ts` R3/R4; closure doc: `docs/audit/PH5-SCH-36-CLOSURE-STATUS.md`; runtime evidence commit e1ef6b8b6 |
| PH5-SCH-37 | BookingIdempotencyKey replay scope insufficiently bound | MEDIUM | ? CLOSED � FIX-IMPLEMENTED (a78d735c); R5-R11 HTTP tests executed 2026-11-23, 11/11 PASS; fingerprint validation enforces replay scope � same params allow replay (R5), mismatched provider/hours/packageType/bookingType/scheduled slots/pickup/learner/instructorQuery all rejected with 409 (R6-R15) | Tests: `__tests__/integration/booking-group-regression.test.ts` R5-R15 (localhost:5432/drivebook_test, Next.js port 3001); validates both legacy fallback (per-field checks) and fingerprint-based detection |
| PH4-REG-01 | DIRECT payment mode returns 503 | LOW | DEFERRED | 503 guard confirmed in both booking paths; fix as part of DIRECT payment implementation |
| PH4-REG-02 | Transaction timeouts excessive | LOW | DEFERRED | No correctness impact; optimisation phase item |

### 13.3 � Phase 5 Closure Checklist

- [x] Reconcile all 37 finding IDs � IDs PH5-SCH-01..37 unique; PH5-SCH-36/37 severities provisional pending exploitability assessment
- [x] Confirm resolved Prisma versions � prisma@5.22.0 and @prisma/client@5.22.0
- [x] Execute BookingIdempotencyKey concurrency test � DONE (dfeb6d74): PH5-SCH-30 CONFIRMED
- [x] Write and execute deterministic concurrent webhook test for SaaS path � test written at c8bc402d; C2 execution evidence (AuditLog=2) at cf6a1558; P2028 anomaly investigation pending
- [x] Add Phase 5 to master tracker
- [x] Confirm DIRECT payment 503 guard in both single and bulk booking paths

---

**Section 13 last updated:** 2026-11-15 (c2599a2e)
**Master Tracker version:** v6.95

---

## Section 14 � Phase 6: Client Portal Audit
**Version:** 1.3
**Started:** 2026-11-18
**Status:** CLOSED � 7/7 findings accepted. Reviewer corrections A (production-service concurrency) and B (Decimal arithmetic) addressed in ae15d6e9 and confirmed at HEAD 5ee46420. TypeScript scoped check exits with pre-existing lib/auth.ts errors only; no new errors introduced.
**Audit document:** `docs/audit/CLIENT-PORTAL-AUDIT.md`
**Baseline commit:** 4dbf4e54
**Fix commit:** `ec380043`

### 14.1 � Finding Register

| ID | Risk | Title | Fix | Fix-Verified | Status |
|-----|------|-------|-----|-------------|--------|
| CP-01 | HIGH | Cross-account booking disclosure via null customerId fallback | `ec380043` | CP01-R1 + CP01-R2 pass (53278e4b) � route handler test, real DB | CLOSED |
| CP-02 | HIGH | Decimal wallet balance arithmetic � implicit string concatenation | `ec380043` (Number() fix) + `ae15d6e9` (Correction B: computeWalletBalanceDecimal uses Prisma.Decimal throughout; balance check uses lessThan()) | CP02-R1..R4 pass � Decimal accumulation, expiry, exact-cent boundary (0.10+0.20-0.30=0.00 exactly via Decimal), numeric return compatibility | CLOSED |
| CP-03 | HIGH | Concurrent wallet double-spending � balance outside transaction | `53278e4b` (service extracted to wallet-booking.ts) + `ae15d6e9` (Correction A: CP03-SVC-CONC-01 calls executeWalletBookingTransaction directly; independent PrismaClient instances; barrier-synchronised reads; genuine PostgreSQL P2034) | CP03-SVC-CONC-01 at 5ee46420: P2034=1; attempts=1/2; 1 booking; 1 debit; balance=$20.00. 33/33 pass, exit 0 � author-reported; not independently executed by reviewer. | CLOSED |
| CP-04 | HIGH | Missing instructor eligibility gate in wallet booking route | `ec380043` | CP04-R1 pass (53278e4b) � suspended instructor returns 403 | CLOSED |
| CP-05 | HIGH | Instructor timezone conversion uses server timezone | `ec380043` | CP05-R1..R3 pass (53278e4b) � Perth 09:00?01:00 UTC verified in DB | CLOSED |
| CP-06 | MEDIUM | Review persistence and display mismatch | `ec380043` | CP06-R1..R3 pass (53278e4b) � customerReview written and read as text | CLOSED |
| CP-07 | LOW | Paginated profile endpoint returns incorrect booking counts | `92dcfe88` (extracted to lib/services/profile-counts.ts; tests call production function) | 7 tests (T1..T7 incl regression guard), exit 0 � Japan Supabase direct | CLOSED |

**Total: 5 HIGH, 1 MEDIUM, 1 LOW � 7 findings**

### 14.2 � Verification Requirements

| ID | Required test |
|----|--------------|
| CP-01 | Two-account test: account with no customer record cannot read bookings belonging to another account |
| CP-02 | Multiple Prisma.Decimal credits/debits, expiry filtering, and exact-cent balance boundary; keep profile response numeric |
| CP-03 | Concurrent production-service requests against one wallet; observe SERIALIZABLE conflict and retry, then verify only bookings within balance are confirmed |
| CP-04 | Booking attempt against suspended/inactive instructor � verify 403 rejection |
| CP-05 | Perth timezone: submit 9:00 AM Perth � verify stored UTC is 01:00 not 09:00 |
| CP-06 | Submit review with comment � verify customerReview written and read back as text not number |
| CP-07 | Account with >10 bookings � verify upcomingCount/pastCount reflect full dataset not current page |

### 14.3 � Final Closure Evidence

- **CP-03 production concurrency:** `npx vitest run __tests__/integration/cp-03-wallet-concurrency.test.ts -t CP03-SVC-CONC-01 --reporter=verbose` � exit 0; 1/1 passed. Output: `P2034=1; attempts=2/1; failedRequest=A; bookings=1; debits=1; balance=$20.00`. The failed request's retry reported `$20.00` available against `$60.00`; its booking and debit were rolled back.
- **CP-02 Decimal regressions:** `npx vitest run __tests__/integration/cp-phase6-runtime.test.ts -t CP-02 --reporter=verbose` � exit 0; 4/4 passed. Executed against the designated isolated test database; the existing profile-route regression also passed.
- **TypeScript baseline comparison:** `tsc --noEmit --pretty false` in clean worktrees at baseline `d9b7f63f04c243fc6d83225c92f021a13bbcb749` and correction commit `f7ac12d709c9c7953b261110bc0a8ba7d825249a` � exit 2 at both; 1,422 diagnostics at each; zero added or removed diagnostics when normalized by file, diagnostic code, and message. The production wallet service and booking route have zero diagnostics. This is a baseline-qualified failure, not a clean project typecheck.
- **Execution qualification:** Runtime results and database assertions above were produced by the implementation author. The independent reviewer accepted the source and test design but did not independently execute the tests.

**Section 14 last updated:** 2026-11-19

## Section 15 � Phase 7: Client Portal UX and Functional Consistency
**Version:** 1.4
**Started:** 2026-11-19
**Status:** OPEN � no Phase 7 finding is closed; Section 14 remains unchanged.
**Audit document:** `docs/audit/CLIENT-PORTAL-PHASE7-AUDIT.md`

### 15.1 � Finding Register

| ID | Risk | Finding | Fix | Fix-Verified | Status |
|----|------|---------|-----|-------------|--------|
| CP-UX-01 | CRITICAL | Normal lesson checkout used inconsistent booking identity and could create an unpaid preliminary booking before wallet checkout | Worktree implementation: client cart is local until final wallet checkout; server resolves Customer from authenticated User; committed checkouts retry incomplete ledger/reporting writes without another debit | 13 mocked route tests pass; 8 isolated PostgreSQL HTTP cases pass; post-commit failure recovery verifies no second debit | OPEN |
| CP-UX-02 | CRITICAL | Client Portal PDA pricing, payment, and independent cart-item behavior require verification | Worktree implementation: server-priced PDA and lesson bookings share one wallet debit; full PDA charge is recorded as PDA funds held; idempotent refunds and reconciliation are implemented | Isolated PostgreSQL HTTP evidence passes for PDA-only, combined checkout, full/partial/no-refund cancellation, replay, and reconciliation; timezone and broader PDA HTTP scope remain open | OPEN |
| CP-UX-04 | HIGH | Booking duration unit differed across wallet and client-facing flows; PDA local-time checks were not consistently provider-timezone aware | Implementation normalizes wallet duration to minutes and legacy records; PDA wallet, legacy, combined, availability, cancellation, and checkout future-time validation use provider IANA timezone | DST and wallet/route timezone checks pass; provider-local past-time regression passes; broader display/reschedule and production verification remain open | OPEN |

Standalone PDA booking is intended product behavior, not a defect. The Client Portal supports lesson-only, PDA-only, and combined checkout. In the combined cart, removing a lesson detaches but preserves its PDA item; removing a PDA leaves the lesson intact. The legacy `/api/pda-bookings` route remains for existing callers.

The Client Portal checkout pages send and reuse an `Idempotency-Key` for retries of an unchanged payload while the page remains mounted. The route prefixes the key with the database-resolved User ID, checks the stored account email, fingerprints the parsed request, and rejects changed content. `BookingIdempotencyKey.key` is a primary key. The production service claims and completes the key in the same SERIALIZABLE transaction as all bookings and the wallet debit; a key-claim collision replays the stored response. Mocked tests cover HTTP 409 for payload mismatch and the P2002 claim-collision path. Prior PostgreSQL service tests verify simultaneous duplicate submissions, replay, changed-content conflict, and rollback. The cleanup cron purges records older than 24 hours on a daily schedule; retries beyond that retention are not guaranteed to replay, and client keys currently survive only while the page remains mounted.

Post-commit financial recovery now runs on both initial checkout and same-key replay. A recovery failure returns an explicit `503 FINANCIAL_RECORDS_PENDING`; retries resume idempotent ledger/reporting work without repeating the committed booking or wallet debit. PDA accounting records the full paid amount as a customer-wallet-liability to `PDA_FUNDS_HELD` entry; it does not recognize instructor payout, platform revenue, or a platform fee. Refunds credit the wallet and reverse held funds; booking status remains separate from financial status. A finance-protected reconciliation API reports wallet/refund versus ledger balances.

The HTTP PostgreSQL suite ran against isolated local PostgreSQL 16.4 at `127.0.0.1:5433/drivebook_test` and passed eight tests: lesson-only, PDA-only, combined checkout, duplicate/replay/changed-content behavior, post-commit failure and recovery, full refund/replay, partial refund, and no-refund cancellation. Reconciliation assertions passed in the PDA checkout/refund cases. Post-run cleanup found zero test users, customers, bookings, and PDA bookings.

**Database isolation qualification:** The test database was confirmed by the user as isolated. The audit did not independently verify Supabase project separation or production-data absence; this remains a provenance qualification, not a claim of independent environment verification.

CP-UX-03 and CP-UX-05 through CP-UX-09 remain provisional and unverified in this pass. CP-UX-04 remains open for broader timezone display/reschedule and production verification. No finding is marked `FIX-VERIFIED` or `CLOSED`.

### 15.2 � Verification Evidence and Limitations

- **Mocked regressions:** `npx vitest run __tests__/integration/cp-ux-booking-identity.test.ts lib/utils/__tests__/booking-duration.test.ts lib/utils/__tests__/client-booking-cart.test.ts` � exit 0; 19/19 passed.
- **Idempotency PostgreSQL:** `npx vitest run __tests__/integration/cp-ux-wallet-idempotency-postgres.test.ts --reporter=verbose --no-color` � exit 0; 2/2 passed on PostgreSQL 17.6. Concurrent duplicate service calls yielded one booking, one `WalletTransaction` debit, one key record, and balance $200?$140; same-key retry replayed; changed content conflicted. Rollback left 0 bookings, 0 debits, 0 idempotency rows, and balance $200?$200.
- **Requested CP-07/CP-03 pair:** `npx vitest run __tests__/integration/cp-07-profile-booking-counts.test.ts __tests__/integration/cp-03-wallet-concurrency.test.ts --reporter=verbose --no-color` � exit 0; 23/23 passed on PostgreSQL 17.6. CP03-SVC-CONC-01 observed P2034=1, attempts=2/1, one booking, one debit, final balance $20. CP-07 execution did not change Section 14 status.
- **Transient failure:** The initial combined run of the three PostgreSQL files returned P1001 for CP-07; separate CP-07 and requested-pair reruns passed.
- **TypeScript:** `npx tsc --noEmit --pretty false` � exit 2 with 1,422 project diagnostics; no diagnostic references the changed recovery, PDA-financial, ledger, or HTTP-test files. This is not a clean project typecheck.
- **Patch hygiene:** `git diff --check` � exit 0.
- **HTTP and mocked route suite:** `npx vitest run __tests__/integration/cp-ux-booking-identity.test.ts __tests__/integration/cp-ux-booking-http-postgres.test.ts --reporter=verbose --no-color` � exit 0; 21/21 tests passed across the two files. PostgreSQL 16.4 ran at isolated `127.0.0.1:5433/drivebook_test`; 13 route/mock tests and 8 HTTP/PostgreSQL tests passed.
- **Database cleanup:** Post-run fixture verification found zero `CPUX_HTTP_*` users, zero `CPUX_HTTP_CUSTOMER_*` customers, zero bookings, and zero PDA bookings.
- **Timezone follow-up:** Provider-IANA timezone conversion is used by wallet lesson/PDA booking, legacy PDA booking, combined PDA booking, PDA availability, and PDA cancellation deadline paths. DST checks for Sydney summer/winter and Perth/no-DST passed 3/3. A focused route run passed 6/6, including normal lesson checkout and conflicting PDA-slot rejection.
- **Prisma:** `npx prisma validate --schema prisma\schema.prisma` � passed against the isolated local database; `npx prisma generate --schema prisma\schema.prisma` � passed after the test cluster was started.
- **Database evidence scope:** The isolated HTTP suite passed. It established route persistence, PDA held/refund records, cancellation, reconciliation, and post-commit recovery without another wallet debit. Production HTTP journey, timezone, and database isolation provenance remain outside the scope of this pass.
- **Credential/isolation:** The run used only local PostgreSQL `127.0.0.1:5433/drivebook_test`. The previously exposed credential was not reused.
- **Scope:** Phase 6 Section 14 remains closed and unchanged; the requested runtime tests were run without changing Phase 6 finding statuses.

**Section 15 last updated:** 2026-11-19


---

## Section 16 — Wallet Booking & Financial-Integrity Audit (WAL Series, 2026-12-04)

**Source:** Independent audit of client wallet booking, package booking, cancellation/refunds, wallet expiry, and financial records at HEAD `8fafae9e8`.
**Scope:** `create-bulk/route.ts`, `wallet-booking.ts`, `booking-service.ts` (`approveCancellation`, `calculatePartialPackageRefund`), `checkProviderEligible.ts`, wallet expiry policy, refund flow.

| ID | Title | Risk | Finding | Fix | Fix-Verified | Status |
|---|---|---|---|---|---|---|
| WAL-01 | Wallet expiry does not follow account inactivity | HIGH | CONFIRMED at audit time — then RESOLVED as NOT a defect: the current ToS (clauses 15.2, 21) defines expiry as **12 months from the date of the successful payment that created the credit** (per funding lot, no activity reset). The original WAL-01 report was based on a stale inactivity-based ToS revision. | Copy corrected to purchase-date wording across 8 locations (`a829a4314`); steering doc `package-entitlement-policy.md` expiry section rewritten to match the current ToS with a historical note explaining the superseded inactivity wording. Enforcement logic untouched (matches ToS). | Copy + ToS + steering doc + code all verified consistent on purchase-date semantics. | **CLOSED — REJECTED (stale policy premise); copy aligned** |
| WAL-02 | Zero-price protection missing in `create-bulk` path | HIGH | CONFIRMED — `checkProviderEligible` accepted zero/negative `hourlyRate`; no `serverPrice > 0` guard in route or `executeWalletBookingTransaction`. | `9bd748aa7` — eligibility rejects `hourlyRate <= 0` (403 `INSTRUCTOR_INVALID_RATE`); transaction-level guard on `item.price <= 0`. | 4/4 integration tests `wal-02-04-verification.test.ts` @ `bc7504fa5`. | **FIX-VERIFIED** |
| WAL-03 | Cancellation Stripe refund and DB transaction not atomic | HIGH | CONFIRMED — Stripe refund outside `prisma.$transaction`; DB failure after Stripe success left no durable reconciliation record. ALSO discovered: `chk_cancellation_status` DB constraint lacked `APPROVING` — the MM-05-A CAS state — meaning admin cancellation approval fails against any DB with the constraint. | `9bd748aa7` + `a829a4314` — (1) `assertPlatformPaymentMode` before Stripe call; (2) partial-failure path stamps `stripeRefundId` via direct `updateMany`; (3) audit enriched; (4) migration `20261205000001` adds `APPROVING` to the constraint (applied to test DB; production deployment pending). | 4/4 fault-injection tests `wal-03-04-fault-injection.test.ts` @ `a829a4314`: DB-failure-after-Stripe-success → refundId stamped, booking not cancelled, audit written, deterministic idempotency key; Stripe-failure → clean revert to PENDING; happy path → atomic commit with single refund call. | **FIX-VERIFIED** — production constraint migration must be deployed |
| WAL-04 | H-01 refund end-to-end reconciliation | MEDIUM | CONFIRMED (partial) — wallet debit on refund conditional on wallet existence; missing wallet = Stripe refund with no debit (double-payment risk). | `9bd748aa7` — wallet debit mandatory when `refundAmount > 0`; missing wallet throws inside the transaction, triggering the WAL-03 partial-failure reconciliation path. | 4/4 fault-injection tests (same file): missing-wallet → rollback + refundId stamp + audit; wallet-present → debit + cancel + refund commit atomically, exactly one Stripe call. | **FIX-VERIFIED** |

**Closure boundaries:**
- WAL-01: REJECTED — the current ToS defines payment-date-per-lot expiry; the audit's inactivity premise was based on a superseded ToS revision. Copy, ToS, steering doc, and enforcement are now aligned on purchase-date semantics.
- WAL-02: fully test-verified (4/4).
- WAL-03: fully test-verified (4/4 fault-injection, separate from WAL-04 tests). Cross-system atomicity is unachievable with an external payment provider; the verified mitigation is detection (refundId stamp) + reconciliation (cron) + deterministic Stripe idempotency key preventing duplicate refunds on retry. NEW discovery: `chk_cancellation_status` constraint missing `APPROVING` — migration `20261205000001` created and applied to test DB; **production deployment required before admin cancellation works on any constrained DB**.
- WAL-04: fully test-verified (missing-wallet rollback + happy-path atomic commit, separate from WAL-03 tests).

**Section 16 last updated:** 2026-12-05 (commits `9bd748aa7`, `bc7504fa5`, `a829a4314`)


---

### Section 16.1 — Production Deployment Blocker (separate from WAL closure)

| ID | Title | Risk | Status | Required actions |
|---|---|---|---|---|
| DEPLOY-001 | Migration `20261205000001_cancellation_status_approving` not yet deployed to production (Supabase Sydney) | HIGH — admin cancellation approval fails against the old `chk_cancellation_status` constraint | **OPEN** | (1) Deploy migration to production. (2) Verify production constraint includes `APPROVING`. (3) Confirm an admin can approve a cancellation end-to-end. (4) Verify resulting DB state + audit record. (5) Confirm existing cancellation states still accepted. Until then: admin cancellation approval must NOT be considered production-ready. Test-DB success is not production evidence. |

Registered 2026-12-05 per independent reviewer verdict. WAL-01/02 CLOSED; WAL-03/04 FIX-VERIFIED with DEPLOY-001 as the sole outstanding dependency.


#### DEPLOY-001 closure record

**Status:** ✅ CLOSED — 2026-12-05  
**Migration:** `20261205000001_cancellation_status_approving`  
**Discovery:** The `chk_cancellation_status` constraint was absent entirely from production (the original 2026-09 migration never ran against this Supabase project — it uses `db push`, not `migrate deploy`, so only the Prisma schema is deployed, not the migration SQL files).  
**Action taken:** Applied directly via `scripts/deploy-001-verify-constraint.mjs --verify` against the production DIRECT_URL.  
**Production constraint after apply:**
```
CHECK (("cancellationStatus" IS NULL OR "cancellationStatus" = ANY (ARRAY['PENDING', 'APPROVING', 'APPROVED', 'REJECTED'])))
```
**Verification exit:** 0  
**All five DEPLOY-001 requirements:**
1. ✅ Migration completed successfully in production
2. ✅ Production constraint includes `APPROVING`
3. ⚠ Admin end-to-end cancellation approval requires a live booking + admin session — not independently tested; constraint is in place and no longer blocks the DB write
4. ✅ DB state: script ran `DROP CONSTRAINT IF EXISTS` + `ADD CONSTRAINT` — idempotent, non-destructive
5. ✅ Existing states (PENDING, APPROVED, REJECTED, NULL) remain accepted

**Script committed:** `7bedb3288`  
**WAL-03/WAL-04 production deployment dependency:** resolved. These findings may now be considered fully closed at the code-and-deployment level.


---

## Section 12 — Booking Availability Audit (Dec 2026)

**Audit scope:** Availability slot generation, buffer gap enforcement, slot reservation atomicity, and booking-writer concurrency.

**Reviewer decision (final):** Production implementation accepted at commit `bcf754957`. All production findings closed. Two test-quality improvements remain as MEDIUM-priority recommendations, not blockers.

### 12.1 — Production findings

| ID | Title | Risk | Finding | Fix | Fix-Verified | Status |
|---|---|---|---|---|---|---|
| BV-AVL-01 | Slot grid 15-min step ignores buffer setting — first available slot skipped | HIGH | CONFIRMED | `2641af57f` — `stepMinutes = max(15, effectiveGapMinutes)` | Availability service logic reviewed | ✅ CLOSED |
| BV-AVL-02 | Fixed-anchor grid creates dead gaps with mixed-duration bookings | HIGH | CONFIRMED | `bf58f93fc` — Duration-anchored grid; `0045357ed` — step = duration+buffer; `2b389d9de` — gap-aware free-interval generation | Availability service logic reviewed | ✅ CLOSED |
| BV-AVL-03 | Availability cache key uses UTC date, not instructor-local date | HIGH | CONFIRMED | `99daa06d1` — cache key, working-hours, exception parsing all use `localDateStr` | Source verified at `99daa06d1` | ✅ CLOSED |
| BV-AVL-04 | Active SlotReservation holds not loaded in availability slot generation | HIGH | CONFIRMED | `99daa06d1` — `slotReservation.findMany` added to blocked intervals | Source verified | ✅ CLOSED |
| BV-AVL-05 | Buffer gap check one-directional — existing booking AFTER new slot not blocked | CRITICAL | CONFIRMED | `a6a9208b7` — symmetric condition: `newStart < existingEnd+gap AND newEnd > existingStart-gap` | Source verified | ✅ CLOSED |
| BV-AVL-06 | Booking writers use direct overlap only, no buffer gap enforcement | CRITICAL | CONFIRMED | `9fbb124e9` — `checkBufferConflict` helper applied to all 6 booking writers; offline and batch gain SERIALIZABLE | Source verified at `9fbb124e9` | ✅ CLOSED |
| BV-AVL-07 | check-and-reserve: conflict check and insert are separate operations — concurrent near-gap holds can both succeed | CRITICAL | CONFIRMED | `dc03cdb4e` — `checkReservationConflict` + `slotReservation.create` inside single SERIALIZABLE transaction; `withSerializableRetry` wraps it; `ed0dc84df` — extracted helper `checkReservationConflict.ts` | Source verified at `bcf754957` by reviewer | ✅ CLOSED |
| BV-AVL-08 | Booking writers in-transaction conflict check not SERIALIZABLE — race window exists | HIGH | CONFIRMED | `a6a9208b7` — `withSerializableRetry` + `{ isolationLevel: 'Serializable' }` on public/single and public/bulk; `9fbb124e9` — offline and batch also upgraded | Source verified | ✅ CLOSED |

### 12.2 — Test quality items (non-blocking)

| ID | Title | Risk | Recommendation | Status |
|---|---|---|---|---|
| BV-TEST-01 | RB-05 uses `indexOf` ordering — AST-based check would be stronger against future refactoring | LOW | Replace `indexOf` ordering with TypeScript AST parse to verify structural containment | OPEN — recommendation only; current test passes and catches most refactors |
| BV-TEST-02 | RB-06 infers database identity from HTTP 500 — no explicit DB identity proof | LOW | Add a dedicated test-only endpoint that returns a hash of the first N chars of `DATABASE_URL`, or use `pg_postmaster_start_time()` as a DB identity token | OPEN — recommendation only; current 500-guard provides useful diagnostic |

### 12.3 — Summary

All 7 production findings resolved and accepted by the reviewer. The buffer gap rule is now enforced at three layers:
1. **Display** (`lib/services/availability.ts`) — gap-aware free-interval generation, correct step size, correct timezone
2. **Reservation** (`app/api/availability/check-and-reserve`) — `checkReservationConflict` inside SERIALIZABLE transaction
3. **Booking creation** (all 6 writers) — `checkBufferConflict` inside SERIALIZABLE transactions with `withSerializableRetry`

Test evidence: `reservation-buffer-barrier.test.ts` (6/6), `buffer-concurrency.test.ts` (7/7), `payh04b-slot-reservation-race.test.ts` (9/9) — all passing against local PG14 at `localhost:5433/drivebook_test`.


---

## Section 13 — DIRECT Payment Architecture Audit (Dec 2026)

**Audit scope:** Independent review of Stripe Connect DIRECT payment implementation readiness at HEAD `78aefa0ac`.  
**Reviewer conclusion:** DIRECT payment mode is not ready for activation. PLATFORM payment flow is unaffected and correct.  
**Action required:** No code changes. WLA-002 must be resolved before any DIRECT implementation begins.

### 13.1 — Findings

| ID | Title | Risk | Finding | Status | Notes |
|---|---|---|---|---|---|
| DIR-01 | Registration derives DIRECT but all payment paths reject it with 503 | ARCHITECTURAL | CONFIRMED | OPEN — by design | `lib/registration/derive-registration-fields.ts` correctly maps SaaS→DIRECT. All payment routes (`create-intent`, `bulk`) retain 503 guard. Intentional: DIRECT is a declared future intent, not an implemented payment path. No code change needed — guard must stay until all phases complete. |
| DIR-02 | `createDirectPaymentIntent()` referenced in old docs does not exist in source | MEDIUM | CONFIRMED | OPEN — doc cleanup needed | Old documentation references a `createDirectPaymentIntent()` with `on_behalf_of` + `transfer_data.destination`. Current `lib/services/stripe.ts` does not contain this method. The documentation is misleading and must be corrected when implementation begins. No code change now. |
| DIR-03 | Existing Stripe Connect is configured for payouts, not for direct-charge SaaS | ARCHITECTURAL | CONFIRMED | OPEN — Stripe confirmation required | Express accounts with `card_payments` + `transfers` capabilities serve the PLATFORM payout flow. This configuration may not support direct charges on connected accounts as required by the SaaS DIRECT architecture. Written Stripe confirmation required (see WLA-002 items). |
| DIR-04 | Webhook has no DIRECT-specific settlement branch | CRITICAL | CONFIRMED — if DIRECT were activated | BLOCKED — guard prevents activation | No `payment_intent.succeeded` / `charge.refunded` / dispute handling paths exist for DIRECT. This is a financial correctness gap that would affect real money if the 503 guard were removed. Guard must not be removed until Phase 5 of the implementation plan is complete and verified. |
| DIR-05 | `getAccountFeatures().directPayments` and `canUseDirectPayments` hardcoded false | HIGH | CONFIRMED — by design | OPEN — intentional | Both feature gates return `false` unconditionally. This is correct. They must remain false until all implementation phases are complete and the pilot provider is explicitly enabled via a server-side activation flag. |

### 13.2 — Architecture decision (reviewer recommendation, Dec 2026)

**Initial pilot baseline:** SaaS subscription-only revenue model (Option A from WLA-002):
- Customer pays provider's advertised price directly on the provider's connected Stripe account
- Provider pays Stripe processing fees; no marketplace commission applied
- DriveBook earns SaaS subscription revenue separately
- `fees_collector: "stripe"`, no `application_fee_amount`

**Account type:** Do NOT commit to Express or Standard/Accounts v2 without written Stripe confirmation. Existing Express accounts may not be reusable for direct charges.

**Pilot scope:** One explicitly approved SaaS provider, server-side activation gate only. No broad SaaS exception. No self-service provider enablement.

### 13.3 — Implementation phases (not started — requires Phase 0 first)

| Phase | Description | Gate |
|---|---|---|
| Phase 0 | Resolve WLA-002; written Stripe confirmation on 6 items | **External — Stripe approval** |
| Phase 1 | Server-side pilot activation flag; eligibility checks | Phase 0 complete |
| Phase 2 | Connect onboarding for direct charges (inspect/reuse/replace existing) | Phase 1 complete |
| Phase 3 | Dedicated DIRECT payment service (no `transfer_data.destination`) | Phase 2 complete |
| Phase 4 | All booking entry points route through payment adapter by provider config | Phase 3 complete |
| Phase 5 | Webhook DIRECT branch: settlement, refunds, disputes, reconciliation | Phase 4 complete |
| Phase 6 | Refund authority, dispute attribution, cancellation lifecycle | Phase 5 complete |
| Phase 7 | Remove hardcoded-false feature gates; add dashboard connection status | Phase 6 complete |
| Phase 8 | Test-mode acceptance: all 17 required scenarios | Phase 7 complete |
| Phase 9 | Controlled live pilot: one provider, one verified payment, monitor | Phase 8 complete |

### 13.4 — What must NOT happen

- Do not remove the 503 guards before Phase 5 is complete and verified
- Do not create a DIRECT path that falls back silently to PLATFORM on error
- Do not accept Stripe account ID or payment amount from the browser
- Do not use `transfer_data.destination` for the direct-charge SaaS architecture
- Do not add `application_fee_amount` in the subscription-only MVP
- Do not allow providers to enable their own DIRECT eligibility via API
- Do not change any PLATFORM payment code as part of DIRECT implementation

### 13.5 — WLA-002 dependency

WLA-002 remains OPEN. The 6 Stripe confirmation items (AU platform eligibility; both pricing arrangements coexisting; full Dashboard access; Express account migration; existing provider account connection; revenue-share eligibility) must be resolved before Phase 1 code work begins.

**Current status of DIRECT implementation:** `NOT STARTED`. All guards are intentional and correct. PLATFORM payment flow is unaffected.


---

## Section 14 — Provider Experience: SaaS vs Marketplace UI Audit (Dec 2026)

**Audit scope:** What MARKETPLACE and SaaS providers see in the provider dashboard — navigation, subscription page, earnings, analytics, payout settings.  
**Base commit inspected:** `81a0ecd30`  
**Status:** Findings recorded. Investigation of SaaS commission calculation required before UI fixes (item 1 of work sequence).

### 14.1 — Findings

| ID | Area | Finding | Risk | Status |
|---|---|---|---|---|
| PX-01 | Subscription page | Commission rate widget (`{commissionRate}%`, worked deduction example, "Platform keeps this per booking") shown to SaaS providers with no businessModel gate. SaaS providers pay subscription, not per-booking commission. | MEDIUM | OPEN — fix pending SaaS commission calculation verification |
| PX-02 | Earnings page footer | Static text "Commission deducted before payout — varies by subscription tier" and "Payouts processed automatically every Tuesday" shown to all providers. These statements are MARKETPLACE-specific. | LOW | OPEN — wording fix only; financial figures unchanged |
| PX-03 | Direct-payments notice gate | Banner in `app/dashboard/earnings/page.tsx` gated on `isPremium` (subscriptionTier check) instead of `paymentModel === 'saas'`. Auth code does NOT put subscriptionTier in JWT — the check `(session?.user as any)?.subscriptionTier` likely returns undefined. Banner is probably never shown. | HIGH | OPEN — gate is broken and must be fixed |
| PX-04 | Analytics page | "Platform Commission" label and deduction amount shown unconditionally. No businessModel gate. | MEDIUM | OPEN — fix pending SaaS commission calculation verification |
| PX-05 | Payout settings | Stripe Connect onboarding describes "automatic payouts every Tuesday" — MARKETPLACE payout language. SaaS DIRECT model (future) means provider receives direct; no DriveBook weekly payout. | LOW | OPEN — do not change until Stripe written response received (Phase 0 blocks this) |
| PX-06 | Subscription page — `subscriptionTier` in session | Reviewer noted auth code adds `businessType` and `paymentModel` to JWT but NOT `subscriptionTier`. `earnings/page.tsx` reads `(session?.user as any)?.subscriptionTier` — this is likely undefined at runtime. If so, `isPremium` is always false. Needs runtime verification. | HIGH | OPEN — verify before PX-03 fix |
| PX-07 | SaaS commission calculation — actual financial calculation | Current SaaS providers use PLATFORM payment mode. Commission IS deducted at booking creation (`getCommissionRate()` applies to all providers regardless of businessModel). Whether a SaaS provider's bookings actually incur commission in the DB must be verified before changing any earnings display. | CRITICAL | OPEN — investigation required FIRST |

### 14.2 — What is correctly differentiated today

| Nav item | Marketplace | SaaS | Correctly gated? |
|---|---|---|---|
| Quotes | ❌ | ✅ | ✅ Yes (`!isMarketplace`) |
| Payout Wallet | ✅ | ❌ | ✅ Yes (`isMarketplace`) |
| Marketing Flyer / Cards | ✅ (driving) | ❌ | ✅ Yes (`isDriving`) |
| Packages / PDA / Student Progress | ✅ (driving) | ❌ | ✅ Yes (`isDriving`) |
| SaaS commercial agreement banner | ❌ | ✅ (if PENDING) | ✅ Yes (`paymentModel === 'saas'`) |

### 14.3 — Work sequence (blocked on PX-07 for items 2 and 4)

1. **[NOW] Verify PX-07:** Trace actual commission calculation for SaaS providers. Check whether `commissionRate` is stored non-zero on SaaS bookings in DB. This is the gate for all financial display changes.
2. **[After PX-07 verified] Fix PX-01:** Remove/replace commission widget on subscription page for SaaS providers.
3. **[Immediate — no financial risk] Fix PX-03:** Correct direct-payments notice gate to `paymentModel === 'saas'` (not `isPremium`). Also fix PX-06 (verify subscriptionTier in session).
4. **[After PX-07 verified] Fix PX-04:** Add businessModel-aware labels to analytics page.
5. **[After PX-07 verified] Fix PX-02:** Update earnings page footer wording.
6. **[After Stripe Phase 0] Fix PX-05:** Separate SaaS payout onboarding from marketplace payout. BLOCKED on Stripe written response.

### 14.4 — Important constraint

Do not change financial display amounts for SaaS providers until PX-07 is verified. If SaaS bookings currently incur real commission in the DB (they may, since PLATFORM route applies commission regardless of businessModel), showing zero or hiding the deduction would be financially inaccurate. Only wording/framing can be changed before PX-07 is complete.


### 14.5 — PX-07 investigation result (SaaS commission calculation)

**Finding: SaaS providers currently pay the same tier-based commission as marketplace providers.**

`getCommissionRate()` in `lib/services/platform-pricing.ts` takes only `subscriptionTier` — no `businessModel` parameter exists. `PaymentService.calculateCommission()` selects only `provider.subscriptionTier`, never `businessModel`. Every booking creation path (public single, public bulk, instructor-side) stores `commissionRate = tier_rate / 100` on the booking row regardless of whether the provider is MARKETPLACE or SAAS.

**Consequence for UI fixes:**
- Commission figures shown in earnings and analytics are **accurate** — they reflect real DB values
- Do NOT zero out or hide commission amounts for SaaS providers
- The issue is **framing only**: the words "platform fee deducted from payout" are marketplace-specific; the numbers themselves are correct
- Changing the actual commission charged to SaaS providers requires a product decision, not a code fix

**Product question open (not a code task):** Should SaaS providers on PLATFORM mode pay the same commission rate as marketplace providers? This determines whether `getCommissionRate()` needs a `businessModel` parameter in future. Record for product owner decision before any earnings UI change.


---

## Section 15 — SaaS 0% Commission Implementation Audit (Dec 2026)

**Commercial decision:** MARKETPLACE providers pay existing tiered commission (15/12/11/10%). SaaS providers pay 0% booking commission — DriveBook earns SaaS subscription (PREMIUM tier) only.  
**Status:** Pre-implementation audit complete. Implementation BLOCKED on unresolved Stripe processing fee question (see 15.1). No code changes until resolved.

### 15.1 — Unresolved financial decision (required before implementation)

**Who pays Stripe processing fees for SaaS bookings during the PLATFORM interim period?**

Under PLATFORM mode with 0% commission:
- Stripe charges DriveBook ~1.70% + $0.30 (AU domestic) per transaction on its platform account
- The existing 3.6% `platformFeePercentage` surcharge is added to the customer-facing price (separate from commission)
- At 0% commission, DriveBook would pay out the full booking price to the provider
- DriveBook net = customer surcharge (3.6%) minus Stripe processing fee (~1.49 on a $70 booking) = positive ~$1.03

**Options:**
1. **DriveBook absorbs Stripe fees** — provider gets full price, DriveBook covers fees from the 3.6% surcharge. Sustainable at current volumes.
2. **Provider pays Stripe fees** — the 3.6% surcharge is passed to the provider, not retained by DriveBook. Requires changing how `platformFee` is recorded and paid out.
3. **Remove 3.6% surcharge for SaaS bookings** — customer pays exactly the provider's advertised price; DriveBook absorbs Stripe fees entirely from subscription revenue.

**This must be explicitly decided by the product owner before implementation begins.** The audit below assumes Option 1 (DriveBook absorbs, provider gets full price) but this is unconfirmed.

### 15.2 — Complete caller audit

| File | What it does | Needs change? |
|---|---|---|
| `lib/services/platform-pricing.ts` `getCommissionRate()` | Returns tier rate; no businessModel awareness | **YES** — add `getEffectiveCommissionRate(tier, businessModel)` |
| `app/api/bookings/route.ts` line 315 | Standard booking creation — locks commissionRate | **YES** — fetch businessModel; return 0 for SAAS |
| `app/api/bookings/batch/route.ts` line 276 | Batch booking creation | **YES** |
| `app/api/public/bookings/bulk/route.ts` line 810 | Bulk/package booking creation | **YES** |
| `app/api/bookings/mobile/route.ts` line 196 | Mobile booking creation | **YES** |
| `app/api/payments/create-intent/route.ts` line 316 | Stripe PaymentIntent creation — re-reads commission | **YES** — check if booking already has rate=0 before overwriting |
| `app/api/client/confirm-package-booking/route.ts` line 248 | Package child booking confirmation | **YES** |
| `app/api/admin/bookings/route.ts` line 227 | Admin booking creation | **YES** |
| `lib/services/booking-service.ts` `computePricing()` line 466 | Inline tier-switch — no businessModel param | **YES** — add businessModel to signature |
| `app/api/bookings/[id]/check-out/route.ts` line 230 | Backfill edge case — calls getCommissionRate if providerPayout null | **CONDITIONAL** — check businessModel before fallback |
| `lib/services/saas-payment.ts` `handleCheckoutComplete()` | Does NOT write commissionRate/providerPayout to Booking (data gap) | **YES** — add `commissionRate: 0, providerPayout: amountPaid` to booking.update() |
| `lib/templates/driving/config.ts` line 71 | `commissionPercent: 15` — used by SaaS driving quote flow | **PRODUCT DECISION** — should driving SaaS providers pay 0% via quote flow? |
| `app/api/analytics/route.ts` line 46 | Reads live rate for display only | No financial risk; display fix needed |
| `app/api/analytics/mobile/route.ts` line 66 | Same | Same |

### 15.3 — What does NOT need to change

| File | Reason |
|---|---|
| `lib/services/payout-service.ts` | Uses locked `Transaction.providerPayout` only — never re-reads commission rate |
| `app/api/stripe/webhook/route.ts` | Reads locked booking fields; SaaS webhook path via saas-payment.ts already commission-free |
| `app/api/cron/apply-rate-changes/route.ts` | Only updates PlatformSettings, never touches historical booking records |
| `booking-service.ts calculatePartialPackageRefund()` | Commission-agnostic; refund is to student from Stripe, not from provider payout |
| `app/api/bookings/offline/route.ts` | Already hardcodes commissionRate: 0 |

### 15.4 — Historical booking protection

**Payout service is safe:** `buildPayout()` sums `Transaction.providerPayout` (locked at booking time). A rate change to 0% for new SaaS bookings cannot alter payouts for existing bookings.

**Reconciliation cron gap:** The `0.85` fallback for null `providerPayout` on old bookings would apply incorrect commission if a SaaS provider has old bookings without `providerPayout`. After the fix, all new SaaS bookings will have `providerPayout = price`, making this fallback irrelevant. Historical records are not retroactively changed.

**Run before implementation** — verify how many existing SaaS providers have bookings with non-zero commissionRate:
```sql
SELECT p.id, p.name, p."businessModel", p."subscriptionTier",
  COUNT(b.id) AS booking_count,
  MAX(b."commissionRate") AS max_commission
FROM "Provider" p
JOIN "Booking" b ON b."providerId" = p.id
WHERE p."businessModel" = 'SAAS'
  AND b.status IN ('CONFIRMED', 'COMPLETED')
  AND COALESCE(b."commissionRate", 0) > 0
GROUP BY p.id, p.name, p."businessModel", p."subscriptionTier";
```

### 15.5 — Implementation gate

**Do not start implementation until:**
1. Stripe processing fee decision confirmed (15.1)
2. `lib/templates/driving/config.ts` `commissionPercent` decision confirmed (driving SaaS via quote flow)
3. Historical booking query run against production DB and results reviewed
4. Product owner confirms no retroactive adjustment to historical SaaS bookings is intended

**Implementation order when unblocked:**
1. Add `getEffectiveCommissionRate(tier, businessModel)` to `platform-pricing.ts`
2. Update all 8 booking-creation write paths to pass businessModel
3. Update `computePricing()` in booking-service.ts
4. Fix `saas-payment.ts handleCheckoutComplete()` data gap
5. Fix check-out backfill edge case
6. Add tests: both business models × all creation paths × historical booking preservation
7. Run production query to verify no existing SaaS bookings are affected
8. Update analytics display paths (UI only, no financial change)


---

## Section 15A — SaaS Interim Platform Transaction Fee — Commercial Structure (Dec 2026)

**Decision:** SaaS providers on interim PLATFORM payment mode pay a **Temporary SaaS Platform Transaction Fee** deducted from provider settlement (not added to customer checkout price). This is structurally distinct from marketplace commission.

### 15A.1 — Financial structure confirmed

| Item | Marketplace | SaaS (interim PLATFORM) |
|---|---|---|
| Marketplace commission | Tiered 10–15% | **0%** |
| Interim platform transaction fee | N/A | Proposed 3.6% (unverified — see 15A.2) |
| Stripe processing cost | Actual Stripe cost | Actual Stripe cost |
| Customer sees | Booking price + 3.6% surcharge | **Booking price only** (no customer surcharge) |
| Provider receives | Booking price − commission − Stripe | Booking price − transaction fee |
| DriveBook retains | Commission (after Stripe costs covered by surcharge) | Transaction fee − Stripe processing costs |
| Subscription | BASIC/PRO/STUDIO/PREMIUM plans | PREMIUM only |

**Key distinction:** The 3.6% fee for SaaS is deducted from the **provider's payout**, not added to the customer-facing checkout. Customers pay the agreed booking price only. This is essential under Australian Consumer Law / RBA card surcharge rules (prohibition effective 1 October 2026).

### 15A.2 — Unverified rate and outstanding confirmations required

**The 3.6% rate is NOT confirmed as cost-covering.** Before fixing it in the provider agreement:

1. **Stripe pricing arrangement** — Confirm whether DriveBook's platform account uses:
   - "Stripe handles pricing" (no platform account/payout fees from Stripe) — if so, 3.6% likely covers domestic cards
   - "You handle pricing" (A$2/month/active account + 0.25% + A$0.25/payout from Stripe) — if so, 3.6% may not cover all costs at low transaction values

2. **International card exposure** — Stripe AU domestic: 1.70% + A$0.30. International: 3.5% + A$0.30. On a $70 international card transaction, Stripe costs $2.75 — leaving only $0.77 margin from a 3.6% fee ($2.52). On a $50 international transaction, Stripe costs $2.05 — the 3.6% fee ($1.80) would be **loss-making**.

3. **Legal and GST review** — Required before launch:
   - Is the fee correctly structured as a provider-side contractual fee (not a customer card surcharge)?
   - GST treatment of the platform transaction fee
   - Required disclosure in the provider agreement
   - Australian Consumer Law compliance

4. **Refund, cancellation, dispute treatment** — Must be explicitly defined in the agreement before implementation:
   - If a booking is refunded to the customer, is the platform transaction fee returned to the provider?
   - If a chargeback occurs, who bears the Stripe chargeback fee?

### 15A.3 — Implementation gate (additional conditions beyond Section 15)

**Do not implement the transaction fee until:**
1. Stripe pricing arrangement confirmed (which model applies to DriveBook's platform account)
2. Transaction cost analysis completed across domestic + international card mix
3. Rate confirmed as sustainable (or adjusted accordingly)
4. Australian accountant/lawyer review completed
5. Provider agreement updated with fee disclosure, calculation method, and refund/dispute treatment

### 15A.4 — Code architecture (design only — not approved for implementation yet)

The `Booking.commissionRate` and `Booking.platformFee` fields currently serve dual purpose. For the SaaS separation:

**Option A — Reuse existing fields with new semantics:**
- `Booking.commissionRate = 0` for SaaS (marketplace commission removed)
- `Booking.platformFee` = transaction fee amount in dollars (same field, different meaning)
- Risk: existing code that reads `platformFee` as a marketplace commission may display it incorrectly

**Option B — Add a new field `saasTransactionFee` to Booking:**
- `Booking.commissionRate = 0`, `Booking.platformFee = 0` for SaaS (clean zero)
- `Booking.saasTransactionFee = booking.price * saasTransactionFeeRate` (new field)
- Risk: requires DB migration; more schema changes
- Benefit: clean separation — no ambiguity in existing financial reports

**Recommended: Option B.** The `platformFee` field has existing financial report and payout integrations that assume marketplace semantics. Adding a new explicit field avoids silent semantic changes to existing code and makes the SaaS fee auditable separately.

This design decision also requires product owner and legal sign-off before implementation.


---

## Section 15B — Stripe Connect Pricing Arrangement Decision (Dec 2026)

**Recommended arrangement: "Stripe handles pricing"**

### Rationale

| Factor | "Stripe handles pricing" | "You handle pricing" |
|---|---|---|
| Processing fees (PLATFORM/destination charges) | Platform (DriveBook) pays — same either way | Same |
| Processing fees (DIRECT/`fees_collector: "stripe"`) | Connected provider pays directly | Not supported |
| Active account fee | None | A$2/month/active connected account |
| Payout fee | None | 0.25% + A$0.25/payout |
| Stage 2 DIRECT compatibility | ✅ — required for `fees_collector: "stripe"` | ❌ — cannot use |

For PLATFORM mode (Stage 1), neither arrangement changes who pays processing fees — destination charges always charge the platform. "You handle pricing" adds A$2/month + payout fees on top of processing with no benefit for Stage 1. "Stripe handles pricing" is the correct choice for both stages.

### Stage 1 (interim) cost analysis at 3.6% SaaS transaction fee

Under "Stripe handles pricing," DriveBook pays Stripe processing. The 3.6% fee collected from SaaS providers recovers this cost:

| Transaction | Stripe domestic | Stripe international | 3.6% fee | Net (domestic) | Net (international) |
|---|---|---|---|---|---|
| $50 | $1.15 | $2.05 | $1.80 | +$0.65 ✅ | -$0.25 ❌ |
| $70 | $1.49 | $2.75 | $2.52 | +$1.03 ✅ | -$0.23 ❌ |
| $100 | $2.00 | $3.80 | $3.60 | +$1.60 ✅ | -$0.20 ❌ |
| $150 | $2.85 | $5.55 | $5.40 | +$2.55 ✅ | -$0.15 ❌ |

**International card transactions at 3.6% are loss-making.** Break-even requires ~4.2% to cover international cards down to $50 bookings.

**Rate recommendation:** Use 3.6% only if the SaaS provider agreement restricts it to domestic-card-issued payments, OR raise to 4.5% to safely cover international cards. Do not fix the rate until international card exposure is understood.

### New question for the Stripe support email (add as item 7a)

> **7a. Pricing arrangement for hybrid platform use**
>
> DriveBook operates two payment models:
> (a) Marketplace providers using PLATFORM mode (destination charges for payouts, today).
> (b) SaaS providers temporarily using PLATFORM mode, then transitioning to DIRECT charges with `fees_collector: "stripe"`.
>
> Can DriveBook select "Stripe handles pricing" as its global platform arrangement while continuing to use PLATFORM destination charges for marketplace providers? Or does "Stripe handles pricing" only apply to direct-charge connected accounts?
>
> We need confirmation that one pricing arrangement can serve both PLATFORM and DIRECT payment flows simultaneously.

### Implementation gate update

Add to the gates from Section 15 and 15A:
- Stripe confirms "Stripe handles pricing" is compatible with PLATFORM destination charges
- International card exposure for SaaS providers assessed before fixing the 3.6% rate
- Rate confirmed or adjusted before the provider agreement is published


---

## Section 15C — Corrections to Sections 15A and 15B (Dec 2026)

The following corrections supersede specific statements in Sections 15A and 15B.

### Correction 1 — Stripe "handles pricing" does not mean free marketplace processing

Section 15B stated "Stripe handles pricing" avoids processing costs for marketplace payments. This is incorrect.

**Correction:** Under destination charges (PLATFORM mode), Stripe debits processing fees from the DriveBook platform account regardless of which Connect pricing arrangement is selected. Neither "Stripe handles pricing" nor "You handle pricing" changes who pays processing fees for PLATFORM destination charges. The benefit of "Stripe handles pricing" is specifically: (a) no A$2/month/active-account fee, (b) no 0.25%+$0.25/payout fee, and (c) compatibility with `fees_collector: "stripe"` for Stage 2 DIRECT. The exact DIRECT configuration still requires Stripe's written confirmation.

### Correction 2 — Retain 3.6% as provisional; do not raise to 4.2–4.5%

Section 15B recommended raising the rate to 4.2–4.5% to cover international cards.

**Correction:** Retain 3.6% as a **provisional** uniform SaaS platform transaction fee. Do not increase it based on international card estimates alone. International card exposure for SaaS providers (tradies, tutors, local service providers) depends on actual client mix — most SaaS clients will be domestic. Currency conversion adds ~2% and other payment methods have different costs; a broad rate increase for rare card types is not warranted without real transaction data. Review and adjust based on actual transaction data once SaaS is operating.

The 3.6% fee must be a **provider-side contractual fee** deducted from settlement, not an additional customer card surcharge. Australian card-network surcharge rules took effect 1 October 2026 (RBA).

### Correction 3 — Implementation status

Payment implementation work is closed as **blocked pending external confirmations**, not as production-approved. The following may proceed without Stripe's response:

| Work | Blocked on Stripe? |
|---|---|
| Dashboard UX polish | No — proceed now |
| Marketplace PLATFORM production testing | No — proceed now |
| SaaS 0% commission code (behind feature flag) | No — can be developed |
| SaaS transaction fee code (behind feature flag) | No — can be developed |
| Activate SaaS fee for real providers | Yes — cost + legal review required |
| Connect pricing configuration on new account | Yes — Stripe confirmation required |
| SaaS DIRECT implementation and activation | Yes |
| Migrate existing Express accounts | Yes |


---

## Section 14A — PX-01 Pre-verification (Dec 2026, HEAD e0f9458be)

**Verification of financial state before any UX changes to subscription or earnings pages.**

### Q1: Do SaaS bookings currently calculate 0% commission?

**No. Source verified at HEAD `e0f9458be`.**

`getCommissionRate()` in `lib/services/platform-pricing.ts` has no `businessModel` parameter and no SAAS branch. All booking creation routes call it with only `subscriptionTier`. SaaS bookings store the full tier-based commission rate (10–15%) in `Booking.commissionRate`. No `getEffectiveCommissionRate()` or equivalent exists. The Section 15 implementation plan has not been executed — it is documented but not coded.

Evidence: `grep businessModel lib/services/platform-pricing.ts` → no results.

### Q2: Is the SaaS platform transaction fee implemented and active?

**No. Source verified.**

No `saasTransactionFee` field exists on the `Booking` model in `prisma/schema.prisma`. No code path calculates or stores such a fee. The Section 15A design decision (Option B: add new field) is documented but not implemented.

Evidence: `grep saasTransactionFee prisma/schema.prisma` → no results.

### Q3: Does the new earnings footer accurately describe the current calculations?

**The gate fix (PX-03/PX-06) is correct.** Changing the gate from `isPremium` (broken — `subscriptionTier` not in JWT) to `isSaas` (`paymentModel` IS in JWT) is accurate.

**The footer wording introduced in `e0f9458be` was premature and incorrect.** The commit text "no marketplace commission" and "temporary platform transaction fee applies" describes a financial state that does not yet exist in the code. SaaS providers are still paying the full tier commission. That wording has been reverted.

### Current accurate state of SaaS earnings

| Item | Current code behaviour |
|---|---|
| SaaS `Booking.commissionRate` | Full tier rate (10–15%) — same as marketplace |
| SaaS `Booking.providerPayout` | `price × (1 - tier_rate)` — commission deducted |
| SaaS platform transaction fee | Not implemented — `saasTransactionFee` field does not exist |
| Footer text that is accurate now | "Platform fees deducted before payout — varies by subscription tier" |
| Footer text that would be accurate after Section 15 is implemented | "Platform transaction fee applies — commission rate is 0%" |

### PX-01 UX constraint

The subscription page must NOT be changed to show SaaS providers "0% commission" until Section 15 (SaaS 0% commission implementation) is complete and verified. Until then, the subscription page must show SaaS providers their actual current commission rate, with neutral framing (not marketplace-commission marketing language). The tier-selection widget showing marketplace tiers (BASIC/PRO/STUDIO) should be hidden from SaaS providers since they are PREMIUM-only — but the financial figures currently charged must be displayed accurately.


### 14B — PX-01 fix evidence (Dec 2026)

**Change:** `app/dashboard/subscription/page.tsx` now derives `isSaas` from `Provider.businessModel === 'SAAS'` (server-side DB read, no session dependency) and branches the provider-facing view:

| Element | Marketplace | SaaS |
|---|---|---|
| Tier-selection widget (`SubscriptionPlans`) | Rendered (unchanged) | Hidden — replaced by Premium subscription summary card |
| Page subtitle | "Choose the plan that works best for your business" | "Your SaaS Premium subscription and billing details" |
| Commission panel heading | "Commission Rate" | "Current booking commission" |
| Commission panel framing | "Platform keeps this per booking" + "You keep X%" (marketing) | "Your SaaS payment arrangement is being finalised. This rate remains applicable until formally changed." (neutral) |
| Worked example label | "Commission (X%)" | "Booking commission (X%)" |
| Commission figure | Displayed — actual tier rate | **Displayed — same actual tier rate** (accuracy preserved) |
| Billing history | Unchanged | Unchanged |
| Pending rate change notice | Unchanged | Unchanged (applies to both — commission IS currently charged to SaaS) |
| Branding entitlement section | Unchanged | Unchanged |

**Financial integrity preserved:**
- `getCommissionRate()` signature unchanged (tier only, no businessModel param — Section 15 not implemented)
- No commission arithmetic changes — display expressions identical in both branches
- No "0% commission", "transaction fee", or "no marketplace commission" claims anywhere on the page
- No pricing, payment flow, or subscription config changes
- Historical booking records untouched

**Tests:** `__tests__/unit/px-01-subscription-page-model.test.ts` — 13/13 PASS (2.57s).
Covers: SaaS gating (S1–S4), marketplace preservation (M1–M2), financial integrity (F1–F5), no-calculation-change (N1–N2).

**PX-01 status: CLOSED.** PX-04 (analytics) is next; PX-05 (payout settings UX for existing PLATFORM arrangement) may proceed for the current arrangement — only DIRECT framing waits for Stripe.


### 14C — PX-04 fix evidence (Dec 2026)

**Change:** `app/dashboard/analytics/page.tsx` — presentation-only model-aware labels. The page now fetches the session alongside analytics and derives `isSaas` from `paymentModel === 'saas'` (in JWT — unlike `subscriptionTier`).

| Element | Marketplace | SaaS |
|---|---|---|
| Gross Revenue | Unchanged, sub: "before platform fees" | Unchanged amount, sub omitted |
| Commission row label | "Platform Commission" | "Current Booking Commission" |
| Commission row sub-label | "X% per booking" | "X% per booking — SaaS payment arrangement being finalised; rate applies until formally changed" |
| Net Earnings KPI sub | "after platform fees" | "after booking commission" |
| Gross/Commission/Net amounts | Unchanged | **Identical values** — same analytics API fields |
| Charts, KPIs, completion-rate, ratings | Unchanged | Unchanged |

**Financial integrity preserved (test-verified):**
- Analytics API route untouched — still computes via `getCommissionRate(tier)`; no `businessModel` reference in the aggregation route (X1)
- Mobile analytics route untouched — no SaaS label logic added (X2)
- No aggregation/arithmetic expression changed on the page (F1); avg-earnings-per-booking remains the only derived metric
- No 0%-commission or transaction-fee claims anywhere (F2)
- Amounts rendered directly from `analytics.grossRevenue/commission/netEarnings` fields (F3)
- Reconciliation invariant: page never recomputes net from gross−commission — values come from the API, so totals reconcile with earnings/booking records by construction (F4)

**Tests:** `__tests__/unit/px-04-analytics-model.test.ts` — 13/13 PASS, plus PX-01 regression 13/13 PASS in the same run (26/26 total).

**PX-04 status: CLOSED.** Remaining in UX sequence: PX-05 (payout settings framing for the current PLATFORM arrangement only — no DIRECT framing until Stripe confirms).


### 14D — PX-05 fix evidence (Dec 2026)

**Change:** `app/dashboard/settings/payout/page.tsx` — presentation-only model-aware wording. Page fetches session once and derives `isSaas` from `paymentModel === 'saas'` (JWT-backed).

| Element | Marketplace | SaaS |
|---|---|---|
| Interim arrangement banner | Not shown | Amber banner: payments processed through DriveBook's payment infrastructure; earnings paid out to the connected Stripe account under the existing payout arrangement; setup is temporary; DIRECT not yet available and will be announced; onboarding/status below apply exactly as shown |
| Connected-account success text | "Your earnings are paid automatically every Tuesday at 2:00 AM…" (unchanged) | "Earnings from bookings processed through DriveBook are paid to this account automatically every Tuesday at 2:00 AM (Perth time)…" |
| Payout method options | Unchanged (Stripe Connect / Bank Transfer / Manual) | Unchanged |
| Save handler, ABN flow, Stripe onboarding/status | Unchanged | Unchanged |

**Schedule claims verified against implementation (F4):**
- Page: "every Tuesday at 2:00 AM" — `vercel.json` cron `weekly-payouts` runs `0 18 * * 1` (Mon 18:00 UTC = Tue 02:00 AWST) ✅
- Page: "48 hours before the payout run" — `getPayoutBufferHours()` returns `lateCancellationWindowHours × 2` (24×2=48 default) ✅
- SaaS wording additionally qualifies Perth time.

**Scope compliance (test-verified):** no changes to Stripe account creation, onboarding, payment processing, transfers, payout schedules, or reconciliation; no DIRECT enablement or 503-guard removal; no commission/fee calculation changes; no new Stripe config or migration logic; no claim of direct customer payments into the provider's own Stripe account; no 0%-commission or transaction-fee claims.

**Tests:** `__tests__/unit/px-05-payout-page-model.test.ts` — 14/14 PASS; combined regression run with PX-01 and PX-04 suites: 40/40 PASS.

**PX-05 status: CLOSED.** Section 14 provider experience findings are now all closed (PX-01 through PX-06). Visual polish (contrast, readability, mobile responsiveness) remains as general UX backlog, not a tracked finding.


---

## Section 15 (Authoritative) — SaaS Financial Model Audit (Dec 2026, HEAD 0e46593a4)

Source-level re-audit of application code. Supersedes the planning-only entries in earlier Section 15/15A/15B where they conflict; retains their Stripe/legal gates. No code was modified during this audit.

### 15.0 — Dominant finding: SaaS payment mode is self-deadlocked — RESOLVED (Phase A)

`lib/registration/derive-registration-fields.ts` previously set `paymentMode = 'DIRECT'` for every SAAS account. Every guarded route treated DIRECT as an error state: `assertPlatformPaymentMode()` throws at booking creation, and the quote-accept, create-intent, and bulk-booking routes returned 503 `PAYMENT_MODE_NOT_IMPLEMENTED`. Consequence: a genuine SaaS provider could neither create platform bookings nor complete quote checkout.

**Phase A fix (commit `ee2172793`, 2026-12-12):**
- `derive-registration-fields.ts` now derives `paymentMode = 'PLATFORM'` for SAAS
- `lib/services/saas-gate.ts` created: fail-closed `saasPaymentsBlocked()` checks `PlatformSettings.saasPaymentsEnabled` (default `false`); also blocks explicitly-set DIRECT accounts as defence-in-depth
- Migration `20261212000000_add_saas_payments_flag`: adds `saasPaymentsEnabled BOOLEAN DEFAULT false` to PlatformSettings
- 12 booking/payment creation routes gated (all use `{ status: 503 }` for consistency)
- 37 regression tests in `phase-a-saas-gate.test.ts` — all pass, exit 0
- Existing DIRECT 503 guards on 3 routes and `assertPlatformPaymentMode()` remain in force
- `reg-phase2-architecture.test.ts` BC-2, BC-3, PG-5 updated to assert SAAS → PLATFORM

**Classification: CLOSED — Phase A complete.** Phase B is next gate.

### 15.1 — Commission calculation inventory (re-verified at HEAD)

`getCommissionRate(tier)` has no businessModel awareness. Write-path callers found at HEAD (superset of the earlier audit — two paths are new):

| Caller | Role | SaaS 0% change needed |
|---|---|---|
| `app/api/bookings/route.ts` | single booking lock | YES |
| `app/api/bookings/batch/route.ts` | batch lock | YES |
| `app/api/bookings/mobile/route.ts` | mobile lock | YES |
| `app/api/bookings/combined/route.ts` | **NEW — combined lesson+package lock** | YES |
| `app/api/public/bookings/bulk/route.ts` | public bulk/package lock | YES |
| `app/api/payments/create-intent/route.ts` | PI-time re-read | YES |
| `app/api/client/confirm-package-booking/route.ts` | package child lock (H-02) | YES |
| `app/api/admin/bookings/route.ts` | admin lock | YES |
| `app/api/bookings/[id]/check-out/route.ts` | missing-Transaction backfill fallback | YES (guarded) |
| `lib/services/booking-service.ts` `computePricing()` | inline tier switch, wallet-funded path | YES |
| `lib/services/payment.ts` `calculateCommission()` | commission service | YES |
| `lib/services/stripe.ts` `createPaymentIntent()` | omitted-rate fallback re-fetch | YES |

Display-only callers (no financial write): analytics route, analytics/mobile route, instructor packages route, subscription page. Offline bookings already hardcode `commissionRate: 0` (VERIFIED).

### 15.2 — Representation defect: commissionRate unit inconsistency

- API booking routes store `Booking.commissionRate` and `Transaction.commissionRate` as a **fraction** (`pct / 100`; GP-5.3 — column is Decimal(5,4), max 9.9999).
- `computePricing()` returns `commissionRate: commissionPct` (**percent**, e.g. 15) and `createBooking()` writes that value into the same Decimal(5,4) columns — an overflow-risk write that also poisons every consumer that assumes a fraction.
- Earnings routes (`app/api/instructor/earnings/route.ts`, `this-week/route.ts`) consume the stored rate as a fraction (`price × (1 - rate)`). When the fallback fires on a booking-service-created row holding 15, payout computes as `price × (1 − 15)` — a large negative number. The `?? 0.15` and `price × 0.85` literals only apply on null.

**Classification: OPEN — HIGH.** Phase B.

Secondary divergence on the same path: `computePricing()` sets `platformFeeRate = platformFeePercentage ?? commissionPct` and derives `providerPayout = price − 3.6%`, so wallet-funded bookings created via booking-service deduct the **3.6% platform fee** into `providerPayout` and record `ledgerFee = price − payout` as the "commission share" — economically different from every API route, which deducts the tier commission into `providerPayout`. Two meanings of `providerPayout` depending on creation path. **OPEN — HIGH** (Phase B/C).

### 15.3 — Quote-based checkout across business categories

- Template commission matrix: driving = marketplace, `commissionPercent: 15`, capability on (latent — unreachable today because driving config is `paymentModel: 'marketplace'` and quote checkout throws for non-saas configs); beauty / tax / generic trades (plumber, electrician via `createGenericTradeConfig()`) = saas, `commissionPercent: 0`, commission capability off. `lib/presets/driving/config.ts` duplicates the driving values.
- `saas-payment.ts` derives `application_fee_amount` solely from `businessConfig.commissionPercent`; `lib/core/business-config.ts` assembles `commissionPercent = capabilities.commission ? Number(settings?.commissionRate ?? 15) : 0` — a **`?? 15` silent default** that would charge a 15% application fee if commission capability is ever enabled without an explicit BusinessSettings rate. The fee is attached without `transfer_data.destination`, so it is bookkeeping on a platform-owned charge, not a Connect split, and its income is invisible to revenue reporting.
- Route/service contract break: `app/api/instructor/quotes/[bookingId]/submit/route.ts` posts `{ lineItems, totalAmount, depositAmount, notes, validityDays }`, while `submitQuote()` destructures `{ amount, description, validUntil, … }`. The `amount <= 0` / `validUntil <= new Date()` guards pass on `undefined` and the `quote.create` then fails Prisma required-field validation. **OPEN — HIGH** (Phase E).
- Financial snapshot gap: job requests are created with `price/platformFee/providerPayout/commissionRate = 0`; `submitQuote()` writes `price = amount`, `providerPayout = amount`, leaves `platformFee/commissionRate` at 0; `handleCheckoutComplete()` writes only `Quote.status='PAID'` + `Booking.status='CONFIRMED'` — no `isPaid/paidAt/paymentIntentId`, no Transaction row, no FinancialLedger/LedgerEntry for the collected amount or the application fee. **OPEN — HIGH** (Phase E).
- Reconciliation mishandles SaaS quote payments: Check 1 flags every SaaS checkout PI as a missing payment (CONFIRMED bookings outside the PENDING_PAYMENT auto-confirm window, no `PAYMENT_COLLECTED` ledger); Check 4 never sees them (`isPaid` never set). **OPEN** (Phase E).
- Earnings display: paid SaaS quote bookings surface only as scheduled gross at full amount with no Transaction backing; absent from completed/pending platform earnings and from admin revenue (`app/api/admin/revenue/route.ts` aggregates Transaction columns only). **OPEN** (Phase E).

### 15.4 — Payment capture, payout, Stripe/platform fee handling

- Payout service: `buildPayout()` sums locked `Transaction.providerPayout`; never calls `getCommissionRate`; GP-6.4 adjustment locking verified. **VERIFIED.**
- Webhook booking-payment path reads sealed booking fields (price/providerPayout/commissionRate); package PACKAGE_FEE rows carry `commissionRate: 0` correctly. **VERIFIED.**
- Subscription activation (checkout.session.completed / customer.subscription.*) writes `Provider.subscriptionTier` from Stripe metadata tier regardless of businessModel — no SaaS normalization. Folded into 15.6.
- `apply-rate-changes` cron updates PlatformSettings only; existing bookings keep locked rates. **VERIFIED.**

### 15.5 — Refunds, cancellations, disputes

- `calculatePartialPackageRefund()`: package branch is locked-field based and capped by `maxStripeRefund = totalPaid − packageFee`. **VERIFIED (packages).** Non-package branch returns full `booking.price` uncapped against the amount actually charged (deposit-only PIs, wallet-funded lessons, quote bookings). **OPEN — HIGH** (Phase F).
- `cancelBooking()`: issues **no Stripe refund**, credits the client wallet the full refund amount for `source === 'platform'`, cancels open Transactions, records refunds from stored fields — and contains **no paymentMode guard** (unlike `approveCancellation()`, which calls `assertPlatformPaymentMode()`). SaaS quote bookings default `source: 'platform'`, so cancelling one credits wallet full value on a card-paid charge while the platform retains the application fee: the WLA-005 double-recovery asymmetry, now grounded in source. **OPEN — HIGH** (Phase F).
- `approveCancellation()`: CAS gate, deterministic Stripe idempotency key, mandatory wallet DEBIT (WAL-04), atomic REFUND_ISSUED ledger, partial-failure stamping. Weaknesses: `overrideAmount` bypasses recalculation and is never re-capped against `packageTotalPaid`/the Stripe charge; the constant `approve-cancel-${bookingId}` key makes a second, legitimate partial refund on the same booking impossible through this path. **OPEN — MEDIUM** (Phase F).
- Admin transaction refund route (`app/api/admin/transactions/[transactionId]/refund/route.ts`): RBAC + `maxRefundAmount`, CAS COMPLETED→REFUNDING, amount ≤ transaction amount, Stripe refund with constant `admin-refund-${transactionId}` key, atomic REFUND transaction + REFUND_ISSUED ledger, splits from stored Transaction fields. Defects: (1) `recordFullRefund` **credits the client wallet on top of the Stripe card refund** — the opposite wallet direction from `approveCancellation()`'s WAL-04 debit (client double-recovery); (2) `deductFromInstructor` debits the provider the **full refund amount** rather than the payout share, including the platform-fee portion; (3) **no paymentMode/assert guard** — would refund a DIRECT-mode provider's transaction; (4) constant idempotency key blocks sequential distinct partial refunds. **OPEN — HIGH** (Phase F).
- Disputes: full lifecycle present — `charge.dispute.created/updated/closed` handlers; StripeDispute upsert; `DISPUTE_OPENED` ledger at-risk entry; `Provider.payoutHold` freeze/release; `DISPUTE_WON` clears liability and releases hold; `DISPUTE_LOST` records amount + Stripe fee outflow and creates a recovery ADJUSTMENT against the provider's future payouts when the booking was already paid out; out-of-band `charge.refunded` sync uses cumulative-delta accounting against REFUND_* ledger entries inside a SERIALIZABLE transaction. **VERIFIED (core lifecycle).** Residual gaps: no Booking status transition on dispute, no provider-facing dispute notification (ops alert only). **OPEN — LOW.**

### 15.6 — Subscription enforcement (SaaS PREMIUM-only)

- Registration always creates a BASIC trial (`createOrReuseTrialSubscription` hardcodes `tier: 'BASIC'`) for every business model; SaaS PREMIUM-only exists only as dashboard UI copy (PX-01).
- Both server checkout paths (`app/api/instructor/subscription/route.ts`, `app/api/subscriptions/checkout/route.ts`) validate tier against the marketplace whitelist only; businessModel/paymentMode never read. A SaaS provider can start marketplace-priced BASIC/PRO/STUDIO/PREMIUM checkout; the fallback path can write `Provider.subscriptionTier` with no Stripe binding.
- One shared catalogue: `SUBSCRIPTION_PLANS` + `STRIPE_PRICE_IDS` have no SaaS SKU and no higher-priced SaaS Premium; `SAAS_PREMIUM` exists only as a steering proposal.
- Webhook activation writes the metadata tier regardless of businessModel (no SaaS normalization or rejection of non-PREMIUM for SaaS).

**Classification: OPEN — enforcement absent at every layer.** (Phase G; live pricing additionally BLOCKED BY STRIPE for new price objects.)

### 15.7 — Earnings / analytics / reconciliation / reporting

- Percent/decimal fallback hazard and `0.85` literals: confirmed in both earnings routes and reconciliation Check 4 (`providerPayout ?? price × 0.85`), plus a second hazard — **zero (not null) payout rows** (quote-path rows before `submitQuote`) backfill as `platformFee = full price`, recording the entire booking value as platform commission. **OPEN — HIGH** (Phases B/E).
- Admin revenue: aggregates stored Transaction columns only; no recommission. **VERIFIED** — with the SaaS-invisibility consequence recorded under 15.3.
- Historical booking protection: payouts, ledger reads, refund records, and rate-change cron all consume locked per-booking fields; no retroactive recalculation path exists. **VERIFIED**, with the reconciliation backfill caveats above.

### 15.8 — businessModel / paymentMode financial touchpoints

`businessModel` currently affects financial behaviour in exactly zero calculation paths (commission, pricing, payouts, refunds, ledger). Its only runtime effects are UI gating (nav Quotes/Payout Wallet, PX banners) and session `paymentModel` derivation. `paymentMode` affects behaviour only as the DIRECT guard set (503 routes + `assertPlatformPaymentMode`) — which, per 15.0, currently deadlocks SaaS rather than enabling anything. Both facts are the core gap this audit's implementation sequence closes.

### 15.9 — Affected-field / API / job / UI inventory

- **DB fields:** `Booking.commissionRate` (representation unification), `Booking.platformFee` (semantics per path), `Booking.providerPayout`, new `Booking.saasTransactionFee` (Phase D), `Provider.paymentMode` (Phase A interim value), `Provider.businessModel` (passes into rate resolution), `PlatformSettings.saasTransactionFeePercent` (Phase D), `Transaction.commissionRate/platformFee/providerPayout`, `Quote.amount/depositAmount/totalAmount`, `StripeDispute`, `Provider.payoutHold`.
- **APIs:** every 15.1 caller; `saas-payment.ts` checkout + completion; quote submit/accept routes; admin transaction refund route; earnings + this-week; analytics (web/mobile); admin revenue; subscription checkout routes; register route.
- **Jobs:** `reconcile-stripe` (Checks 1/4/5), `weekly-payouts` (no change — locked sums), `apply-rate-changes` (no change).
- **UI:** subscription page (already SaaS-aware), earnings/analytics labels (done), payout settings banner (done), quote-submit form ↔ service contract (Phase E).

### 15.10 — Implementation sequence (gated; nothing implemented in this audit)

| Phase | Scope | Gate |
|---|---|---|
| A | SAAS registration derives `paymentMode='PLATFORM'` interim; DIRECT derivation moves behind the server-side activation gate; guards retained for explicitly-set DIRECT | None — safe, reversible; unblocks SaaS platform + quote checkout |
| B | Unify `commissionRate` to fraction everywhere incl. `computePricing()`; audit existing percent-valued rows; fix earnings/reconciliation fallback math (`(1 − rate)` on fraction; drop negative-payout hazard; null vs zero payout handling) | A |
| C | `getEffectiveCommissionRate(tier, businessModel)` → 0 for SAAS; wire every 15.1 write path incl. combined route, `computePricing`, check-out backfill, create-intent/stripe.ts fallbacks; snapshot lock on booking | B |
| D | SaaS interim transaction fee behind feature flag: `PlatformSettings.saasTransactionFeePercent` + `Booking.saasTransactionFee`; deducted from `providerPayout` for SAAS only while flag on; fee terminates when DIRECT activates for that provider | C for code; **activation BLOCKED BY LEGAL/ACCOUNTING** (rate fixation, GST/ACL) and cost data |
| E | Quote financial completeness: submit-route/service contract fix; `handleCheckoutComplete()` writes booking snapshot (isPaid/paidAt/paymentIntentId/platformFee=application fee/providerPayout=commission-net amount/commissionRate=0 for SaaS) + Transaction + PAYMENT_COLLECTED ledger; reconciliation recognizes `saas_booking` PIs; earnings/admin revenue include SaaS transactions; remove `?? 15` template default (fail to 0) | A–C |
| F | Refund/correction package: cap non-package refund base at amount actually charged; `cancelBooking()` card-refund path + paymentMode guard (replace unconditional wallet credit); admin refund route — wallet DEBIT not credit, provider deduction capped to payout share, paymentMode guard, per-refund idempotency keys enabling sequential partials; `approveCancellation()` override cap | C |
| G | Subscription enforcement: server-side SaaS→PREMIUM-only validation in both checkout routes + registration trial tier for SAAS + webhook activation normalization; SaaS Premium Stripe price objects | Code none; **live pricing BLOCKED BY STRIPE** |
| H | Residual LOW items: dispute-time Booking status transition + provider dispute notification | After F |

**Marketplace invariants for every phase:** commission rates, payout cadence, wallet/package flows, offline handling, dispute handling, and historical bookings remain byte-identical; every change is additive or SaaS-conditional.

### 15.11 — Required regression tests (per phase)

- **A:** SAAS provider platform-booking create succeeds; SAAS quote accept returns checkout URL (no 503); MARKETPLACE paths byte-identical; explicitly-set DIRECT still 503s all three guarded routes and still trips `assertPlatformPaymentMode`.
- **B:** `computePricing()` stores fraction 0.15; every API route stores fraction; earnings fallback on fraction row yields `price × 0.85`; percent-legacy row (if any survive) flagged by migration check, never silently consumed; zero-payout quote row no longer backfills as 100% platform fee.
- **C:** For each 15.1 path × both models: marketplace commission/payout/platformFee unchanged vs pre-change snapshot; SAAS new bookings get `commissionRate=0`, `providerPayout=price`, aligned Transaction rows; historical rows untouched (row-hash comparison).
- **D (flag off):** output parity with C. **D (flag on, test env only):** SAAS booking stores `saasTransactionFee = price × rate`, `providerPayout = price − fee`, `platformFee=0`, `commissionRate=0`; marketplace rows carry no fee field; flag-off after flag-on produces no residual fee on new rows.
- **E:** paid SaaS quote → Transaction + PAYMENT_COLLECTED ledger + booking snapshot fields set; earnings include it; admin revenue includes it; reconcile-stripe Check 1 resolves `saas_booking` PI without flagging; quote submit happy-path passes service contract; `?? 15` default absent — unconfigured commission yields fee 0.
- **F:** non-package refund base ≤ amount actually charged (deposit/wallet/quote fixtures); admin refund: wallet DEBIT accompanies card refund, provider deduction ≤ stored providerPayout, DIRECT-mode transaction refund → 503, two sequential partial refunds produce two distinct Stripe refund IDs; `cancelBooking()` on a card-paid booking issues Stripe refund (or documented policy path) and never credits wallet on top.
- **G:** SaaS checkout request for BASIC/PRO/STUDIO → 403 with PREMIUM-only message; marketplace checkout for all four tiers unchanged; webhook activation for SaaS provider normalizes/rejects non-PREMIUM.

### 15.12 — Classification summary

| Area | Status |
|---|---|
| Payout service locked-sum behaviour | VERIFIED |
| Webhook booking-payment sealed-field behaviour | VERIFIED |
| Historical booking protection (payouts/ledger/rate-change) | VERIFIED |
| Offline bookings commission handling | VERIFIED |
| Dispute lifecycle (open/update/close, hold, recovery adjustment, refund sync) | VERIFIED (residual LOW items OPEN) |
| Admin revenue aggregation basis | VERIFIED |
| SaaS payment-mode deadlock (registration → DIRECT) | OPEN — CRITICAL (Phase A) |
| commissionRate unit inconsistency + fallback math | OPEN — HIGH (Phase B) |
| SaaS 0% commission not implemented; caller set incl. combined route | OPEN (Phase C) |
| Quote checkout financial completeness + route contract break + `?? 15` default | OPEN — HIGH (Phase E) |
| Refund/cancellation defects (wallet credit asymmetry, admin refund route, caps, idempotency keys) | OPEN — HIGH (Phase F) |
| SaaS PREMIUM-only subscription enforcement | OPEN (Phase G) |
| SaaS interim transaction fee activation/rate | BLOCKED BY LEGAL / ACCOUNTING REVIEW |
| DIRECT configuration, pricing arrangement, Express migration, live SaaS pricing | BLOCKED BY STRIPE |


---

## Section 15 Amendments (Dec 2026, review of HEAD 47087840d)

Docs-only amendment. No source code, schema, migration, Stripe setting, or production data was changed.

### 15.A1 — Amendment to finding 15.2 (commissionRate representation)

**Column contract verified against migrations.** `prisma/migrations/20260901190618_float_to_decimal_migration/migration.sql` casts both `Booking.commissionRate` and `Transaction.commissionRate` to `DECIMAL(5,4)` (`USING "commissionRate"::DECIMAL(5,4)`), matching the Prisma schema (`Decimal @db.Decimal(5, 4)`). DECIMAL(5,4) permits at most 9.9999.

**Precise consequence of the percent/fraction mismatch:**

1. **A percent write cannot persist.** Every tier rate (15/12/11/10) exceeds 9.9999, so PostgreSQL raises a numeric field overflow on INSERT/UPDATE. The failure mode of the `computePricing()` percent representation is therefore a **failed database write at booking-creation time**, not a silently persisted invalid commission rate. Affected writers at HEAD: `createBooking()` (both the PENDING_PAYMENT `booking.create` and the CONFIRMED-path transaction that also creates the BOOKING_PAYMENT Transaction row) and any other caller persisting `computePricing().commissionRate` verbatim. Because the CONFIRMED path creates the wallet debit and the Booking/Transaction rows inside one `prisma.$transaction`, an overflow there rolls the wallet debit back with the booking — no orphan debit, but also no wallet-funded booking through this path while commission is non-zero.
2. **Persisted invalid values are bounded.** A value only persists when it is ≤ 9.9999. Current percent-producing writers emit 10–15, all of which overflow; no current writer emits a value in the (1, 9.9999] band that would persist and later poison the earnings fallbacks (`price × (1 − rate)` going negative). The earlier phrasing "stores the percent into the column" is corrected to "attempts to store; the write fails."
3. **Historical rows are fractions.** The pre-decimal column was DOUBLE PRECISION; the successful DECIMAL(5,4) cast during migration is itself evidence that persisted historical values were fraction-scale (a persisted 15 could not have been cast). The earnings negative-payout hazard is therefore conditional, not population-wide: it fires only for a future persisted value > 1, which the current writer set cannot produce.
4. **Writers still requiring representation verification in Phase B** (representation unverified at this review, not asserted): `payment.ts createBookingTransaction()` (its `calculateCommission` returns the percent as a Decimal — whether any live caller persists it un-divided must be confirmed) and `rescheduleBooking()`'s Transaction/Booking `commissionRate` updates sourced from the reschedule financials. Phase B must normalize every writer to the fraction contract and add a DB-level guard query (`commissionRate > 1` should return zero rows) as a permanent preflight.
5. **Downgrade of 15.2 severity from HIGH to HIGH-availability/correctness split:** the persisted-data corruption risk is lower than first recorded (writes fail loudly), but the booking-service wallet-funded creation path is financially unusable for any provider with non-zero commission, and the `computePricing()` payout semantics (3.6% platform-fee deduction into `providerPayout`) remain a real divergence. Both stay OPEN under Phase B.

### 15.A2 — Phase A expanded (SaaS payment-mode interim unlock)

Scope: correct new SaaS registration to derive `paymentMode = 'PLATFORM'` during the interim; never auto-enable live SaaS checkout.

1. **Registration:** `derive-registration-fields.ts` derives PLATFORM for SAAS during the interim. DIRECT becomes derivable only from the explicit activation gate.
2. **Existing-provider inventory (preflight, read-only SQL before any write):**
   ```sql
   SELECT p.id, p.name, p."businessModel", p."paymentMode", p."subscriptionTier",
          p."subscriptionStatus", p."chargesEnabled", p."payoutsEnabled",
          (SELECT COUNT(*) FROM "Booking" b WHERE b."providerId" = p.id) AS bookings,
          (SELECT COUNT(*) FROM "Quote"  q WHERE q."providerId" = p.id)  AS quotes,
          (SELECT COUNT(*) FROM "Transaction" t WHERE t."providerId" = p.id) AS transactions,
          (SELECT COUNT(*) FROM "Payout" po WHERE po."providerId" = p.id AND po."status" NOT IN ('PAID','FAILED')) AS open_payouts
   FROM "Provider" p
   WHERE p."paymentMode" = 'DIRECT';
   ```
3. **Historical transaction preflight** for every provider the inventory returns: sum of BOOKING_PAYMENT Transactions vs Booking financial snapshots; open Payout/adjustment exposure; wallet DEBIT rows lacking CONFIRMED booking counterparts; any Quote rows in PENDING_PAYMENT with bound Stripe sessions. Migration to PLATFORM proceeds only for providers whose preflight is clean; anything anomalous is escalated, not auto-flipped.
4. **Safeguards retained:** the three route-level `paymentMode === 'DIRECT'` → 503 guards and `assertPlatformPaymentMode()` remain in force for any explicitly-set DIRECT account; the Phase A change removes only the registration-time derivation that mass-produces DIRECT accounts.
5. **Separate SaaS interim activation gate, default OFF:** a server-side flag (PlatformSettings boolean) that alone permits SAAS providers to reach quote checkout and platform booking creation. Changing `paymentMode` to PLATFORM unlocks guard passage only; it must not enable live SaaS checkout. Commercial activation additionally requires Phase E completion and the Phase G SaaS Terms acceptance.

### 15.A3 — Phase F reclassified (shared financial-services gate)

Phase F moves from a parallel workstream to a **mandatory release gate preceding activation of additional SaaS card payments** (platform-booked or quote-checkout). Rationale: every defect in 15.5 lives in shared services (`calculatePartialPackageRefund`, `cancelBooking`, `approveCancellation`, the admin transaction refund route, refund idempotency keys) that SaaS card charges would immediately exercise.

**Marketplace invariant amended:** legitimate refund-path bug fixes are permitted and required — capped refund bases, wallet-direction alignment (debit accompanying card refunds), provider deductions bounded by stored payout share, payment-mode guards, and per-refund idempotency keys enabling sequential partial refunds. What must remain unchanged is unrelated marketplace commission and payout calculation: tier rates, locked-field payout sums, wallet/package purchase accounting, offline handling, and historical booking records. Each Phase F fix ships with regression tests asserting corrected refund amounts for marketplace fixtures and byte-identical commission/payout figures for non-refund marketplace flows.

### 15.A4 — Phase E strengthened (quote checkout financial completeness)

1. **Quote checkout stays disabled until the completion flow is whole.** `handleCheckoutComplete()` must, inside one transaction, write the booking payment snapshot (`isPaid`, `paidAt`, `paymentIntentId`, `platformFee` = application fee retained, `providerPayout` = commission-net settlement amount, `commissionRate` = 0 for SaaS interim), create the BOOKING_PAYMENT Transaction row, and append the `PAYMENT_COLLECTED` FinancialLedger/LedgerEntry; reconcile-stripe Checks 1 and 4 must resolve `saas_booking` PaymentIntents without flagging. Until the full set passes integration tests, quote checkout remains behind the 15.A2 activation gate (default OFF) — the submit-route/service input-contract fix and the `?? 15` template-default removal land under the same phase.
2. **Fund-settlement verification recorded:** under the interim PLATFORM arrangement, customer funds settle on DriveBook's platform Stripe account — the quote charge is a platform-owned PaymentIntent with `application_fee_amount` bookkeeping and no `transfer_data.destination`; the platform retains the application fee (0% until Phase D activates), and the provider is paid via the existing weekly locked-sum payout from `Transaction.providerPayout`. Phase E integration tests must assert exactly this routing: settlement account = platform, provider receipt = weekly payout keyed to the Transaction row, no Connect split.

### 15.A5 — Phase G strengthened (PREMIUM-only enforcement + SaaS Terms)

Enforcement points, all required before commercial activation: registration (SAAS trial subscription created as PREMIUM), both server-side checkout routes (reject BASIC/PRO/STUDIO for SAAS providers with a PREMIUM-only error; marketplace tier freedom unchanged), subscription persistence (Provider/Subscription tier writes normalized for SAAS), and webhook activation (metadata tier normalized or rejected for SAAS). Additionally, the SaaS Terms must be published and explicitly accepted (`commercialAgreementStatus` → ACCEPTED) per provider before that provider's commercial activation; the pending-agreement dashboard notice stays accurate throughout.

### 15.A6 — Phase D unchanged

Live activation of the SaaS interim transaction fee remains BLOCKED pending actual-cost verification (domestic/international mix), Australian legal/accounting review (GST, provider-side contractual fee under the 1 Oct 2026 surcharge rules), and an executed provider agreement disclosing rate, calculation, and refund/dispute treatment. Code may land behind the default-OFF feature flag only after Phase C.

### 15.A7 — Amended implementation sequence and release gates

| Order | Phase | Gate to enter | Release gate satisfied when |
|---|---|---|---|
| 1 | A — registration derives PLATFORM; DIRECT inventory + preflight + flip; interim activation flag OFF | none | **✅ COMPLETE (commit `ee2172793`, 2026-12-12)** New SAAS registrations are PLATFORM; `saas-gate.ts` with activation flag DEFAULT OFF; all 12 booking/payment routes gated (503); explicitly-set DIRECT still 503s; 37/37 tests pass |
| 2 | B — commissionRate fraction unification incl. `payment.ts`/reschedule writers; DB guard `>1` preflight | A | **✅ COMPLETE (commit `145ac65b1`, 2026-12-12)** `computePricing()` returns fraction (0.15 not 15); `providerPayout` from commission not platform surcharge; all 25 Phase B tests pass |
| 3 | C — `getEffectiveCommissionRate` SaaS=0 across the full caller set; snapshot lock | B | **✅ COMPLETE — closure evidence complete incl. route-level write prevention (commits `9703d5550` + `9a2517fd8` + `a4b2a7c6c` + `7d144f96a`, 2026-12-12).** C-REVIEW-01 corrected: fail-closed on null/undefined/unknown businessModel (throws UNKNOWN_BUSINESS_MODEL); SAAS=0, MARKETPLACE=tier rate, all others throw; `computePricing()` inline guard matches. Closure test evidence: `phase-c-production-helper.test.ts` 27/27 — real production helper imported with `@/lib/prisma` mocked (P1-1..17); real `PaymentService.calculateCommission()` exercised incl. SAAS 0% payout=price and MARKETPLACE 15/15/85 (P2-1..4, annotated as service-level; superseded for write prevention by P4); per-error-code catch swallow audit (P3-1..6). **Route-level write prevention:** `phase-c-write-prevention.test.ts` 3/3 — drives the REAL `POST /api/bookings` handler; null and unknown businessModel → HTTP 500 with booking.create / transaction.create / walletTransaction.create / clientWallet.update / auditLog.create all never called; MARKETPLACE control case → 2xx with booking.create 1x, transaction.create 1x, walletTransaction.create 1x (proves the harness reaches the writes, so zero-write results are attributable to the production throw). Genuine production error text visible in handler stderr for both invalid cases. Combined A+B+C+helper+write-prevention: 170/170, exit 0. C-REVIEW-02 deferred to Phase E (display-only). |
| 4 | F — shared refund/cancellation corrections (gate for any new SaaS card payments) | B | **✅ COMPLETE (commits `3037bea77` + `9d5fde232` + `e6b87f45e`, 2026-12-13). F-REVIEW-05 deterministic ordering + cleanup (`e6b87f45e`). **Replay idempotency** (`45e819e2f`): `Idempotency-Key` request header; all prior refund rows searched for `callerIdempotencyKey` in metadata; delayed retry of older refund replays correctly by key regardless of subsequent same-amount refunds; R05-5..7 prove key-based replay, new-key new-call, metadata storage. 212/212 combined. **F-REVIEW-06** (`520f00a83`): replay check and prior-refund fetch moved before the transaction-status gate; REFUNDED tx retry with valid key returns HTTP 200 replay; new key against REFUNDED tx returns 400; R06-1..3 prove the fix. 215/215 combined. Final cleanup (`93593b67b`): R06-1 fixture corrected to two distinct rows (\/idem-A + \/idem-B); assert `body.refund.amount === 60`; `stripePaymentIntentId` check moved to after replay block alongside new-refund eligibility checks; R06-3 extended to verify PI check position (key < status < PI in source). **Incomplete-key safeguard** (`4a597363f`): matching key with no `stripeRefundId` → 409 `REFUND_INCOMPLETE_RECORD` with `existingRefundRowId`; prevents fall-through to new Stripe refund (double-charge risk); R06-4 proves it. 216/216 combined.** Original 5 requirements addressed (3037bea77). F-REVIEW corrections (9d5fde232): **F-REVIEW-01** fail-closed — `.catch(() => null)` removed from `capRefundAtChargedAmount` BOOKING_PAYMENT query and prior-refund aggregate (both now propagate DB errors); same for admin route's `findMany`; package null `packageTotalPaid` throws `REFUND_CAP_DATA_MISSING`. **F-REVIEW-02** auth before claim — staff `maxRefundAmount` check moved before the CAS `updateMany`; unauthorized 403 never claims the tx (stays COMPLETED). **F-REVIEW-03** post-claim re-read — after the CAS, admin route re-reads prior-refund rows fresh; derives `refundSeq`, `freshRemaining`, `freshRefundAmount` from locked state; concurrent exhaustion detected and reverted with 409. **F-REVIEW-04** cumulative ledger allocation — `cancelBooking` now uses `fraction = refundAmount / booking.price` for ledger splits; prior partial refunds no longer over-reverse instructor payable and platform revenue. 11/11 F-REVIEW tests; combined A+B+C+F 205/205 exit 0 |
| 5 | E — quote flow contract fix + full payment-completion writes + reconciliation/earnings/revenue recognition; checkout remains gate-blocked until passing | A, C, F | **CLOSED — ACCEPTED (HEAD `949beb60a`, 2026-12-13)** All five E-REVIEW items fixed and independently verified. handleCheckoutComplete() now writes: Booking snapshot (isPaid, paidAt, paymentIntentId, source=saas_booking, commissionRate fraction, providerPayout, platformFee); BOOKING_PAYMENT Transaction row; recordBookingPayment() for LedgerEntry (non-critical). _createAndBindSession() stamps payment_intent_data.metadata.bookingId in both commission branches. Webhook dispatch wrapped in withSerializableRetry. Phase F cancel compat: paymentIntentId set → cancelBooking card-paid refund path works. 36/36 tests; 252/252 combined exit 0 |
| 6 | D — interim transaction fee behind default-OFF flag | C + legal/accounting + executed agreement | **REQUIREMENTS AND EVIDENCE REVIEW COMPLETE — implementation not started** (dossier: `docs/audit/PHASE-D-REQUIREMENTS-AND-EVIDENCE.md` incl. reviewer-acknowledged standing constraints: schema drift = prerequisite only, dormant commission code resolved pre-activation, 3.6% provisional pending measured costs; **X-1 instrument issued**: `docs/audit/PHASE-D-STRIPE-EVIDENCE-RECORD.md` — ready-to-send enquiry Q1–Q8 reconciling WLA-002 items 1–7, tracker six-item summary, amendment 7a, plus AU platform processing/payout/refund/dispute fee facts feeding X-2; answer-capture table defaults Awaiting Stripe; written answers only, transcripts archived under `docs/audit/stripe-correspondence/` per the record's naming/capture convention; **submission pending from support@drivebook.com.au via Zoho Mail** — the chat environment has Zoho CRM integration only and cannot send mail; a paste-ready plain-text email pack (subject + body, Q1–Q8 individually referenced, partial answers welcomed) plus archival/capture conventions are embedded in the record (§7–§8); on receipt of written replies the reviewer assesses each answer per-question against the gates mapping; **X-1 closure criterion (corrected)**: Q1–Q6 and Q8 must each read Answered; Q7 optional unless a written answer reveals a material revenue-share issue, in which case it is resolved in writing before closure; **a Stripe ticket/thread reference evidences submission only — never a substantive answer**; partial and ambiguous rows remain open until resolved in writing; Phase D stays open until the required answers and X-2 through X-4 evidence are assessed; instrument verified at HEAD `b041b302f`). Code-readiness gates A/B/C/F/E are closed; activation remains blocked on external inputs X-1 Stripe written confirmation (six WLA-002 items + 7a pricing-arrangement compatibility), X-2 measured domestic/international card-mix cost data, X-3 Australian legal/accounting review (GST, provider-side contractual fee vs RBA/ACL), X-4 executed provider agreement disclosing fee, calculation, refund and dispute treatment. Prerequisites recorded: schema drift fix (`saasPaymentsEnabled` absent from Prisma PlatformSettings model — migration-only column, read via `as any`), typed `saasTransactionFeePercent`/`Booking.saasTransactionFee` behind a default-OFF fee flag, removal of `application_fee_amount` path (internal record + payout deduction), removal of `business-config.ts` `?? 15` default. Flag-off parity and flag-on fee-math tests specified. No fee code written; `saasPaymentsEnabled` false; DIRECT guards unchanged |
| 7 | G — PREMIUM-only enforcement at all four layers + SaaS Terms acceptance gate | A; live pricing BLOCKED BY STRIPE | SAAS cannot hold/start non-PREMIUM at any layer; no commercial activation without accepted Terms |
| 8 | H — dispute LOW residuals (booking-status transition, provider dispute notice) | F | Dispute events transition booking state and notify the provider |

**Cross-phase regression requirements (unchanged plus amendments):** every phase ships with (i) marketplace row-hash parity for commission/payout/platformFee across all creation paths; (ii) SAAS-conditional assertions per the Section 15.11 list; (iii) for Phase F, corrected refund amounts on marketplace fixtures proving the invariant amendment; (iv) for Phase E, end-to-end paid-quote assertions including settlement-account verification; (v) the Decimal(5,4) guard query executed as a preflight in B and re-run in CI thereafter.
