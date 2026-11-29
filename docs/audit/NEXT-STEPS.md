# Audit Next Steps — 2026-11-26

## Release Impact Classification

### ✅ **Release/Security Closure Ready**
**PB-SEC-01 through PB-SEC-10 + BLOCKER-001**  
- All findings: FIX-VERIFIED
- 61 logic tests pass (all environments)
- 104 Tokyo DB validation tests pass (includes 15 live HTTP + 11 wallet + 17 financial)
- Evidence: Consistent across test files, tracker entries, and execution logs
- **Status:** Ready for security audit closure. No open security findings in this group.

---

### 🚫 **Payment Capability Blocker**
**WLA-002 — Provider Settlement for SaaS Mode**  
- **Status:** OPEN — payment model options under research
- **Impact:** Blocks enabling direct payments for white-label SaaS
- **Current state:** DIRECT mode disabled; PLATFORM unchanged; production unaffected
- **Action required:** Written Stripe confirmation on 6 questions (see below)
- **Priority:** HIGH for SaaS feature; does NOT block current production release

---

### ⚠️ **Verification Debt**
Items marked FIX-VERIFIED but with outstanding independent verification:

1. **WLA-013 — Custom Domain Metadata Isolation (P2)**
   - Status: ✓ FIX-VERIFIED — SOURCE (28 tests reported)
   - Outstanding: Server-rendered HTML runtime verification not performed
   - Reviewer: Did not independently re-run tests
   - Action: Runtime HTML check on staging/production deployment

2. **WLA-015 — Customer Communications Sender Identity (P2)**
   - Status: ✓ FIX-VERIFIED — SOURCE (20 tests reported)
   - Outstanding: Independent test execution not performed by reviewer
   - Tests are: S01–S09b pure functions; S10–S19 source-presence checks (not route execution)
   - Action: Independent test re-run + actual email send verification

3. **MM-05-B — Lost-Refund Gap on Public Cancel Route**
   - Status: ✅ FIXED (idempotency key added)
   - Outstanding: No dedicated integration test for lost-refund scenario
   - Action: Add targeted test that exercises Stripe failure after DB commit

4. **WLA-005 — Wallet Multi-Provider Attribution Runtime Testing**
   - Status: Source FIX-VERIFIED (8 sub-items, payout security requirements PASS)
   - Outstanding: End-to-end runtime payout flow not tested
   - Action: Execute actual payout on Tokyo/staging before production reliance

---

### 📋 **Design or Operational Decisions**
Not blocking release; require documented decisions:

1. **MM-05-E — Webhook Observability Gap**
   - Status: SUPERSEDED → MM-05-E-R
   - Outstanding: FIX DECISION PENDING
   - Action: Record clear decision and rationale (close or reopen with specific requirements)

2. **PAY-H-02 — Transaction Multiplicity Invariant**
   - Status: ✅ FIX-VERIFIED (35 tests, exit 0)
   - Open note: Multiplicity not independently proven impossible
   - Action: Monitoring acceptable; invariant proof test is follow-up (not blocker)

3. **WLA-005 FIFO Phase 2 + Admin UI**
   - Status: Deferred (operational improvements)
   - Action: Backlog items; current behavior safe and documented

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

## Recommended Merge Strategy

### ❌ **Do NOT merge tracker-update-v6.97 directly into main yet**

**Reason:** Branch is divergent (22 commits ahead, 18 behind main). Direct merge could overwrite newer audit state.

**Correct process:**
1. Create PR: `tracker-update-v6.97` → `main`
2. Review tracker diff against current main version
3. Reconcile any conflicts with newer main commits
4. Verify that net changes are documentation-only:
   - `docs/audit/AUDIT-MASTER-TRACKER.md`
   - `docs/audit/NEXT-STEPS.md`
5. Confirm no code changes are concealed in the merge
6. Merge after review confirms documentation consistency

---

## What Can Be Closed Now

**PB-SEC-01 through PB-SEC-10 and BLOCKER-001 are complete.**  
✅ 61 logic tests + 104 Tokyo DB validation tests pass  
✅ Evidence consistency verified  
✅ No open security findings in this group

**Recommendation:** 
- Record PB-SEC + BLOCKER-001 closure as completed audit group in tracker
- Keep verification debt items (WLA-013/015, MM-05-B, WLA-005 runtime) explicitly outstanding
- Treat WLA-002 as payment capability blocker (not general production blocker)
- Document design decisions (MM-05-E, PAY-H-02) with clear rationale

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

