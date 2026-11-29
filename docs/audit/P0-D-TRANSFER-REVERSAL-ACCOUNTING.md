# P0-D: Stripe Transfer Reversal Handler — Immutable Accounting

**Priority:** P0 (Production blocker — financial integrity)  
**Status:** ✅ IMPLEMENTED  
**Commit:** [pending]

---

## The Problem

The existing `transfer.failed` handler (lines 3191-3270 in `webhook/route.ts`) treats transfer failure as:
- Clear `stripeTransferId` from Payout (line 3231) ← loses audit trail
- Mark payout `FAILED`
- Re-credit `totalReserved` (money still owed)

**This is correct for transfer.failed** (transfer CREATION failed — money never left platform).

**This is WRONG for transfer.reversed** (transfer WAS successful, then CLAWED BACK by Stripe).

---

## Reversal vs Failure — Critical Distinction

| Event | What happened | Money flow | Ledger accounting | Payout status | Recovery |
|-------|--------------|------------|-------------------|---------------|----------|
| `transfer.failed` | Transfer creation failed | Never left platform | Re-credit `totalReserved` | Mark `FAILED` | Auto-retry via `recoverProcessingPayout()` |
| `transfer.reversed` | Transfer succeeded, then reversed | Left platform, then returned | Reverse `totalPaidOut`, re-credit `totalReserved` | Keep `PAID` with original `stripeTransferId` | Manual — admin investigates root cause first |

**Key insight:** A reversed transfer means money DID leave the platform ledger (`totalPaidOut` was debited), then came back. The original Payout record was correct at the time — it must remain intact for audit trail.

---

## Why Reversals Happen

Stripe issues `transfer.reversed` events when:

1. **Insufficient funds in recipient account** (reverse debit attempt failed)
2. **Connected account closed/frozen** (ToS violation, compliance hold)
3. **Dispute/chargeback reversal** (balance correction after dispute)
4. **Stripe-initiated correction** (erroneous transfer, platform ToS breach)

**Common cause:** Instructor's Stripe Express account has negative balance, can't receive transfer.

**Recovery decision requires investigation:** Why did reversal happen? Is instructor account still valid? Should we retry, write off, or hold pending resolution?

---

## Solution Architecture

### 1. Immutable Reversal Record

```prisma
model StripeTransferReversal {
  id                      String    @id @default(cuid())
  stripeReversalId        String    @unique  // trr_... (Stripe reversal ID)
  stripeTransferId        String               // tr_... (original transfer)
  
  amount                  Int                  // Cents (can be partial)
  currency                String    @default("AUD")
  
  reversalType            String?              // 'refund' | 'dispute' | 'reversal'
  reason                  String?
  
  payoutId                String?              // Affected DriveBook Payout
  ledgerAdjustmentApplied Boolean   @default(false)
  
  // Admin review workflow
  adminReviewed           Boolean   @default(false)
  adminReviewedBy         String?
  adminReviewedAt         DateTime?
  adminNotes              String?
  
  reversedAt              DateTime
  createdAt               DateTime  @default(now())
  
  @@index([stripeTransferId])
  @@index([adminReviewed])
}
```

**Design principles:**
- One record per Stripe reversal ID (`trr_...`) — idempotent
- Never deleted — permanent audit trail
- Linked to original `stripeTransferId` — not to Payout directly (one transfer can affect multiple payouts in future allocation model)
- `adminReviewed` flag gates recovery workflow

---

### 2. Ledger Accounting

**When transfer.paid event was processed (original success):**
```
totalPaidOut += $1000      // Money left platform
totalReserved -= $1000     // No longer owed (sent to instructor)
```

**When transfer.reversed event arrives (clawback):**
```
totalPaidOut -= $1000      // Reverse the original debit
totalReserved += $1000     // Money returned, still owed to instructor
```

**Ledger entry type:** `ADJUSTMENT` (not `PAYOUT_PAID` or `PAYOUT_FAILED`)

**Result:** Platform balance is correct. Money is back in `totalReserved` pool. Original Payout record is unchanged.

---

### 3. Original Payout Record — Unchanged

The original `Payout` record keeps:
- `status: 'PAID'` ← was correct at the time
- `stripeTransferId: 'tr_123'` ← preserves audit trail
- `netAmount`, `commissionAmount`, `taxWithheld` ← original amounts

**Why not mark FAILED?** Because the payout succeeded initially. The reversal is a separate financial event.

**Why not clear stripeTransferId?** Because we need to link reversal records to the original transfer for reconciliation.

**How to know reversal occurred?** Query `StripeTransferReversal` by `stripeTransferId`.

---

### 4. Admin Review Workflow

