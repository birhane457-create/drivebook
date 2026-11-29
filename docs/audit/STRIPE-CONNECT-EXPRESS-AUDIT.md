# Stripe Connect Express Account Audit — Onboarding to Payout

**Date:** 2026-11-26  
**Scope:** Complete flow from instructor onboarding to receiving payment  
**Type:** Code audit + architectural review  

---

## Executive Summary

**Current State:** DriveBook uses Stripe Connect Express accounts for instructor payouts. The implementation covers:
- ✅ Express account creation
- ✅ Onboarding link generation
- ✅ Webhook handling for account status
- ✅ Payout eligibility gates
- ✅ Transfer execution with idempotency
- ✅ Recovery mechanisms

**Key Findings:**
- 🟢 Core flow is implemented and functional
- 🟡 Several security/operational gaps require attention
- 🔴 Missing: account verification requirements, capability checks, event-driven updates

---

## Flow Overview

### 1. Onboarding Flow

```
Instructor clicks "Connect Stripe" 
  ↓
POST /api/instructor/stripe-connect/onboard
  ↓
stripe.accounts.create({ type: 'express', country: 'AU' })
  ↓
Save stripeAccountId to Provider
  ↓
stripe.accountLinks.create({ type: 'account_onboarding' })
  ↓
Redirect instructor to Stripe-hosted onboarding
  ↓
Instructor enters bank details on Stripe
  ↓
Stripe redirects: ?stripe=success or ?stripe=refresh
  ↓
account.updated webhook fires
  ↓
Update chargesEnabled, payoutsEnabled, payoutMethod
```

### 2. Payout Flow

```
Admin triggers payout for instructor
  ↓
buildPayout() — Eligibility checks:
  - No dispute hold
  - stripeAccountId exists
  - chargesEnabled = true
  - payoutsEnabled = true
  ↓
Create Payout record (status: ELIGIBLE)
  ↓
executePayout() — Acquire lock (ELIGIBLE → PROCESSING)
  ↓
Reserve funds in PlatformLedger
  ↓
stripe.transfers.create({
    amount: netAmount * 100,
    destination: stripeAccountId,
    idempotency_key: SHA256(transactionIds)
  })
  ↓
Commit: status → PAID, write LedgerEntry, release reservation
```

---

## Code Audit — File by File

### File: `app/api/instructor/stripe-connect/onboard/route.ts`

**Purpose:** Create Express account and generate onboarding link

**Implementation:**
```typescript
stripe.accounts.create({
  type: 'express',
  country: 'AU',
  email: instructor.user?.email,
  capabilities: { transfers: { requested: true } },
  business_type: 'individual',
  metadata: { providerId, instructorName }
})
```

**Findings:**

#### ✅ SAFE-01: Account creation parameters are correct
- `type: 'express'` — correct for managed accounts
- `country: 'AU'` — matches business location
- `capabilities.transfers` — required for receiving payouts
- Metadata includes providerId for webhook correlation

#### 🔴 CONNECT-01: Missing onboarding requirements specification
**Risk:** HIGH  
**Issue:** Account created with minimal requirements. No explicit requirements_hash or requirements specified.

**Current:** Stripe uses default onboarding requirements for AU Express accounts.

**Gap:** No control over what information Stripe requires. If Stripe changes their defaults or if specific fields are needed for compliance, we have no enforcement.

**Recommendation:**
```typescript
stripe.accounts.create({
  type: 'express',
  country: 'AU',
  capabilities: {
    transfers: { requested: true },
    card_payments: { requested: false }, // We only do payouts
  },
  settings: {
    payouts: {
      schedule: { interval: 'manual' } // Prevents automatic Stripe payouts
    }
  },
  business_type: 'individual',
  // Explicitly require these fields
  tos_acceptance: {
    service_agreement: 'recipient' // Instructor accepts Stripe Connected Account Agreement
  }
})
```

#### 🟡 CONNECT-02: No account ID persistence race protection
**Risk:** MEDIUM  
**Issue:** If two concurrent onboard requests fire, both could create separate Stripe accounts.

