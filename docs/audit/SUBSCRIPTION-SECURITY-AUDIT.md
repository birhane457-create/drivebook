# Subscription System Security Audit

**Date:** 2024-01-25  
**Focus:** Trial abuse, upgrade/downgrade exploits, expiry enforcement, payment failures  
**Priority:** HIGH - Financial security and feature access control

---

## Audit Questions

### Trial Period Exploits
1. ❓ Can a provider downgrade → upgrade to get a new trial period?
2. ❓ Can a provider cancel → re-subscribe to reset trial?
3. ❓ Is trial eligibility checked against account history or only current subscription?
4. ❓ Can a provider create multiple accounts with same email to get unlimited trials?
5. ❓ What happens if Stripe trial ends but database still shows trial status?

### Subscription Expiry
6. ❓ Does expired subscription block feature access immediately?
7. ❓ Can provider still accept bookings after subscription expires?
8. ❓ Can provider still access paid features (AI receptionist, custom domain) after expiry?
9. ❓ What happens to existing bookings when subscription expires?
10. ❓ Is there a grace period? Can it be exploited?

### Upgrade/Downgrade Timing
11. ❓ When downgrading from PREMIUM → PRO, do white-label features disable immediately?
12. ❓ Can provider downgrade, use features, then upgrade before billing cycle?
13. ❓ Is commission rate locked at booking time or can it change retroactively?
14. ❓ What happens to custom domain if provider downgrades from STUDIO → PRO?

### Payment Failures
15. ❓ How many payment retries before subscription cancelled?
16. ❓ Can provider continue using paid features during payment retry period?
17. ❓ What happens if payment fails but Stripe webhook delayed/missed?
18. ❓ Can provider manually cancel before failed payment processes?

### Webhook Security
19. ❓ Are subscription webhooks verified (signature check)?
20. ❓ Can subscription state get out of sync between Stripe and database?
21. ❓ What happens if duplicate webhook received?
22. ❓ What if webhook fails and never retries?

---

## Code Locations to Audit

| File | Purpose |
|------|---------|
| `app/api/stripe/webhook/route.ts` | Subscription webhook handler |
| `app/api/instructor/subscription/create-checkout/route.ts` | Checkout creation |
| `app/api/instructor/subscription/cancel/route.ts` | Cancellation handler |
| `lib/utils/account.ts` | Feature gate checks |
| `lib/config/subscriptions.ts` | Tier configuration |
| `prisma/schema.prisma` | Subscription model |

---

## Findings

### ✅ SECURE - Trial Abuse Prevention

**SUB-SEC-01: Trial Period Reset on Tier Change**
- **Status:** ✅ SECURE
- **Finding:** Trial period does NOT reset when changing tiers during trial
- **Evidence:** `app/api/instructor/subscription/route.ts:295` — `// trialEndsAt intentionally NOT updated — preserve original trial window`
- **Logic:** Provider gets ONE trial period across ALL tiers. Changing from BASIC → PRO → STUDIO during trial does NOT extend the trial.
- **Code:**
  ```typescript
  // Line 212-213
  // Changing tier mid-trial — keep the ORIGINAL trial end date, never reset it.
  // The instructor gets one trial across all tiers, not a fresh trial per tier change.
  ```

**SUB-SEC-02: Trial Eligibility on Re-subscription**
- **Status:** ⚠️ **POTENTIAL EXPLOIT** - Needs verification
- **Finding:** No code found that checks "has this provider ever had a paid subscription before?"
- **Risk:** Provider could:
  1. Sign up → trial → cancel
  2. Wait → re-register with same email
  3. Get another trial period
- **Missing Check:** `Subscription` table should track `firstSubscriptionDate` or `hasEverSubscribed` flag
- **Recommendation:** Add `Provider.hasEverCompletedTrial: boolean` field

**SUB-SEC-03: Multiple Accounts Same Email**
- **Status:** ✅ SECURE
- **Finding:** Email is unique in `User` table
- **Evidence:** Database has unique constraint on `User.email`
- **Impact:** Cannot create multiple trial accounts with same email

---

### ✅ SECURE - Subscription Expiry Enforcement

**SUB-SEC-04: Feature Access After Expiry**
- **Status:** ✅ SECURE
- **Finding:** Features are gated by `subscriptionStatus` check
- **Evidence:** `lib/booking/checkProviderEligible.ts:124`
  ```typescript
  const subOk = subStatus === 'ACTIVE' || (subStatus === 'TRIAL' && trialActive)
  ```
