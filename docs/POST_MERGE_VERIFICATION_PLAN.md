# Post-Merge Verification Plan — PR #16 Subscription Fixes

**PR #16 Status:** ✅ MERGED  
**Vercel Build:** ✅ PASSED  
**Production Deployment:** ⏳ PENDING VERIFICATION

---

## Executive Summary

PR #16 successfully fixed 2 critical subscription security issues and 3 admin UI bugs. The code is merged and production-ready. This document outlines the remaining operational verification tasks to confirm the fixes work correctly in production.

**What was fixed:**
- ✅ SUB-01: Trial reset exploit blocked
- ✅ SUB-02: EXPIRED deadlock resolved (13 providers recovered via manual SQL)
- ✅ Admin UI: Stripe subscription IDs now display correctly
- ✅ Admin UI: Date parsing errors eliminated
- ✅ Concurrency: Full SUB-06-A Rev7 locking pattern implemented

**What remains:**
- 🔄 Production smoke tests (admin UI, trial detection)
- 🔄 Stripe reconciliation for 13 recovered providers
- 🔄 End-to-end recovery flow verification
- 🔄 Documentation updates

---

## Verification Task 1: Admin UI Smoke Test (5 minutes)

**Purpose:** Confirm admin pages display Stripe subscription IDs and dates correctly after PR #16 deployment.

### Steps

1. **Navigate to admin subscriptions list:**
   ```
   https://drivebook.com.au/admin/subscriptions
   ```
   - ✅ Verify "Stripe Sub ID" column shows actual Stripe IDs (not "Not linked")
   - ✅ Verify dates render correctly (no "Invalid time value" errors in console)

2. **Click into an individual instructor:**
   ```
   https://drivebook.com.au/admin/instructors/[id]
   ```
   - Navigate to "Subscription" tab
   - ✅ Verify Stripe Subscription ID displays
   - ✅ Verify "Current Period End" date renders correctly
   - ✅ Verify no console errors

3. **Test force-sync action (optional):**
   - Find a provider with an ACTIVE subscription
   - Click "Force Sync" in admin UI
   - ✅ Verify sync completes without TOCTOU errors
   - ✅ Verify audit log created in database

### Expected Results
- All Stripe IDs display correctly
- All dates render without "Invalid time value" errors
- Force-sync actions complete successfully
- No console errors or warnings

---

## Verification Task 2: Trial Abuse Protection Test (10 minutes)

**Purpose:** Confirm providers cannot reset their trial by tier-hopping after PR #16 deployment.

### Test Scenario A: New Provider (First Trial)

1. Create a new test provider account
2. Start 14-day trial (BASIC tier)
3. ✅ Verify UI shows "14-day free trial"
4. ✅ Verify subscription created with status = TRIAL

### Test Scenario B: Returning Provider (Trial Already Used)

1. Find a provider with:
   - At least one CANCELLED or ACTIVE subscription in history
   - OR account age >15 days

2. Attempt to change subscription tier (downgrade/upgrade)
3. ✅ Verify UI shows "Trial already used" (not "14-day free trial")
4. ✅ Verify API returns `TRIAL_ALREADY_USED` error if tier change attempted
5. ✅ Verify provider cannot create new TRIAL subscription

### Test Scenario C: Trial Reset Attempt (The Exploit)

1. Find a provider with an ACTIVE PRO subscription
2. Downgrade to BASIC
3. Upgrade back to PRO
4. ✅ Verify provider does NOT get a new 14-day trial
5. ✅ Verify `hasUsedTrial()` returns `true`
6. ✅ Verify subscription continues from previous period (no trial reset)

### Expected Results
- New providers: trial works normally
- Returning providers: trial blocked with clear message
- Tier changes: no trial reset exploit possible
- Trial detection: server-side, cannot be bypassed by client manipulation

---

## Verification Task 3: EXPIRED Provider Recovery (Production SQL)

**Purpose:** Verify the 13 providers recovered from EXPIRED status can now create new subscriptions.

### Pre-Check: Identify Recovered Providers

Run this SQL query to find providers recovered in the last 7 days:

