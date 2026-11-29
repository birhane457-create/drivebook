# Stripe Connect Audit Reconciliation — Kimi vs Internal Analysis

**Date:** 2026-11-26  
**Purpose:** Reconcile findings between internal audit and Kimi independent review  
**Status:** Critical gaps identified requiring immediate attention

---

## Executive Summary

**Kimi's Verdict:** "Substantially implemented but not production-closed"

**Key Agreement:** Both audits identified the Connect implementation has strong foundations but critical lifecycle gaps.

**Critical Divergence:** Kimi identified **P0 financial settlement issues** that the internal audit missed:
1. ⚠️ **PAYOUT-002** — Payout marked PAID immediately after `transfers.create()`
2. ⚠️ **PAYOUT-003** — No `transfer.paid` webhook handler
3. ⚠️ **PAYOUT-004/005** — No `transfer.reversed` or `transfer.canceled` handlers
4. ⚠️ **PAYOUT-001** — CONFIRMED bookings paid before completion

---

## Finding Comparison Matrix

| Finding | Internal Audit | Kimi Audit | Severity Match | Status |
|---------|---------------|-----------|----------------|---------|
| Premature PAID status | ❌ **MISSED** | ✅ **PAYOUT-002** | N/A — Critical miss | **CRITICAL** |
| Missing transfer.paid handler | ❌ **MISSED** | ✅ **PAYOUT-003** | N/A — Critical miss | **CRITICAL** |
| Missing reversal handlers | ❌ **MISSED** | ✅ **PAYOUT-004/005** | N/A — Critical miss | **CRITICAL** |
| CONFIRMED bookings paid early | ❌ **MISSED** | ✅ **PAYOUT-001** | N/A — Policy miss | **P0** |
| Account creation race | ✅ **CONNECT-02** | ✅ **CON-003** | MEDIUM/MEDIUM | Match |
| Missing requirements tracking | ✅ **CONNECT-05** | ✅ **CON-004** | HIGH/MEDIUM | Match |
| No capability verification | ✅ **CONNECT-04** | (Implicit in CON-004) | HIGH | Match |
| No real-time status check | ✅ **CONNECT-07** | (Implicit in reconciliation) | CRITICAL | Match |
| Business account support | ❌ **MISSED** | ✅ **CON-001** | HIGH | Product gap |
| No update link flow | ❌ **MISSED** | ✅ **CON-002** | MEDIUM | UX gap |
| ABN verification persistence | ❌ **MISSED** | ✅ **ABN-001** | HIGH | Financial gap |
| Decimal coercion risk | ❌ **MISSED** | ✅ **HIST-001** | MEDIUM | Technical gap |
| No Stripe reconciliation | ❌ **MISSED** | ✅ **HIST-002** | HIGH | Ops gap |
| Bank details exposure | ❌ **MISSED** | ✅ **BANK-001** | HIGH | Security gap |

**Internal Audit Score:** 4/14 findings identified (29%)  
**Critical Gaps Missed:** 4 P0/Critical financial settlement issues

---

## Critical Issue Deep-Dive

### 🔴 PAYOUT-002: Premature PAID Status (P0)

**What Kimi Found:**
```typescript
// In executePayout() after stripe.transfers.create():
await commitPayoutCompletion(tx, payoutId, 'PAID', stripeTransfer.id);
```

**The Problem:**
- `stripe.transfers.create()` returns immediately with `status: 'in_transit'`
- Transfer takes hours/days to actually settle
- We mark payout PAID before money reaches instructor

**Why Internal Audit Missed This:**
- Focused on idempotency and concurrency safety
- Assumed Stripe's response meant completion
- Did not trace the full Stripe settlement lifecycle

**Impact:**
- Payout history shows "paid" when money is still in transit
- Instructor believes they have funds they don't yet have
- Reversals/failures after PAID status aren't handled
- Financial reporting is incorrect

**Fix Required:**
```typescript
// After transfers.create():
await prisma.payout.update({
  where: { id: payoutId },
  data: {
    status: 'PENDING_TRANSFER', // Not PAID
    stripeTransferId: stripeTransfer.id,
    transferInitiatedAt: new Date(),
  }
});

// Mark PAID only in transfer.paid webhook:
case 'transfer.paid':
  await prisma.payout.updateMany({
    where: { 
      stripeTransferId: transfer.id,
      status: 'PENDING_TRANSFER'
    },
    data: {
      status: 'PAID',
      paidAt: new Date(transfer.created * 1000),
    }
  });
```

