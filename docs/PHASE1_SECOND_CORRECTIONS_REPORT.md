# Phase 1 — Corrections History and Verified Final State

**Branch:** `feature/phase1-ai-receptionist-admin`  
**Latest verified commit:** `d3b6164bb`  
**Base:** `main` at `58b1905e0`

---

## Correction History

This document records the three correction cycles applied to this branch following independent review.

---

## Previous Result That Was Incorrect

**Second corrections report (commit `75a860355`) stated:** "40/40 passing individually, 25/40 combined."

That claim was wrong in two ways:

1. **The Jest test file was not actually deleted.** `phase1-ai-receptionist-routes.test.ts` was removed from disk but never committed. It existed in git HEAD with Jest syntax throughout the second and third correction cycles.

2. **25/40 combined was not an infrastructure limitation.** The failures were caused by:
   - Static ID values in test data colliding across concurrent forks
   - `assignSpecificVoiceLine()` throwing P2034 serializable conflicts under fork load, with no retry
   - Both were genuine defects, not acceptable test infrastructure constraints

---

## What Was Fixed in the Third Correction (commit `ca4c9a102`)

- All four DB-touching test suites rewritten with prefix-keyed data (`const P = \`prefix_${Date.now()}\``)
- `afterAll` cleanup via `$executeRaw DELETE WHERE id/sid LIKE P%`
- `beforeAll` safety guard on DATABASE_URL
- `assignSpecificVoiceLine()` wrapped with `withSerializableRetry()` (platform pattern for P2034)
- TypeScript error in `reactivate-line/route.ts` fixed (`where: { providerId }` → `where: { id: providerId }`)

---

## What Was Fixed in the Final Correction (commit `d3b6164bb`)

**Jest test file properly replaced:**

`phase1-ai-receptionist-routes.test.ts` previously contained 410 lines of Jest syntax (`jest.mock`, `jest.fn`, `jest.Mock`). The file existed in git HEAD at commit `ca4c9a102` even though it had been removed from disk.

The file has been replaced with a complete Vitest rewrite covering all 24 original cases:

| Group | Cases | Coverage |
|-------|-------|---------|
| GET | 9 | RBAC, provider not found, NO_BUSINESS, NO_CONFIG, ACTIVE, no DrivingProviderProfile, BUSINESS_INACTIVE, missing capabilities, greeting script truncation |
| suspend-line | 6 | RBAC, provider not found, no profile, no line, already suspended, happy path |
| reactivate-line | 9 | RBAC, provider not found, no business, inactive business, no aiConfig, no line, already ACTIVE, happy path, no profile |

**No Jest syntax remains anywhere in the test suite.**

Verified:
```
grep -r "jest\.(mock|fn|spyOn)" __tests__/   # returns no results
```

---

## Final Verified Test Results

**Command:**
```
npm test \
  __tests__/integration/admin/phase1-ai-receptionist-status.test.ts \
  __tests__/integration/admin/phase1-ai-receptionist-routes.test.ts \
  __tests__/integration/admin/voice-line-assignment.test.ts \
  __tests__/integration/admin/voice-line-assignment-route.test.ts \
  __tests__/integration/admin/voice-line-patch-route.test.ts \
  __tests__/integration/admin/voice-line-concurrency.test.ts
```

**Actual output (3 consecutive runs):**

```
Run 1:  Test Files  6 passed (6)   Tests  67 passed (67)   Duration  2.06s
Run 2:  Test Files  6 passed (6)   Tests  67 passed (67)   Duration  1.86s
Run 3:  Test Files  6 passed (6)   Tests  67 passed (67)   Duration  1.75s
```

**Test breakdown:**

| File | Tests | Type |
|------|-------|------|
| `phase1-ai-receptionist-status.test.ts` | 23 | Pure logic, no DB |
| `phase1-ai-receptionist-routes.test.ts` | 24 | Mocked Prisma + session, no DB |
| `voice-line-assignment.test.ts` | 3 | Real DB, P-prefix isolation |
| `voice-line-assignment-route.test.ts` | 6 | Real DB, P-prefix isolation |
| `voice-line-patch-route.test.ts` | 8 | Real DB + mocked session |
| `voice-line-concurrency.test.ts` | 3 | Real DB, concurrent assignment |
| **Total** | **67** | |

---

## TypeScript

**Command:** `npx tsc --noEmit`  
**Result:** Exit code 0. Zero errors.

---

## Production Build

**Command:** `NODE_OPTIONS=--max-old-space-size=8192 npx next build`  
**Result:** Exit code 0.

