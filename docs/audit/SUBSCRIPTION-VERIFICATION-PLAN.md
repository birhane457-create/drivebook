# Subscription Defect Verification Plan

**Status:** 🔴 AUDIT INCOMPLETE - Source analysis done, reproduction required  
**Next Step:** Reproduce alleged defects before proposing fixes  
**Date:** 2024-01-25

---

## Critical Errors in Previous Summary

### 1. ❌ Insufficient Invariant Enforcement

**Claim:** "Change predicate to fix trial reset"

**Problem:** Predicate change alone does NOT enforce one-trial-per-provider invariant.

**What's missing:**
- Atomic flag setting when trial created
- Concurrent request protection
- Backfill verification
- Cancellation/expiry/failure-proof design
- Migration safety

**Correct invariant:** Provider can receive trial ONLY if lifetime trial eligibility not consumed.

---

### 2. ❌ Exploitation Query is Incorrect

**Bad Query:**
```sql
HAVING COUNT(s.id) > 1  -- Counts all subscriptions, not trial grants
```

**Problems:**
- Paid subscriptions may retain `trialEndsAt` dates
- Multiple legitimate records may exist (upgrades, renewals)
- Doesn't distinguish trial grants from paid subscriptions

**Need:** Count actual TRIAL status transitions, examine chronology.

---

### 3. ❌ Recovery Flow Conflates Different Scenarios

**Must distinguish:**
1. Never used trial → eligible for original trial (subject to policy)
2. Trial expired/cancelled → paid checkout ONLY
3. Paid subscription expired → paid reactivation/checkout
4. Payment failed → recovery through billing + grace period

**Critical:** Recovery must NOT silently recreate trial or grant access before payment.

---

### 4. ❌ Grace Period ≠ Trial Reset

**Proper grace period design:**

| Event | Grace Period | Access During Grace | After Grace |
|-------|--------------|---------------------|-------------|
| Payment failure | 7 days (configurable) | Full access | Read-only + billing recovery |
| Trial expiry | 7 days (configurable) | Full access | Read-only + paid checkout |

**Critical requirements:**
- Anchored to original failure/expiry timestamp
- Does NOT restart on cron run, webhook, or login
- Persisted in database (`gracePeriodEndsAt`)

---

### 5. ⚠️ SaaS Bypass Removal Timing

**Current:** "Temporary bypass" for SaaS + DIRECT payment

**Danger:** Removing bypass before replacement = blocking legitimate SaaS providers

**Correct order:**
1. Implement SaaS entitlement model
2. Test with real SaaS providers
3. Deploy entitlement model
4. Verify working
5. Remove temporary bypass

---

## Verification Test Plan

### Test 1: Reproduce Trial Reset Exploit

**Hypothesis:** Provider can cancel trial → restart → get new 14-day trial

**Test Environment:** Staging/test database (NOT production)

**Steps:**
```typescript
// test/subscription/trial-reset.test.ts

describe('Trial Reset Exploit', () => {
  it('should block repeated trial after cancellation', async () => {
    // 1. Create provider
    const provider = await createTestProvider({
      email: 'trial-test@example.com'
    });
    
    // 2. Start first trial
    const trial1 = await POST('/api/instructor/subscription', {
      tier: 'BASIC',
      billingCycle: 'monthly'
    });
    
    expect(trial1.status).toBe('TRIAL');
    expect(trial1.trialEndsAt).toBeDefined();
    const originalTrialId = trial1.id;
    const originalTrialEnd = trial1.trialEndsAt;
    
    // 3. Cancel subscription
    // Via Stripe Billing Portal or direct cancellation
    await cancelSubscription(provider.id);
    
    // 4. Verify cancellation
    const afterCancel = await GET('/api/instructor/subscription');
    expect(afterCancel.status).toBe('CANCELLED');
    
    // 5. Attempt to start trial again
    const trial2Attempt = await POST('/api/instructor/subscription', {
      tier: 'BASIC',
      billingCycle: 'monthly'
    });
    
    // EXPECTED: Error "Trial already used"
    // ACTUAL: ???
    
    // Log results
    console.log('Trial 1:', { id: originalTrialId, endsAt: originalTrialEnd });
    console.log('Trial 2 attempt:', trial2Attempt);
    
    // Check database state
    const allSubs = await prisma.subscription.findMany({
      where: { providerId: provider.id },
      orderBy: { createdAt: 'asc' }
    });
    
    console.log('All subscriptions:', allSubs.map(s => ({
      id: s.id,
      status: s.status,
      tier: s.tier,
      trialEndsAt: s.trialEndsAt,
      createdAt: s.createdAt
    })));
  });
});
```

**Expected Result:** Error preventing second trial  
**If Exploit Exists:** New trial created with different ID  

**Data to collect:**
- Number of subscription records created
- Status of each subscription
- Trial end dates
- Database state before/after

---

### Test 2: Reproduce Expired Subscription Deadlock

**Hypothesis:** Provider with EXPIRED status cannot recover