**Current code:**
```typescript
let stripeAccountId = instructor.stripeAccountId;
if (!stripeAccountId) {
  const account = await stripe.accounts.create({...});
  stripeAccountId = account.id;
  await prisma.provider.update({
    where: { id: instructor.id },
    data: { stripeAccountId }
  });
}
```

**Problem:** TOCTOU race between `findUnique` and `update`. Two concurrent requests both see `stripeAccountId = null`, both create accounts.

**Fix:**
```typescript
// Use updateMany with WHERE stripeAccountId IS NULL to atomically claim
const updated = await prisma.provider.updateMany({
  where: { 
    id: instructor.id,
    stripeAccountId: null // Only update if still null
  },
  data: { stripeAccountId: account.id }
});

if (updated.count === 0) {
  // Another request won — fetch their account ID
  const refresh = await prisma.provider.findUnique({
    where: { id: instructor.id },
    select: { stripeAccountId: true }
  });
  stripeAccountId = refresh.stripeAccountId;
  
  // Delete the duplicate account we just created
  await stripe.accounts.del(account.id);
}
```

#### 🟢 SAFE-02: Onboarding link parameters are correct
- `refresh_url` — user can retry if they exit
- `return_url` — proper success redirect
- `type: 'account_onboarding'` — correct link type

#### 🟡 CONNECT-03: No validation of return parameters
**Risk:** LOW  
**Issue:** When Stripe redirects to `?stripe=success`, we show a success message but don't verify the account is actually complete.

**Current:** UI assumes success based on query parameter only.

**Gap:** Stripe could redirect to success even if onboarding is incomplete (e.g., pending verification).

**Fix:** Add server-side verification on the success page:
```typescript
// On /dashboard/settings/payout page load with ?stripe=success
const account = await stripe.accounts.retrieve(stripeAccountId);
if (!account.charges_enabled || !account.payouts_enabled) {
  // Show "pending verification" message, not "success"
}
```

---

### File: `app/api/stripe/webhook/route.ts`

**Purpose:** Handle `account.updated` events from Stripe

**Implementation:**
```typescript
case 'account.updated':
  const account = event.data.object;
  const providerId = account.metadata?.providerId;
  
  await prisma.provider.update({
    where: { id: providerId },
    data: {
      stripeAccountId: account.id,
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
      ...(account.charges_enabled && account.payouts_enabled 
        ? { payoutMethod: 'stripe_connect' } 
        : {}
      ),
    }
  });
```

**Findings:**

#### ✅ SAFE-03: Webhook signature verification
The webhook route verifies Stripe signatures before processing. ✅

#### ✅ SAFE-04: Idempotency key recorded
`recordWebhookEvent()` stores the idempotency key to prevent duplicate processing. ✅

#### 🔴 CONNECT-04: Missing capability verification
**Risk:** HIGH  
**Issue:** Only checks `charges_enabled` and `payouts_enabled` boolean flags. Does NOT check the actual `capabilities` object.

**Current:**
```typescript
chargesEnabled: account.charges_enabled,
payoutsEnabled: account.payouts_enabled,
```

**Gap:** These are legacy fields. The authoritative source is `account.capabilities.transfers.status`.

**Problem:** An account could have:
- `payouts_enabled = true` (legacy flag)
- `capabilities.transfers.status = 'inactive'` (actual capability)

We'd allow payouts when transfers are actually disabled.

**Fix:**
```typescript
const transferCapability = account.capabilities?.transfers;
const transferActive = transferCapability === 'active';
const transferPending = transferCapability === 'pending';

await prisma.provider.update({
  where: { id: providerId },
  data: {
    chargesEnabled: account.charges_enabled,
    payoutsEnabled: account.payouts_enabled && transferActive,
    // Add new field to track pending state
    payoutsPending: transferPending,
    // Only enable stripe_connect when transfers are ACTIVE
    ...(account.charges_enabled && transferActive
      ? { payoutMethod: 'stripe_connect' }
      : {}
    ),
  }
});
```