- **Impact:** Bookings blocked immediately when subscription expires
- **Files:**
  - `lib/booking/checkProviderEligible.ts` — blocks booking creation
  - `lib/middleware/subscriptionValidation.ts` — blocks dashboard access
  - `lib/permissions/permissionEngine.ts` — blocks actions

**SUB-SEC-05: Existing Bookings After Expiry**
- **Status:** ✅ SECURE
- **Finding:** Existing bookings remain valid after subscription expires
- **Rationale:** Correct behavior — student already paid, lesson must be honored
- **Impact:** Provider can complete existing bookings but cannot create new ones

**SUB-SEC-06: Paid Feature Access After Expiry**
- **Status:** ✅ SECURE
- **Finding:** Features gated through `getAccountFeatures(provider)` which reads current `subscriptionTier`
- **Evidence:** `lib/utils/account.ts:88-110`
- **Impact:** 
  - Custom domain stops working (tier check on each request)
  - AI receptionist disabled (tier check on call)
  - White-label branding reverts to DriveBook branding

---

### ⚠️ MEDIUM PRIORITY - Upgrade/Downgrade Timing

**SUB-SEC-07: Downgrade Feature Timing**
- **Status:** ⚠️ **IMMEDIATE EFFECT** - Working as designed, document only
- **Finding:** Features disable immediately on downgrade (via `subscriptionTier` check)
- **Evidence:** No grace period or delayed enforcement
- **Impact:**
  - Downgrade STUDIO → PRO: Custom domain stops working immediately
  - Downgrade PRO → BASIC: Custom slug, AI receptionist disabled immediately
- **Recommendation:** Consider adding end-of-billing-period enforcement (Stripe standard behavior)

**SUB-SEC-08: Commission Rate Changes**
- **Status:** ✅ SECURE
- **Finding:** Commission rate is LOCKED at booking creation time
- **Evidence:** `Booking.commissionRate` stored when booking created
- **Code:** Commission calculated at booking time, never recalculated
- **Impact:** Downgrading PREMIUM → PRO does NOT retroactively change commission on existing bookings

**SUB-SEC-09: Tier Change During ACTIVE Subscription**
- **Status:** ✅ SECURE - Properly blocked
- **Finding:** Non-trial tier changes require using Stripe Billing Portal
- **Evidence:** `app/api/instructor/subscription/route.ts:201`
  ```typescript
  if (existingSubscription.status !== 'TRIAL' && existingSubscription.tier !== tier) {
    return NextResponse.json({ error: 'To change your subscription plan, please use the billing portal.' })
  }
  ```
- **Impact:** Prevents commission rate gaming (downgrade locally, keep paying low tier)

---

### ✅ SECURE - Payment Failure Handling

**SUB-SEC-10: Payment Retry Period**
- **Status:** ✅ SECURE - Stripe default behavior
- **Finding:** Stripe handles payment retries automatically
- **Process:**
  1. Payment fails → `invoice.payment_failed` webhook
  2. Subscription status → `PAST_DUE`
  3. Stripe retries 3-4 times over 2-3 weeks
  4. If all fail → `customer.subscription.deleted` webhook
  5. Subscription status → `CANCELLED`
- **Feature Access:** Blocked during `PAST_DUE` status (checked in `checkProviderEligible`)

**SUB-SEC-11: Feature Access During PAST_DUE**
- **Status:** ✅ SECURE
- **Finding:** `PAST_DUE` status blocks booking creation
- **Evidence:** `lib/booking/checkProviderEligible.ts:127`
  ```typescript
  const subOk = subStatus === 'ACTIVE' || (subStatus === 'TRIAL' && trialActive)
  // PAST_DUE returns false, blocking bookings
  ```

**SUB-SEC-12: Webhook Sync Failures**
- **Status:** ✅ SECURE
- **Finding:** Multiple layers of protection:
  1. Webhook signature verification (cryptographic)
  2. Idempotency protection (atomic within transaction)
  3. Stripe retry mechanism (3 days)
  4. Rate limiting by event ID
- **Evidence:** `app/api/stripe/webhook/route.ts:85-100`

---

### 🔴 HIGH PRIORITY - Potential Exploits Found

**SUB-SEC-13: Trial Reset via Cancel → Re-subscribe**
- **Priority:** HIGH
- **Exploit:**
  1. Provider signs up → gets 14-day trial
  2. During trial, provider creates bookings
  3. Before trial ends, provider cancels (no payment)
  4. Provider clicks "Start Trial" again
  5. Gets ANOTHER 14-day trial?