1. **Webhook arrives** → `StripeTransferReversal` created, `adminReviewed: false`
2. **Admin panel alert** → "Transfer reversal requires review: $1000 to Instructor X"
3. **Admin investigates:**
   - Check instructor's Stripe account status
   - Review reversal reason from Stripe
   - Contact instructor if needed
4. **Admin decides:**
   - **Re-issue payout:** Create new payout (deliberate action, not automatic)
   - **Write off:** Mark reviewed, add notes explaining why
   - **Hold pending:** Keep unreviewed until dispute resolves
5. **Mark reviewed** → `markReversalReviewed(reversalId, adminId, notes)`

**Key rule:** No automatic retry. Reversal means something went wrong with the recipient account — blindly retrying wastes time and may hit the same issue.

---

## Implementation

### Handler: `handleTransferReversed()`

**Location:** `lib/services/stripe-transfer-reversal-handlers.ts`

**Flow:**
1. Extract reversal details from webhook (`trr_...`, `tr_...`, amount)
2. Record webhook event idempotently (via `recordWebhookEvent`)
3. Check if reversal already recorded (by `stripeReversalId`) — skip if duplicate
4. Create `StripeTransferReversal` record with `ledgerAdjustmentApplied: true`
5. Append ledger entry: `ADJUSTMENT` type, positive amount (re-crediting platform)
6. Increment ledger counters: `totalPaidOut -= amount`, `totalReserved += amount`
7. Alert admin for review (TODO: notification system)
8. Audit log (best-effort, outside transaction)

**Transaction:** SERIALIZABLE isolation, retries on P2034 conflict.

**Idempotency:** Two levels:
- Webhook event ID (via `recordWebhookEvent`)
- Reversal ID (`stripeReversalId` unique constraint)

---

### Edge Case: Multiple Partial Reversals

Stripe can issue multiple reversals for the same transfer:

**Example:**
```
Transfer tr_123: $1000 sent to instructor

Event 1: transfer.reversed (trr_A, $300) — partial dispute
Event 2: transfer.reversed (trr_B, $700) — account closure
```

**Handling:**
- Two separate `StripeTransferReversal` records (trr_A, trr_B)
- Two ledger adjustments (+$300, +$700)
- Final result: `totalPaidOut -= $1000`, `totalReserved += $1000`
- Both reversals require admin review

**Helper functions:**
- `getReversalsForTransfer(stripeTransferId)` → all reversals for a transfer
- `getTotalReversedAmount(stripeTransferId)` → sum of all reversal amounts

---

## Testing Strategy

### Unit Tests

1. **Single full reversal** (100% of transfer amount)
2. **Partial reversal** (30% reversed, 70% still successful)
3. **Multiple partial reversals** (two reversals totaling 100%)
4. **Duplicate webhook** (same `stripeReversalId` twice — should skip)
5. **Reversal with no payoutId metadata** (orphaned transfer — should still record)

### Integration Tests

1. **End-to-end flow:**
   - Create payout → transfer.paid → ledger debited
   - Simulate transfer.reversed → ledger re-credited
   - Verify original payout unchanged
   - Verify reversal record created with `adminReviewed: false`

2. **Admin review flow:**
   - Mark reversal reviewed
   - Verify `adminReviewedBy`, `adminReviewedAt`, `adminNotes` stored
   - Create new payout (deliberate recovery)
   - Verify new payout has different `stripeTransferId`

3. **Reconciliation:**
   - Sum all reversals for a provider
   - Compare against Stripe Connect balance transactions
   - Verify ledger matches Stripe state

---

## Comparison: transfer.failed vs transfer.reversed

### transfer.failed Handler (Existing)

```typescript
// Lines 3191-3270 in webhook/route.ts
await tx.payout.updateMany({
  where: { id: payoutId, status: 'PAID', stripeTransferId: transferId },
  data: {
    status: 'FAILED',
    failureReason: `Transfer ${transferId} failed`,
    stripeTransferId: null, // ← Clears audit trail
  },
});

await appendLedgerEntry({
  type: 'ADJUSTMENT',
  amount: amount, // Re-credit platform
  description: 'Transfer FAILED — reversing PAYOUT_PAID',
});

await incrementLedger({
  totalPaidOut: -amount,  // Money never left
  totalReserved: amount,  // Still owed
});
```

**Why this is wrong for reversals:** Clears `stripeTransferId`, marks payout `FAILED` (implies it never succeeded).

---

### transfer.reversed Handler (New — P0-D)