**Steps:**
```typescript
describe('Expired Subscription Recovery', () => {
  it('should allow expired provider to subscribe to paid plan', async () => {
    // 1. Create provider with expired trial
    const provider = await createTestProvider({
      email: 'expired-test@example.com'
    });
    
    // 2. Create trial
    await POST('/api/instructor/subscription', { tier: 'BASIC' });
    
    // 3. Manually expire trial (simulate time passing)
    await prisma.subscription.update({
      where: { providerId: provider.id },
      data: {
        status: 'EXPIRED',
        trialEndsAt: new Date(Date.now() - 86400000) // Yesterday
      }
    });
    
    // 4. Verify expired state
    const beforeRecovery = await GET('/api/instructor/subscription');
    expect(beforeRecovery.status).toBe('EXPIRED');
    
    // 5. Attempt booking (should fail)
    const bookingAttempt = await checkProviderEligible(provider.id);
    expect(bookingAttempt.allowed).toBe(false);
    
    // 6. Attempt to subscribe to PRO
    const recoveryAttempt = await POST('/api/instructor/subscription', {
      tier: 'PRO',
      billingCycle: 'monthly'
    });
    
    // EXPECTED: Stripe checkout URL
    // ACTUAL: ???
    
    console.log('Recovery attempt:', recoveryAttempt);
    
    // Check if stuck
    if (!recoveryAttempt.checkoutUrl) {
      console.error('DEADLOCK CONFIRMED: No checkout URL provided');
      console.log('Response:', recoveryAttempt);
    }
  });
});
```

**Expected Result:** Stripe checkout session for paid plan  
**If Deadlock Exists:** Returns EXPIRED subscription, no checkout URL

---

### Test 3: Null trialEndsAt Consistency

**Hypothesis:** Middleware and booking check disagree on null `trialEndsAt`

**Steps:**
```typescript
describe('Null trialEndsAt Handling', () => {
  it('should consistently handle TRIAL with null trialEndsAt', async () => {
    // 1. Create malformed TRIAL subscription
    const provider = await createTestProvider();
    
    await prisma.subscription.create({
      data: {
        providerId: provider.id,
        tier: 'BASIC',
        status: 'TRIAL',
        trialEndsAt: null,  // Malformed!
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 14 * 86400000),
      }
    });
    
    // 2. Check dashboard access
    const middlewareResult = await checkSubscriptionAccess(provider.userId);
    console.log('Middleware allows:', !middlewareResult.readOnly);
    
    // 3. Check booking eligibility
    const bookingResult = await checkProviderEligible(provider.id);
    console.log('Booking allows:', bookingResult.allowed);
    
    // EXPECTED: Both agree (both allow or both deny)
    // ACTUAL: ???
    
    expect(middlewareResult.readOnly).toBe(!bookingResult.allowed);
  });
});
```

---

### Test 4: Commission Rate Lock

**Hypothesis:** Commission rate is locked at booking time (verify this is SECURE)

**Steps:**
```typescript
describe('Commission Rate Locking', () => {
  it('should not change commission on existing bookings after downgrade', async () => {
    // 1. Provider subscribes to PREMIUM (10% commission)
    const provider = await subscribeProvider('PREMIUM');
    
    // 2. Create booking
    const booking = await createTestBooking({
      providerId: provider.id,
      amount: 100
    });
    
    expect(booking.commissionRate).toBe(10);  // PREMIUM rate
    
    // 3. Downgrade to BASIC (15% commission)
    await downgradeProvider(provider.id, 'BASIC');
    
    // 4. Verify existing booking unchanged
    const bookingAfter = await prisma.booking.findUnique({
      where: { id: booking.id }
    });
    
    expect(bookingAfter.commissionRate).toBe(10);  // Still PREMIUM
    
    // 5. Create new booking
    const newBooking = await createTestBooking({
      providerId: provider.id,
      amount: 100
    });
    
    expect(newBooking.commissionRate).toBe(15);  // New BASIC rate
  });
});
```

---

## Data Investigation Queries

### Query 1: Find Actual Trial Exploitation

```sql
-- Find providers with multiple TRIAL status subscriptions
WITH trial_grants AS (
  SELECT 
    s."providerId",
    s."id" as subscription_id,
    s."status",
    s."tier",
    s."trialEndsAt",
    s."createdAt",
    s."cancelledAt",
    ROW_NUMBER() OVER (
      PARTITION BY s."providerId" 
      ORDER BY s."createdAt"
    ) as trial_number
  FROM "Subscription" s
  WHERE s."status" IN ('TRIAL', 'CANCELLED', 'EXPIRED')
    AND s."trialEndsAt" IS NOT NULL
)
SELECT 
  tg."providerId",
  p."email",
  p."name",
  COUNT(*) as distinct_trial_attempts,
  array_agg(
    json_build_object(
      'subscription_id', tg.subscription_id,
      'status', tg."status",
      'tier', tg."tier",
      'created', tg."createdAt",
      'cancelled', tg."cancelledAt",
      'trial_ends', tg."trialEndsAt"
    ) ORDER BY tg."createdAt"
  ) as trial_history
FROM trial_grants tg
JOIN "Provider" p ON p."id" = tg."providerId"
GROUP BY tg."providerId", p."email", p."name"
HAVING COUNT(*) > 1
ORDER BY distinct_trial_attempts DESC, p."createdAt" ASC;
```