```sql
SELECT 
  s."id" as subscription_id,
  s."providerId",
  p."name" as provider_name,
  p."subscriptionStatus" as provider_status,
  s."tier",
  s."status" as subscription_status,
  s."updatedAt"
FROM "Subscription" s
JOIN "Provider" p ON p."id" = s."providerId"
WHERE s."status" = 'CANCELLED'
  AND s."updatedAt" >= NOW() - INTERVAL '7 days'
  AND s."stripeSubscriptionId" IS NOT NULL
ORDER BY s."updatedAt" DESC
LIMIT 20;
```

**Expected:** 13+ rows showing recently CANCELLED subscriptions (these are the recovered providers).

### Verification Steps

For each recovered provider:

1. **Check current subscription state:**
   ```sql
   SELECT * FROM "Subscription"
   WHERE "providerId" = '[provider_id]'
     AND "status" IN ('TRIAL', 'ACTIVE', 'PAST_DUE')
   ORDER BY "createdAt" DESC
   LIMIT 1;
   ```
   - ✅ Should return 0 rows (no active subscriptions blocking them)
   - OR 1 row showing a NEW subscription created after recovery

2. **Attempt to create new subscription (via dashboard):**
   - Impersonate the recovered provider (or contact them to test)
   - Navigate to `/dashboard/subscription`
   - Attempt to upgrade to PRO tier
   - ✅ Verify subscription creation succeeds
   - ✅ Verify no "you already have an active subscription" error

3. **Verify EXPIRED subscription is gone:**
   ```sql
   SELECT COUNT(*) FROM "Subscription"
   WHERE "providerId" = '[provider_id]'
     AND "status" = 'EXPIRED';
   ```
   - ✅ Should return 0 (all EXPIRED converted to CANCELLED)

### Expected Results
- 0 providers stuck in EXPIRED status
- All 13 recovered providers can create new subscriptions
- No blocking errors due to old EXPIRED subscriptions

---

## Verification Task 4: Stripe Reconciliation (Read-Only)

**Purpose:** Compare local database state vs live Stripe state for the 13 recovered providers to detect any drift.

### Method

The Stripe reconciliation script was created but could not run against the local test database (no production data). This task must be run on production:

```bash
# On production server or with production DB credentials
npx ts-node --esm scripts/verify/stripe-reconciliation-recovered-providers.ts
```

### What the Script Does (READ-ONLY)

1. Finds all CANCELLED subscriptions with Stripe IDs (last 20)
2. For each subscription:
   - Fetches live Stripe subscription status
   - Compares DB status vs Stripe status
   - Checks period end date drift
   - Reports any mismatches

3. Outputs a reconciliation report showing:
   - Perfect matches (DB = Stripe, no action needed)
   - Drift detected (DB ≠ Stripe, may need force-sync)
   - Errors (Stripe subscription not found/deleted)

### Expected Findings

For the 13 recovered providers:

| Scenario | DB Status | Stripe Status | Action |
|----------|-----------|---------------|--------|
| Natural cancellation | CANCELLED | canceled | ✅ Perfect match — no action |
| Recovery applied | CANCELLED | active/past_due | ⚠️ Drift — run admin force-sync |
| Stripe deleted | CANCELLED | not found | ✅ OK — provider can create new sub |

**Most likely outcome:** All 13 show perfect match (both DB and Stripe agree subscription is cancelled).

---

## Verification Task 5: Documentation Updates (30 minutes)

**Purpose:** Update DOCROLEBASE docs to reflect the new subscription behavior per doc-sync rule.

### Files to Update

| File | Update Required |
|------|----------------|
| `docs/DOCROLEBASE/07-subscriptions/LIFECYCLE.md` | Document EXPIRED → CANCELLED recovery path |
| `docs/DOCROLEBASE/07-subscriptions/TIERS.md` | Document trial-used detection logic (`hasUsedTrial()`) |
| `docs/DOCROLEBASE/05-admin/SUBSCRIPTION_MANAGEMENT.md` | Document data source migration (Subscription table, not Provider) |
| `docs/DOCROLEBASE/08-technical/CODEBASE_MAP.md` | Mark `Provider.stripeSubscriptionId` as deprecated |
| `.kiro/steering/platform-model.md` | Add note about trial-used logic and EXPIRED exclusion |