---

### 🔴 PAYOUT-003: Missing transfer.paid Handler (P0)

**What Kimi Found:**
Webhook has `transfer.failed` but no `transfer.paid` handler.

**Code Evidence:**
```typescript
// In webhook route.ts:
case 'transfer.failed':
  // Handler exists ✅
  
case 'transfer.paid':
  // Handler MISSING ❌
```

**Why This Matters:**
- Without `transfer.paid`, we never know when money actually arrived
- Payout remains PENDING_TRANSFER forever if we fix PAYOUT-002
- No authoritative confirmation of settlement

**Fix Required:**
```typescript
case 'transfer.paid': {
  const transfer = event.data.object as Stripe.Transfer;
  const payoutId = transfer.metadata?.payoutId;
  
  if (!payoutId) {
    logger.warn('transfer.paid: no payoutId in metadata');
    return NextResponse.json({ received: true });
  }
  
  // Atomic transition PENDING_TRANSFER → PAID
  const updated = await prisma.payout.updateMany({
    where: {
      id: payoutId,
      stripeTransferId: transfer.id,
      status: 'PENDING_TRANSFER',
    },
    data: {
      status: 'PAID',
      paidAt: new Date(transfer.created * 1000),
    }
  });
  
  if (updated.count > 0) {
    await logTransition(payoutId, 'system', 'TRANSFER_CONFIRMED', {
      stripeTransferId: transfer.id,
      amount: transfer.amount / 100,
    });
    
    // Notify instructor
    await sendPayoutConfirmation(payoutId);
  }
  
  break;
}
```

---

### 🔴 PAYOUT-004/005: Missing Reversal Handlers (P0/High)

**What Kimi Found:**
No handlers for:
- `transfer.reversed` — Stripe reverses a completed transfer
- `transfer.canceled` — Transfer canceled before completion

**Why This Matters:**
- If Stripe reverses a transfer (fraud, error, bank rejection), we still show PAID
- Instructor thinks they have money they don't
- Platform ledger is out of sync with reality

**Fix Required:**
```typescript
case 'transfer.reversed': {
  const transfer = event.data.object as Stripe.Transfer;
  const reversal = transfer.reversals?.data[0];
  
  const payout = await prisma.payout.findFirst({
    where: { stripeTransferId: transfer.id }
  });
  
  if (!payout) {
    logger.error('transfer.reversed: payout not found');
    return NextResponse.json({ error: 'payout not found' }, { status: 404 });
  }
  
  // Revert to FAILED
  await prisma.$transaction(async (tx) => {
    await tx.payout.update({
      where: { id: payout.id },
      data: {
        status: 'FAILED',
        failureReason: `Transfer reversed: ${reversal?.failure_reason || 'unknown'}`,
        reversedAt: new Date(),
      }
    });
    
    // Re-credit platform balance
    await releasePayoutReservation(payout.id, 'Transfer reversed by Stripe');
    
    // Alert
    await sendAlert({
      type: 'PAYOUT_REVERSED',
      payoutId: payout.id,
      providerId: payout.providerId,
      amount: payout.netAmount,
      reason: reversal?.failure_reason,
    });
  });
  
  break;
}

case 'transfer.canceled': {
  const transfer = event.data.object as Stripe.Transfer;
  
  // Similar logic but different failure reason
  await handleTransferCancellation(transfer);
  break;
}
```

---

### 🔴 PAYOUT-001: CONFIRMED Bookings Paid Early (P0)

**What Kimi Found:**
```typescript
const ELIGIBLE_BOOKING_STATUSES = ['CONFIRMED', 'COMPLETED'];
```

**The Problem:**
- Instructor gets paid when booking is CONFIRMED
- Booking hasn't occurred yet
- If customer cancels/refunds after payout, we must claw back from future payouts

**Current Policy:**
No explicit business decision documented for this.

**Risk:**
- Instructor could cash out and disappear before lesson
- Refunds create negative balances
- Financial exposure scales with booking volume

**Fix Required (Immediate):**
```typescript
// Until policy is decided:
const ELIGIBLE_BOOKING_STATUSES = ['COMPLETED'];

// After policy decision:
// If paying on CONFIRMED is intentional:
// 1. Document the policy in writing
// 2. Increase platform reserves
// 3. Add instructor balance tracking
// 4. Implement clawback on future payouts
// 5. Hold first payout for 7 days (fraud buffer)
```

---