**Add to schema:**
```prisma
model Provider {
  payoutsPending Boolean @default(false)
}
```

#### 🔴 CONNECT-05: No handling of requirements_due
**Risk:** HIGH  
**Issue:** Stripe sends `account.updated` when verification requirements change. We don't track `requirements.currently_due` or `requirements.eventually_due`.

**Current:** No requirements tracking.

**Gap:** An account could be enabled but have pending requirements (e.g., ID verification expiring soon). If requirements become overdue, Stripe disables the account but we have no warning.

**Fix:** Track requirements in database:
```prisma
model Provider {
  stripeRequirementsDue Json?
  stripeDeadline       DateTime?
}
```

```typescript
await prisma.provider.update({
  data: {
    stripeRequirementsDue: account.requirements?.currently_due || null,
    stripeDeadline: account.requirements?.current_deadline 
      ? new Date(account.requirements.current_deadline * 1000)
      : null,
  }
});

// Alert admin if requirements are due soon
if (account.requirements?.current_deadline) {
  const daysUntil = Math.floor(
    (account.requirements.current_deadline * 1000 - Date.now()) / 86400000
  );
  if (daysUntil <= 7) {
    await sendAlert({
      type: 'STRIPE_REQUIREMENTS_DUE',
      providerId,
      message: `Instructor verification expires in ${daysUntil} days`,
      requirements: account.requirements.currently_due
    });
  }
}
```

#### 🟡 CONNECT-06: No account mismatch handling
**Risk:** MEDIUM  
**Issue:** Code logs a warning if `stripeAccountId` doesn't match but doesn't take action.

**Current:**
```typescript
if (provider.stripeAccountId && provider.stripeAccountId !== account.id) {
  // Just logs, doesn't update or alert
}
```

**Problem:** If metadata is corrupted or webhook is for wrong account, we silently ignore it.

**Fix:**
```typescript
if (provider.stripeAccountId && provider.stripeAccountId !== account.id) {
  await sendAlert({
    type: 'STRIPE_ACCOUNT_MISMATCH',
    providerId,
    existingAccountId: provider.stripeAccountId,
    receivedAccountId: account.id,
    severity: 'critical'
  });
  // Do NOT update the account ID — require manual admin resolution
  return NextResponse.json({ 
    error: 'Account ID mismatch',
    code: 'ACCOUNT_MISMATCH'
  }, { status: 409 });
}
```

---

### File: `lib/services/payout-service.ts`

**Purpose:** Build and execute payouts via Stripe transfers

**Implementation:** Two-phase payout process with reservation-based concurrency control

**Findings:**

#### ✅ SAFE-05: Eligibility gates are comprehensive
```typescript
// 1. Dispute freeze
if (instructor.payoutHold) throw new Error('blocked: dispute hold');

// 2. Stripe Connect account exists
if (payoutMethod === 'stripe_connect' && !stripeAccountId) 
  throw new Error('blocked: not onboarded');

// 3. Charges enabled
if (!chargesEnabled) throw new Error('blocked: not verified');

// 4. Payouts enabled
if (!payoutsEnabled) throw new Error('blocked: no bank account');
```

All four checks prevent payouts to incomplete/unverified accounts. ✅

#### ✅ SAFE-06: Idempotency key is deterministic and collision-free
```typescript
const idempotencyKey = crypto.createHash('sha256')
  .update(transactionIds.sort().join(','))
  .digest('hex');
```

SHA-256 of sorted transaction IDs ensures:
- Same transactions = same key
- Different transactions = different key
- No collisions (SHA-256 is cryptographically secure)

Both Prisma (`@unique` on `Payout.idempotencyKey`) and Stripe use this key. ✅

#### ✅ SAFE-07: Concurrency lock prevents double-transfer
```typescript
const acquired = await prisma.payout.updateMany({
  where: {
    id: payoutId,
    status: { in: ['ELIGIBLE', 'FAILED'] }
  },
  data: {
    status: 'PROCESSING',
    processedBy: adminUserId,
    processedAt: new Date(),
  }
});

if (acquired.count === 0) {
  // Another request is already processing this payout
  return { status: 'PROCESSING', ... };
}
```