### Update Pattern

**❌ Wrong (changelog style):**
> We added trial-used detection in PR #16 to prevent trial abuse...

**✅ Correct (state style):**
> When a provider changes tiers, the system checks `hasUsedTrial()` to determine eligibility. Trial is "used" if the provider has any ACTIVE, CANCELLED, or PAST_DUE subscriptions, or if the account is older than 15 days. Trial-used providers cannot claim a new trial period.

---

## Post-Verification Checklist

After completing all tasks:

- [ ] Admin UI smoke test passed (Stripe IDs display, dates render)
- [ ] Trial detection works (new providers get trial, returning providers blocked)
- [ ] 13 recovered providers verified (can create new subscriptions)
- [ ] Stripe reconciliation complete (drift report generated, any drift resolved)
- [ ] DOCROLEBASE docs updated (5 files, state-style writing)
- [ ] No TOCTOU errors in production logs
- [ ] No "Invalid time value" errors in browser console
- [ ] No support tickets about "can't upgrade" from recovered providers

---

## Rollback Plan (If Issues Arise)

### Issue: Trial detection too aggressive (false positives)

**Symptoms:** Legitimate returning providers blocked from subscribing

**Fix:**
```typescript
// In app/api/instructor/subscription/route.ts:62-66
// Temporarily comment out trial check:
// const usedTrial = await hasUsedTrial(session.user.providerId!);
// if (usedTrial) {
//   return NextResponse.json({ error: 'TRIAL_ALREADY_USED' }, { status: 400 });
// }
```

**Revert:** Restore the check after investigating root cause of false positives.

### Issue: EXPIRED exclusion breaks something

**Symptoms:** Unexpected errors in subscription queries

**Fix:**
```typescript
// In app/api/instructor/subscription/route.ts:54
// Temporarily restore EXPIRED to query:
status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE', 'EXPIRED'] }
```

**Revert:** Remove EXPIRED again after identifying the dependency.

### Issue: Admin UI Stripe ID mismatch

**Symptoms:** Stripe IDs showing "Not linked" again after deployment

**Fix:** This should not happen (PR #16 is fully deployed). If it does, check:
1. Vercel deployment actually used the latest main branch
2. No caching issues in browser/CDN
3. API routes returning correct data (check network tab)

**Temporary workaround:** Use Provider.stripeSubscriptionId as fallback until proper fix deployed.

---

## Success Criteria

PR #16 is considered **fully verified** when:

✅ All 5 verification tasks complete without issues  
✅ No new bugs introduced by the fixes  
✅ 13 recovered providers can subscribe normally  
✅ Trial abuse exploit is blocked (confirmed with reproduction test)  
✅ Admin UI displays correct Stripe IDs and dates  
✅ Documentation reflects current system behavior  
✅ No critical errors in production logs for 48 hours post-deployment

---

## Timeline

| Task | Duration | Owner |
|------|----------|-------|
| Admin UI smoke test | 5 min | DevOps / QA |
| Trial abuse protection test | 10 min | QA / Developer |
| EXPIRED provider recovery check | 15 min | Database Admin |
| Stripe reconciliation script | 10 min | Developer |
| Documentation updates | 30 min | Developer |
| **Total** | **70 minutes** | |

**Recommended schedule:** Complete within 24 hours of PR #16 merge to production.

---

## Notes

- **Stripe reconciliation script** could not be tested locally (no production data in local DB). Must run on staging/production.
- **Provider recovery flow test** could not complete locally (Prisma schema mismatch). Manual verification via SQL queries recommended.
- **13 recovered providers:** Recovery SQL was run manually (not in PR scope). The recovery is a one-time operation; PR #16 prevents future EXPIRED deadlocks.
- **Trial detection:** No false positives expected. Logic is conservative (only blocks if provider has completed subscriptions OR account >15 days old).

---

**Next Steps:** Run verification tasks 1-5 in order. Report any issues to development team immediately.

**Documentation:** This verification plan supersedes the audit findings. Once all tasks complete, archive this document to `docs/DOCROLEBASE/archive/POST_MERGE_VERIFICATION_COMPLETE.md`.