### 🟡 ABN-001: ABN Verification Persistence (High)

**What Kimi Found:**
UI validates ABN checksum → tries to save → API strips `abnVerified` → instructor stays at 47% withholding.

**Code Evidence:**
```typescript
// In payout-settings API:
const { abnVerified, abnStatus, withholdingTaxRate, ...safeData } = body;
// These fields are stripped — cannot be persisted from client
```

**The Problem:**
- Instructor enters valid ABN
- Checksum passes
- But verification state isn't saved
- Remains at 47% withholding indefinitely

**Why This Matters:**
- 47% withholding on a valid ABN is incorrect
- Instructor loses ~40% of earnings unnecessarily
- Creates support burden and distrust

**Fix Required:**
```typescript
// Add separate admin verification flow:
POST /api/admin/providers/[id]/verify-abn
{
  "abnChecksumValid": true,
  "abrLookupResult": { entity, status },
  "adminVerified": true,
  "withholdingTaxRate": 0
}

// Instructor can submit ABN but not verify:
POST /api/instructor/payout-settings
{
  "abn": "12345678901",
  "abnEntityName": "John Doe"
}
// Sets abn + abnEntityName only
// Admin must verify separately
```

---

## Findings Internal Audit Got Right

### ✅ CONNECT-07: No Real-Time Status Check
Both audits agree this is critical. Must verify account status immediately before transfer.

### ✅ CONNECT-04: Missing Capability Verification  
Both agree webhook should check `capabilities.transfers.status` not just legacy flags.

### ✅ CONNECT-05: No Requirements Tracking
Both agree requirements_due must be stored and monitored.

---

## Findings Internal Audit Missed Entirely

### 1. **Business Account Support (CON-001)**
**Why Missed:** Assumed all providers are individuals  
**Reality:** Product discusses ABNs, company structures  
**Impact:** Cannot onboard business entities to Stripe

### 2. **No Update Link Flow (CON-002)**
**Why Missed:** Focused on initial onboarding only  
**Reality:** Providers need to update bank details, change business structure  
**Impact:** Support must manually intervene for updates

### 3. **Decimal Coercion Risk (HIST-001)**
**Why Missed:** Didn't audit payout history API  
**Reality:** `reduce((s, p) => s + p.netAmount, 0)` with Decimal objects  
**Impact:** Incorrect totals in dashboard

### 4. **No Reconciliation Job (HIST-002)**
**Why Missed:** Assumed internal state = Stripe truth  
**Reality:** Payouts can diverge from Stripe transfer state  
**Impact:** Drift detection requires manual investigation

### 5. **Bank Details Exposure (BANK-001)**
**Why Missed:** Focused on Connect flow only  
**Reality:** Manual bank transfer mode stores raw account numbers  
**Impact:** PCI-adjacent risk, privacy exposure

---

## Revised Priority Matrix

### P0 — Block Production Deploy

| ID | Finding | Action | Owner | ETA |
|---|---|---|---|---|
| PAYOUT-002 | Premature PAID status | Use PENDING_TRANSFER | Backend | Immediate |
| PAYOUT-003 | No transfer.paid handler | Add webhook case | Backend | Immediate |
| PAYOUT-004 | No transfer.reversed handler | Add webhook case | Backend | Immediate |
| PAYOUT-001 | CONFIRMED bookings paid early | Change to COMPLETED only | Product+Backend | Immediate |

**Deployment Blocker:** These 4 must be fixed before any production payouts.

### P1 — Fix Within 1 Week

| ID | Finding | Action |
|---|---|---|
| ABN-001 | ABN verification broken | Add admin verification flow |
| PAYOUT-005 | No transfer.canceled handler | Add webhook case |
| CONNECT-07 | No real-time status check | Fetch account before transfer |
| CON-001 | No business account support | Add business onboarding or block |

### P2 — Fix Within 2 Weeks

| ID | Finding | Action |
|---|---|---|
| CONNECT-04 | Missing capability check | Verify capabilities not flags |
| CONNECT-05 | No requirements tracking | Store requirements_due |
| HIST-002 | No reconciliation | Add daily reconciliation job |
| BANK-001 | Bank details exposed | Deprecate or encrypt |

### P3 — Fix Within 1 Month

| ID | Finding | Action |
|---|---|---|
| CON-002 | No update link | Add account update endpoint |
| CONNECT-02 | Onboarding race | Add atomic lock |
| HIST-001 | Decimal coercion | Use Decimal helpers |
| CON-005 | Mismatch retry loop | Record reconciliation status |