**Output:**
```
✓ Compiled successfully
  Linting and checking validity of types ...
  Collecting page data ...
  Generating static pages (0/543) ...
  Generating static pages (135/543)
  Generating static pages (271/543)
  Generating static pages (407/543)
✓ Generating static pages (543/543)
  Finalizing page optimization ...
```

**Note on previous OOM failures:** Earlier build attempts failed with `FATAL ERROR: Zone Allocation failed - process out of memory` using the default heap limit. The build requires `--max-old-space-size=8192` on this machine. That is a local machine constraint, not a code defect. The build succeeds with sufficient heap.

---

## Remaining Limitations

1. **Operational health label** — `receptionistStatus === 'ACTIVE'` is DB-derived state. The admin UI renders "Configured — operational health unverified" for ACTIVE status. No live Vapi or webhook health check exists in Phase 1. This is documented and accurately labelled.

2. **No call logs or usage metrics** — Out of scope for Phase 1.

3. **Subscription tier not re-checked in service** — `assignSpecificVoiceLine()` does not verify that the provider has a PRO+ subscription. That requirement is enforced at the feature-flag level (`getAccountFeatures(provider).aiReceptionist`) and at subscription webhook time (auto-assignment only triggers on PRO+ upgrade). The admin PATCH route uses `requireAdmin()` not `requirePermission(PERM.AI_RECEPTIONIST_MANAGE)`, which means any ADMIN can manually assign a number regardless of the provider's subscription tier. This is intentional for manual edge-case assignment but is worth noting as a policy question.

4. **Browser-receptionist Stage 1 security findings** — This branch does not address those. They are separate work.

---

## Branch State

**Latest commit:** `095b0ad67`  
**Commits ahead of main:** 11  
**Commits behind main:** 0  
**Main branch:** Untouched throughout

```
095b0ad67  docs: Reconcile test history — document verified 67/67 combined result and build success
d3b6164bb  fix(phase1): Replace Jest routes test with Vitest — 24 cases, all passing
ca4c9a102  fix(phase1): Third review — test isolation, concurrency retry, TS error
003c0418f  docs: Phase 1 second corrections report with test evidence
75a860355  fix(phase1): Second review corrections - all 6 findings addressed
9189a4027  docs: Phase 1 corrections report for independent review
e02d99d0e  fix(phase1): Independent review corrections - all 6 findings addressed
874320de5  test: fix unique constraint violations in voice line assignment tests
7d951c029  docs: Phase 1 implementation summary and review guide
e0246bf3b  feat(admin): Phase 1 - AI Receptionist admin tab
f394fed68  fix(admin): Voice line manual assignment - update DrivingProviderProfile not Provider
```

---

## Review Outcome

**Status: APPROVED FOR STAGING** (independent review, Phase 1 final review)

---

## Manual Assignment Override Policy — Confirmed

The voice-line pool PATCH route (`app/api/admin/voice-lines/[id]/route.ts`) uses `requireAdmin()` rather than `requirePermission(PERM.AI_RECEPTIONIST_MANAGE)`. This is intentional.

**Policy:**
- Pool management (assign, release, suspend, reactivate) is an administrative override for exceptional cases, not a subscription entitlement check
- Normal provider eligibility (PRO+ subscription) is enforced by the subscription webhook (auto-assignment) and the AI Receptionist status display
- Manual assignment does not grant or change subscription entitlements
- All pool operations are audit-logged with actor, provider, action, and outcome

This policy is documented in a code comment on the route and may not be changed without separating pool management from receptionist management in the permission model.

---

## Staging Checklist

Before production deployment:

- [ ] Merge `feature/phase1-ai-receptionist-admin` into `main`
- [ ] Deploy to staging environment
- [ ] Assign a real Twilio number to a test provider via admin Voice Lines page
- [ ] Verify number appears in AI Receptionist tab on instructor profile
- [ ] Configure Business AI settings for the test provider
- [ ] Confirm receptionistStatus transitions: NO_CONFIG → CONFIGURED_NO_LINE → ACTIVE
- [ ] Test suspend: status changes to SUSPENDED, audit log entry created
- [ ] Test reactivate: status returns to ACTIVE, audit log entry created
- [ ] Confirm greeting script preview truncates at 120 chars in admin UI
- [ ] Confirm full greeting script is NOT visible in network response
- [ ] Verify non-driving provider (e.g. plumber) shows correct status with Business configured
- [ ] Test as ADMIN without AI_RECEPTIONIST_VIEW: confirm 403 on GET endpoint
- [ ] Test as ADMIN without AI_RECEPTIONIST_MANAGE: confirm 403 on suspend/reactivate

---

## Out of Scope

The browser-receptionist Stage 1 security findings (public cancellation/rescheduling verification weakness) are separate work. Approval of this admin feature branch does not close those findings.