Atomic CAS (compare-and-swap) prevents concurrent execution. ✅

#### ✅ SAFE-08: Reservation prevents over-payout
```typescript
await reservePayoutFunds(payoutId, netAmount, providerId);
```

Funds are reserved in `PlatformLedger.totalPayoutReserved` BEFORE Stripe transfer. Concurrent payouts see reduced available balance. ✅

#### ✅ SAFE-09: Stripe transfer parameters are idempotent-safe
```typescript
function buildStripeTransferParams(payout, txCount, adminUserId) {
  return {
    amount: Math.round(toNumber(payout.netAmount) * 100),
    currency: 'aud',
    destination: payout.stripeAccountId,
    description: `DriveBook ${payout.payoutRef} - ${txCount} lesson(s)`,
    metadata: { payoutRef, payoutId, providerId, adminUserId },
  };
}
```

Parameters are deterministic — same payout always produces same params. Required for Stripe idempotency to work correctly on retry. ✅

#### 🔴 CONNECT-07: No validation of destination account status before transfer
**Risk:** CRITICAL  
**Issue:** We check `chargesEnabled` and `payoutsEnabled` from our database, but don't verify with Stripe immediately before transfer.

**Current:**
```typescript
// Check flags in OUR database
if (!instructor.chargesEnabled || !instructor.payoutsEnabled) {
  throw new Error('blocked');
}
// Then transfer
await stripe.transfers.create({ destination: stripeAccountId });
```

**Problem:** Account status could have changed since last webhook:
- Stripe disabled the account due to fraud
- Requirements became overdue
- Bank account was removed

We'd attempt transfer to disabled account → Stripe error → payout fails → needs manual recovery.

**Fix:** Fetch fresh account status before transfer:
```typescript
// Fetch real-time status from Stripe
const account = await stripe.accounts.retrieve(stripeAccountId);

// Check actual capabilities
const transfersActive = account.capabilities?.transfers === 'active';
if (!transfersActive) {
  throw new Error(
    `Transfer capability inactive. Status: ${account.capabilities?.transfers}. ` +
    `Requirements: ${JSON.stringify(account.requirements?.currently_due)}`
  );
}

// Check account not restricted
if (account.charges_enabled === false) {
  throw new Error('Account disabled by Stripe');
}

// Now safe to transfer
await stripe.transfers.create({...});
```

**Cache:** Store account status check timestamp to avoid excessive API calls:
```prisma
model Provider {
  stripeAccountCheckedAt DateTime?
}
```

Only re-check if > 1 hour since last check.

#### 🟡 CONNECT-08: Transfer error handling doesn't distinguish account vs platform errors
**Risk:** MEDIUM  
**Issue:** All Stripe errors treated the same. No distinction between:
- Account-specific errors (disabled, restricted, closed)
- Platform errors (rate limit, network timeout, Stripe outage)

**Current:**
```typescript
catch (err: any) {
  await releasePayoutReservation(payoutId, err.message);
  return { status: 'FAILED', failureReason: err.message };
}
```

**Problem:** Admin sees "Transfer failed: account_inactive" but doesn't know if it's:
- Instructor's account issue → notify instructor
- Platform issue → retry automatically

**Fix:** Parse Stripe error codes:
```typescript
catch (err: any) {
  const isAccountError = [
    'account_inactive',
    'account_closed', 
    'transfers_not_allowed',
    'insufficient_funds_account'
  ].includes(err.code);
  
  const isRetryable = [
    'rate_limit',
    'api_connection_error',
    'api_error'
  ].includes(err.type);
  
  if (isAccountError) {
    // Mark account as requiring attention
    await prisma.provider.update({
      where: { id: providerId },
      data: { 
        payoutHold: true,
        payoutHoldReason: `Stripe error: ${err.code}`,
        payoutsEnabled: false // Disable until resolved
      }
    });
    
    await sendAlert({
      type: 'PAYOUT_ACCOUNT_ERROR',
      providerId,
      error: err.code,
      message: err.message
    });
  }
  
  if (isRetryable) {
    // Don't mark as FAILED — leave as PROCESSING for auto-retry
    return { 
      status: 'PROCESSING', 
      retryable: true,
      failureReason: err.message 
    };
  }
  
  // Non-retryable platform error
  await releasePayoutReservation(payoutId, err.message);
  return { status: 'FAILED', failureReason: err.message };
}
```