---

## Test Coverage Required

### Integration Tests (P0)

1. **Payout lifecycle end-to-end**
   ```
   buildPayout → executePayout → PENDING_TRANSFER
   Mock transfer.paid webhook → PAID
   Verify paidAt timestamp
   ```

2. **Transfer reversal**
   ```
   Payout PAID → Mock transfer.reversed
   Verify status → FAILED
   Verify balance re-credited
   ```

3. **Transfer cancellation**
   ```
   Payout PENDING_TRANSFER → Mock transfer.canceled
   Verify status → FAILED
   ```

4. **COMPLETED-only eligibility**
   ```
   Create CONFIRMED booking → buildPayout
   Verify: rejected
   Mark COMPLETED → buildPayout
   Verify: accepted
   ```

### Unit Tests (P1)

5. **ABN verification flow**
6. **Real-time account status check**
7. **Capability verification**
8. **Decimal summation**

---

## Schema Changes Required

```prisma
model Payout {
  // Add these fields:
  transferInitiatedAt DateTime?
  transferPaidAt      DateTime?  // Rename from paidAt for clarity
  reversedAt          DateTime?
  
  // Status values must include:
  // ELIGIBLE, PROCESSING, PENDING_TRANSFER, SENT, PAID, FAILED, ON_HOLD
}

model Provider {
  // For CON-004:
  stripeRequirementsDue  Json?
  stripeDeadline         DateTime?
  
  // For ABN-001:
  abnChecksumValid Boolean @default(false)
  abnAdminVerified Boolean @default(false)
  
  // For CONNECT-04:
  transferCapabilityStatus String? // 'active' | 'inactive' | 'pending'
}
```

---

## Immediate Action Plan

### Today (2026-11-26)

1. ✅ Create this reconciliation document
2. ⏳ Share with product/tech lead for P0 decision
3. ⏳ Create tickets for all P0 findings
4. ⏳ Estimate implementation time

### This Week

5. ✅ **P0-A** — StripeBankPayout observability model (deployed: 54fd93c5)
6. ✅ **P0-B** — PAY-QUERY-02 duplicate transaction protection (deployed: 278e3a6a, 3c2ff785)
7. ✅ **P0-D** — StripeTransferReversal handler with immutable accounting (code complete, pending migration)
8. ⏳ **P0-C** — Policy decision on PAYOUT-001 (CONFIRMED vs COMPLETED eligibility)
9. ⏳ Write integration tests for new webhook handlers
10. ⏳ Deploy to staging

### Next Week

11. Fix ABN-001 (verification persistence)
12. Add real-time status check (CONNECT-07)
13. Add business onboarding or block (CON-001)
14. Deploy to production with monitoring

---

## Lessons Learned — Why Internal Audit Missed P0 Issues

1. **Assumed Stripe success = money delivered**
   - Focused on request/response cycle
   - Didn't trace full asynchronous settlement

2. **Didn't audit webhook completeness**
   - Found `transfer.failed` ✅
   - Didn't check for `transfer.paid`, `.reversed`, `.canceled`

3. **Didn't question business logic**
   - Saw `ELIGIBLE_BOOKING_STATUSES` included CONFIRMED
   - Assumed this was intentional policy

4. **Focused on happy path**
   - Strong analysis of creation, locking, idempotency
   - Weak analysis of failure, reversal, edge cases

5. **Didn't cross-check with Stripe docs**
   - Transfer lifecycle: `in_transit` → `paid` → potentially `reversed`
   - Internal audit assumed linear create → done

---

## Revised Audit Verdict

**Internal Audit (Original):**
> "Clean merge approved. Strong foundations with 8 medium/high findings."

**Kimi Audit (Independent):**
> "Not production-closed. P0 settlement gaps block deployment."

**Reconciled Verdict:**
> **NOT PRODUCTION-READY.**  
> 4 P0 financial settlement issues must be fixed before ANY production payouts.  
> Strong foundations exist but lifecycle is incomplete.  
> Internal audit quality: Good for concurrency/security, weak for financial state machines.

---

## Sign-Off

**Internal Auditor:** Acknowledged critical gaps in settlement lifecycle analysis.  
**Independent Auditor (Kimi):** Findings validated and severity confirmed.  
**Recommendation:** Implement P0 fixes before next deployment. Re-audit after fixes.

**Next Review:** After P0 implementation, conduct joint review of test coverage and production readiness.

