# Audit Next Steps — 2026-11-26

## Status Summary

**Completed (v6.99):**
- ✅ All PB-SEC-01 through PB-SEC-10 findings: FIX-VERIFIED (165 tests pass)
- ✅ BLOCKER-001: FIX-VERIFIED (8 tests pass)
- ✅ Tokyo DB validation: 104 tests pass against remote database

**What's Next:**

---

## 1. High-Priority Open Items

### WLA-005 — Wallet Multi-Provider Attribution (ARCHITECTURAL)
**Status:** Source FIX-VERIFIED, awaiting runtime verification  
**What's done:**
- 8 sub-items implemented (payout security, expiry, cancel-refund, ledger)
- Independent source review PASS (all 7 payout security requirements)

**What remains:**
- [ ] Runtime payout verification (not performed yet)
- [ ] FIFO Phase 2 (credit-lot allocation) — deferred
- [ ] Admin UI for `walletCreditValidityMonths` — not wired

**Priority:** MEDIUM (security items done; remaining are operational/admin)

---

### WLA-002 — Provider Settlement for SaaS Mode (ARCHITECTURAL)
**Status:** OPEN — payment model options under research  
**Decision:** Written Stripe confirmation required on 6 items:
1. AU platform eligibility
2. Both pricing arrangements coexisting
3. Full Dashboard access  
4. Express account migration
5. Existing provider account connection
6. Revenue-share eligibility

**Product owner recommendation:** Option A (SaaS subscription only) as initial baseline  
**Current state:** DIRECT mode blocked; PLATFORM unchanged; no fee model committed

**Priority:** HIGH (blocks white-label SaaS direct payments)

---

## 2. Recently FIX-VERIFIED Items Awaiting Independent Review

### WLA-013 — Custom Domain Metadata Isolation (P2)
**Status:** ✓ FIX-VERIFIED (source level)  
**Tests:** 28/28 pass  
**Qualification:** Server-rendered HTML and actual metadata inheritance not independently verified at runtime

**Next:** Runtime HTML check remains deployment verification item

---

### WLA-015 — Customer Communications Sender Identity (P2)
**Status:** ✓ FIX-VERIFIED (source level)  
**Tests:** 20/20 reported passing  
**Qualifications:**
- S01–S09b are pure function tests
- S10–S19 are source-presence checks, not route execution
- Receipt A/B/C/E and SMS sender deferred (product/infrastructure decisions)

**Next:** Independent test execution (reviewer did not re-run)

---

## 3. Items With "Open Notes"

### PAY-H-02 — Reschedule Financials
**Status:** ✅ FIX-VERIFIED (35 tests, exit 0)  
**Open note:** `Transaction.updateMany` logs warning if count > 1 eligible BOOKING_PAYMENT row exists but doesn't treat as error. Transaction multiplicity not independently proven impossible.

**Next:** Low priority monitoring item — watch for count > 1 in logs

---

## 4. Deferred/Research Items

### MM-05-E — Webhook Rollback in Expired-Booking Path
**Status:** SUPERSEDED → MM-05-E-R (observability gap)  
**Decision:** FIX DECISION PENDING

### MM-05-B — Lost-Refund Gap on Public Cancel Route  
**Status:** ✅ FIXED (idempotency key added)  
**Remaining:** Targeted test pending

---

## 5. Test Environment Outstanding

### H-02 / H-02b Tests  
**Status:** Localhost-only by design  
**Why:** Require isolated `localhost:5433/drivebook_test` due to destructive cleanup patterns  
**Tests:** 30 tests (10 h02 + 20 h02b)  
**Action:** No action needed — tests pass on localhost per commit `5b80c2374`

---

## Recommended Priority Order

### Immediate (this week):
1. **Independent test re-runs** for WLA-013 and WLA-015 (reviewer validation)
2. **WLA-002 Stripe confirmation** — email/call Stripe for written answers on 6 questions
3. **MM-05-B targeted test** — verify lost-refund fix with integration test

### Short-term (next sprint):
4. **WLA-005 runtime verification** — test payout flow end-to-end on Tokyo/staging
5. **MM-05-E decision** — close or reopen based on observability requirements

### Long-term (backlog):
6. **WLA-005 FIFO Phase 2** — credit-lot allocation (operational improvement)
7. **WLA-005 admin UI** — wire `walletCreditValidityMonths` settings page
8. **PAY-H-02 invariant proof** — isolated-Postgres test for Transaction multiplicity

---

## What Can Be Closed Now

**All PB-SEC and BLOCKER findings are complete.**  
165 tests pass (61 logic + 104 Tokyo DB/HTTP).  
No open security findings in this group.

**Recommendation:** Create PR for tracker-update-v6.97 branch → main merge.

---

## Summary Metrics

| Category | Count | Status |
|---|---|---|
| **CLOSED** | ~65+ | ✅ Complete |
| **FIX-VERIFIED** | ~20+ | ✅ Tested, awaiting final review |
| **SOURCE-CONFIRMED** | 2 | WLA-013, WLA-015 (qualified) |
| **OPEN** | 2 | WLA-002 (research), WLA-005 (runtime pending) |
| **PENDING DECISION** | 1 | MM-05-E-R |
| **DEFERRED** | 3 | WLA-005 Phase 2, admin UI, FIFO |

**Total findings processed:** ~90+  
**Security posture:** All critical/high findings remediated or in controlled research phase