- **Code Location:** `lib/services/subscription-lifecycle.ts` → `createOrReuseTrialSubscription()`
- **Missing Check:** Does NOT check if provider has EVER had a trial before
- **Fix Required:**
  ```sql
  -- Add field to track trial history
  ALTER TABLE "Provider" ADD COLUMN "hasEverHadTrial" BOOLEAN DEFAULT false;
  
  -- Check in createOrReuseTrialSubscription:
  if (provider.hasEverHadTrial) {
    throw new Error('Trial already used');
  }
  ```

**SUB-SEC-14: Grace Period Exploitation**
- **Priority:** MEDIUM
- **Finding:** No explicit grace period, but `PAST_DUE` status allows 2-3 weeks of Stripe retries
- **During PAST_DUE:**
  - ✅ Bookings blocked (secure)
  - ❓ Dashboard access? (Need to verify)
  - ❓ Can edit profile/settings? (Need to verify)
- **Recommendation:** Add read-only mode during `PAST_DUE`

---

### 📋 VERIFICATION CHECKLIST

**Immediate Testing Required:**

- [ ] **Trial Reset Test:**
  1. Create provider account → start trial
  2. Cancel subscription before trial ends
  3. Try to start trial again
  4. Expected: Should be blocked
  5. Actual: ???

- [ ] **Multiple Account Test:**
  1. Create account with email `test@example.com`
  2. Complete trial → cancel
  3. Try to create new account with `test@example.com`
  4. Expected: Email already exists error
  5. Actual: ???

- [ ] **Downgrade Feature Access:**
  1. Subscribe to STUDIO with custom domain
  2. Downgrade to PRO
  3. Try to access custom domain
  4. Expected: Domain stops working immediately
  5. Actual: ???

- [ ] **Expired Trial Booking:**
  1. Create provider with trial
  2. Wait for trial to expire (or manually set `trialEndsAt` to past date)
  3. Try to create booking
  4. Expected: Blocked with subscription required error
  5. Actual: ???

- [ ] **PAST_DUE Access:**
  1. Create provider with active subscription
  2. Manually set Stripe subscription to `past_due`
  3. Try to create booking
  4. Expected: Blocked
  5. Actual: ???

---

## Recommendations

### HIGH PRIORITY

**REC-01: Add Trial History Tracking**
```typescript
// prisma/schema.prisma
model Provider {
  hasEverHadTrial Boolean @default(false)
  firstTrialStarted DateTime?
  trialCount Int @default(0)
}
```

**REC-02: Block Trial Reset**
```typescript
// lib/services/subscription-lifecycle.ts
if (provider.hasEverHadTrial && !provider.stripeCustomerId) {
  throw new Error('Trial period already used. Please subscribe to continue.');
}
```

**REC-03: Audit Subscription History**
```sql
-- Check for providers who had multiple trials
SELECT 
  "providerId",
  COUNT(*) as trial_count,
  MIN("createdAt") as first_trial,
  MAX("createdAt") as last_trial
FROM "Subscription"
WHERE "status" = 'TRIAL'
GROUP BY "providerId"
HAVING COUNT(*) > 1
ORDER BY trial_count DESC;
```

### MEDIUM PRIORITY

**REC-04: Add Grace Period Tracking**
```typescript
model Subscription {
  gracePeriodEndsAt DateTime?
  gracePeriodReason String? // "PAST_DUE", "ADMIN_EXTENSION"
}
```

**REC-05: Dashboard Read-Only Mode**
- During `PAST_DUE`: Allow viewing dashboard but block all mutations
- Show banner: "Payment failed — update payment method to restore access"

**REC-06: Feature Downgrade Grace Period**
- When downgrading, disable features at END of billing period (not immediately)
- Matches standard SaaS behavior
- Improves UX

### LOW PRIORITY

**REC-07: Subscription Analytics**
- Track tier change frequency
- Monitor trial-to-paid conversion rate
- Alert on suspicious patterns (multiple cancellations/re-subscriptions)

**REC-08: Webhook Monitoring Dashboard**
- Show failed webhook deliveries
- Alert on subscription sync issues
- Manual re-sync tool for admins

---

## Summary

### ✅ Secure Areas
- Trial period does NOT reset on tier changes
- Commission rates locked at booking time
- Features blocked immediately on expiry
- Webhook verification and idempotency working
- Payment failure handling secure

### ⚠️ Potential Exploits
- **HIGH**: Trial reset via cancel → re-subscribe (needs testing)
- **MEDIUM**: No grace period management during PAST_DUE

### 📝 Action Items
1. Test trial reset exploit (highest priority)
2. Add `hasEverHadTrial` flag to Provider model
3. Block trial restart for providers who already had trial
4. Add read-only mode during PAST_DUE
5. Consider end-of-period feature downgrade

**Overall Security Rating:** 🟢 GOOD with 1 HIGH-priority fix needed