#### ✅ SAFE-10: Recovery mechanism handles DB commit failures
The `recoverProcessingPayout()` function handles both scenarios:
- **Scenario A:** Stripe responded but DB commit failed → retrieve transfer by ID
- **Scenario B:** Timeout before Stripe response → use idempotency key to replay

23-hour safety window prevents idempotency key expiry issues. ✅

---

## Summary of Findings

### Critical Issues (Must Fix Before Production Scale)

| ID | Issue | Risk | Impact |
|---|---|---|---|
| CONNECT-01 | No onboarding requirements specification | HIGH | Compliance gaps, unpredictable verification |
| CONNECT-04 | Missing capability verification | HIGH | Allow payouts when transfers disabled |
| CONNECT-05 | No requirements_due tracking | HIGH | Account disable with no warning |
| CONNECT-07 | No real-time account status check before transfer | CRITICAL | Transfer to disabled account fails |

### Medium Priority (Should Fix Soon)

| ID | Issue | Risk | Impact |
|---|---|---|---|
| CONNECT-02 | Account ID race condition | MEDIUM | Duplicate Stripe accounts created |
| CONNECT-06 | No account mismatch handling | MEDIUM | Silent webhook corruption |
| CONNECT-08 | No error code categorization | MEDIUM | Poor error handling UX |

### Low Priority (Nice to Have)

| ID | Issue | Risk | Impact |
|---|---|---|---|
| CONNECT-03 | No success redirect validation | LOW | UI shows success when pending |

---

## Recommended Implementation Priority

### Phase 1 (Immediate — Blocks Production)
1. **CONNECT-07** — Add real-time account status check before transfer
2. **CONNECT-04** — Verify capabilities not just legacy flags
3. **CONNECT-05** — Track and alert on requirements_due

### Phase 2 (Short-term — Within 2 Weeks)
4. **CONNECT-02** — Fix account ID race with atomic update
5. **CONNECT-08** — Categorize Stripe errors for better handling
6. **CONNECT-01** — Specify explicit onboarding requirements

### Phase 3 (Medium-term — Within 1 Month)
7. **CONNECT-06** — Add alerting for account mismatches
8. **CONNECT-03** — Validate account status on success redirect

---

## Test Coverage Recommendations

### Integration Tests Needed

1. **Onboarding race condition**
   - Two concurrent requests → verify only one account created
   
2. **Capability state transitions**
   - `pending` → `active` → `inactive` webhook sequence
   - Verify payout gates respond correctly

3. **Requirements due scenarios**
   - Account with expiring verification
   - Account past deadline
   - Verify alerts fire

4. **Transfer error handling**
   - Mock `account_inactive` error
   - Mock `rate_limit` error
   - Verify different handling

5. **Recovery scenarios**
   - Stripe succeeds, DB fails
   - Timeout during transfer
   - Verify idempotency

---

## Schema Changes Required

```prisma
model Provider {
  // Existing
  stripeAccountId   String?
  chargesEnabled    Boolean @default(false)
  payoutsEnabled    Boolean @default(false)
  
  // Add these
  payoutsPending         Boolean   @default(false)
  stripeRequirementsDue  Json?
  stripeDeadline         DateTime?
  stripeAccountCheckedAt DateTime?
  stripeCapabilityStatus String?   // 'active' | 'inactive' | 'pending'
}
```

---

## Next Steps

1. **Review this audit** with product/tech lead
2. **Prioritize fixes** based on production timeline
3. **Create tickets** for each CONNECT-XX finding
4. **Implement Phase 1** critical fixes
5. **Write integration tests** for new logic
6. **Re-audit** after implementation