```typescript
// lib/services/stripe-transfer-reversal-handlers.ts
await tx.stripeTransferReversal.create({
  data: {
    stripeReversalId: reversalId,
    stripeTransferId: transferId,
    amount: reversal.amount,
    payoutId,
    ledgerAdjustmentApplied: true,
    adminReviewed: false, // ← Requires investigation
  },
});

await appendLedgerEntry({
  type: 'ADJUSTMENT',
  amount: amount, // Re-credit platform
  referenceId: reversalId,
  referenceType: 'TRANSFER_REVERSAL',
  description: `Transfer reversal ${reversalId} — money returned`,
});

await incrementLedger({
  totalPaidOut: -amount,  // Money left, then came back
  totalReserved: amount,  // Still owed — back in pool
});

// Original Payout record: UNCHANGED
// - status: 'PAID' (was correct)
// - stripeTransferId: 'tr_123' (preserved for audit)
```

**Why this is correct:** Preserves audit trail, records reversal immutably, requires admin review before recovery.

---

## Admin Panel UI (Future Work)

**Reversal Review Dashboard:**

```
⚠️ Transfer Reversals Pending Review (3)

─────────────────────────────────────────────────────────────────
Reversal ID: trr_1AbC...
Transfer ID: tr_xyz123
Amount: $1,000.00 AUD
Instructor: John Doe (PRO-45)
Payout ID: pay_abc123
Reason: insufficient_funds
Reversed At: 2026-08-20 14:35:22 AWST

[View Instructor Account] [View Original Payout] [Mark Reviewed]

Admin Notes: ___________________________________________
            [Instructor account was frozen due to ToS
             violation. Will not re-issue payout. 
             Funds returned to platform.]

[Save & Mark Reviewed]
─────────────────────────────────────────────────────────────────
```

**Actions:**
- Mark reviewed (with notes)
- Create new payout (deliberate re-issue)
- Link to instructor dashboard
- Link to Stripe Express dashboard
- Link to original payout details

---

## Webhook Configuration

**Required Stripe webhook events:**

```
transfer.reversed
```

**Setup:**
1. Stripe Dashboard → Developers → Webhooks
2. Add endpoint: `https://drivebook.com.au/api/stripe/webhook`
3. Select event: `transfer.reversed`
4. Enable "Listen to events on connected accounts" (required for Express accounts)

**Verification:**
```bash
stripe listen --forward-to localhost:3000/api/stripe/webhook \
  --events transfer.reversed
```

---

## Reconciliation Impact

**Daily reconciliation job must account for reversals:**

```sql
-- Expected totalPaidOut
SELECT 
  SUM(netAmount) 
FROM Payout 
WHERE status = 'PAID'
  AND stripeTransferId IS NOT NULL
MINUS
  (SELECT COALESCE(SUM(amount), 0) FROM StripeTransferReversal)
```

**Alert threshold:** Drift > $10 triggers admin review.

---

## Security Considerations

1. **Idempotency:** Two-level protection (webhook event + reversal ID)
2. **Transaction isolation:** SERIALIZABLE prevents race conditions
3. **Audit trail:** Never delete reversal records or clear `stripeTransferId`
4. **Admin review:** Prevents automatic re-payout to problematic accounts
5. **Rate limiting:** Webhook endpoint already has rate limits

---

## Deployment Checklist

- [x] Add `StripeTransferReversal` model to schema.prisma
- [x] Create `stripe-transfer-reversal-handlers.ts`
- [x] Update webhook route with `transfer.reversed` case
- [x] Add handler import
- [ ] Run migration: `npx prisma migrate dev --name add-stripe-transfer-reversal`
- [ ] Deploy to staging
- [ ] Test with Stripe CLI: `stripe trigger transfer.reversed`
- [ ] Verify ledger adjustment applied
- [ ] Verify original payout unchanged
- [ ] Configure webhook in Stripe Dashboard (connected account events)
- [ ] Deploy to production
- [ ] Monitor first 48 hours for reversal events
- [ ] (Future) Implement admin notification system
- [ ] (Future) Build admin reversal review UI

---

## Related Documents

- `docs/audit/STRIPE-CONNECT-EXPRESS-AUDIT.md` — Original P0 findings
- `docs/audit/STRIPE-CONNECT-RECONCILIATION.md` — Kimi reconciliation
- `docs/audit/PAY-QUERY-02-FIX.md` — Duplicate transaction protection
- `docs/audit/P0-A-STRIPE-BANK-PAYOUT-TRACKING.md` — Bank payout observability
- `.kiro/steering/booking-engine-architecture.md` — Three-layer separation

---

## Summary

**Problem:** Existing `transfer.failed` handler clears audit trail and treats reversal as failure.

**Solution:** New `transfer.reversed` handler with:
- Immutable `StripeTransferReversal` records
- Correct ledger accounting (money left, then returned)
- Preserved original Payout record (audit trail intact)
- Admin review workflow (no auto-retry)
- Support for partial/multiple reversals

**Result:** Financial integrity preserved, audit trail complete, deliberate recovery process.

---

**Status:** ✅ Code complete, pending migration and deployment.