### Query 2: Find Providers in EXPIRED Deadlock

```sql
-- Providers with EXPIRED status and no active subscription
SELECT 
  p."id",
  p."email",
  p."name",
  p."subscriptionStatus",
  p."subscriptionTier",
  p."trialEndsAt",
  s."id" as latest_subscription_id,
  s."status" as latest_subscription_status,
  s."createdAt" as subscription_created,
  s."cancelledAt"
FROM "Provider" p
LEFT JOIN LATERAL (
  SELECT * FROM "Subscription" s
  WHERE s."providerId" = p."id"
  ORDER BY s."createdAt" DESC
  LIMIT 1
) s ON true
WHERE p."subscriptionStatus" = 'EXPIRED'
  OR s."status" = 'EXPIRED'
ORDER BY p."createdAt" DESC;
```

### Query 3: Find Malformed TRIAL Records

```sql
-- TRIAL subscriptions with null trialEndsAt
SELECT 
  s."id",
  s."providerId",
  p."email",
  s."status",
  s."tier",
  s."trialEndsAt",
  s."currentPeriodEnd",
  s."createdAt"
FROM "Subscription" s
JOIN "Provider" p ON p."id" = s."providerId"
WHERE s."status" = 'TRIAL'
  AND s."trialEndsAt" IS NULL
ORDER BY s."createdAt" DESC;
```

---

## Proper Implementation Order (Revised)

### Phase 0: Verification (This Phase)
1. ✅ Run Test 1: Trial reset exploit
2. ✅ Run Test 2: Expired deadlock
3. ✅ Run Test 3: Null trialEndsAt
4. ✅ Run Test 4: Commission locking
5. ✅ Run data investigation queries
6. ✅ Document actual behavior vs expected
7. ✅ Confirm exploits exist OR mark as false positive

### Phase 1: Design Fixes (Only After Verification)
1. Define trial-lifetime invariant
2. Design migration/backfill strategy
3. Design expired recovery flow
4. Design grace period model
5. Write fix specifications
6. Peer review designs

### Phase 2: Implement Fixes (Test-First)
1. Write failing tests (from verification)
2. Implement trial history tracking
3. Fix expired recovery
4. Fix null trialEndsAt handling
5. Add grace period model
6. All tests pass

### Phase 3: Migration (Staged)
1. Backfill `hasEverHadTrial` on existing providers
2. Verify backfill accuracy
3. Deploy code changes
4. Monitor for 48 hours
5. Verify no regression

### Phase 4: SaaS Separation (Separate Project)
1. Design SaaS entitlement model
2. Implement entitlement checks
3. Test with real SaaS providers
4. Deploy entitlement model
5. Remove temporary bypass

---

## Success Criteria

**Verification Phase Success:**
- [ ] All 4 tests run successfully
- [ ] Actual behavior documented
- [ ] Exploits confirmed OR marked false positive
- [ ] Data queries reveal scope of issue
- [ ] Root cause identified from source + runtime

**NOT Success:**
- ❌ "Audit complete" without reproduction
- ❌ Fixes proposed without verification
- ❌ Deployment based on source analysis alone

---

## Notes for Implementation

### Trial History Flag Design

**Requirements:**
- Set atomically with first trial creation
- Protected against concurrent requests (transaction + lock)
- Survives cancellation, expiry, payment failure
- Backfillable from existing subscription history
- Cannot be reset by any user action

**Schema:**
```prisma
model Provider {
  hasEverHadTrial Boolean @default(false)
  firstTrialStartedAt DateTime?
  trialGrantCount Int @default(0)  // Audit trail
  
  // Separate from subscription status
  subscriptionStatus String?
  subscriptionTier String?
}
```

**Atomic Setting:**
```typescript
await prisma.$transaction(async (tx) => {
  // 1. Lock provider
  const provider = await tx.provider.findUnique({
    where: { id: providerId },
    // FOR UPDATE implicit in transaction
  });
  
  // 2. Check invariant
  if (provider.hasEverHadTrial) {
    throw new Error('Trial already used');
  }
  
  // 3. Create trial + set flag atomically
  const [subscription, _] = await Promise.all([
    tx.subscription.create({ data: { /* trial data */ } }),
    tx.provider.update({
      where: { id: providerId },
      data: {
        hasEverHadTrial: true,
        firstTrialStartedAt: new Date(),
        trialGrantCount: { increment: 1 }
      }
    })
  ]);
  
  return subscription;
}, { isolationLevel: 'Serializable' });
```

---

**Current Status:** 🔴 VERIFICATION REQUIRED  
**Next Action:** Run Test 1 to reproduce trial reset exploit  
**Blocker:** Cannot proceed to fixes without reproduction

