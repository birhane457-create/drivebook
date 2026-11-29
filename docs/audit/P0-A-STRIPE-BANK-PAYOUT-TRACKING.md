# P0-A: Stripe Bank Payout Tracking Implementation

**Date:** 2026-11-29  
**Priority:** P0-A (observability foundation for settlement tracking)  
**Status:** Schema deployed, webhooks implemented

---

## Purpose

Track when Stripe successfully deposits funds into instructors' bank accounts, separate from the platform transfer.

**Two-step settlement:**
1. **Platform transfer** (`tr_...`): DriveBook → Instructor's Stripe balance (immediate)
2. **Bank payout** (`po_...`): Instructor's Stripe balance → Bank account (1-3 business days)

This implementation tracks step 2.

---

## Schema Added

```prisma
model StripeBankPayout {
  id                  String    @id @default(cuid())
  stripePayoutId      String    @unique  // po_...
  stripeAccountId     String               // acct_... (connected account)
  status              String               // 'pending' | 'in_transit' | 'paid' | 'failed' | 'canceled'
  amount              Int                  // Amount in cents
  currency            String    @default("AUD")
  arrivalDate         DateTime?            // Expected arrival date
  automatic           Boolean   @default(true)
  method              String?              // 'standard' | 'instant'
  type                String?              // 'bank_account' | 'card'
  
  // Timestamps
  createdAt           DateTime  @default(now())
  paidAt              DateTime?
  failedAt            DateTime?
  canceledAt          DateTime?
  
  // Failure information
  failureCode         String?
  failureMessage      String?
  
  // Balance transaction metadata
  balanceTransactionId String?
  metadata            Json?
  
  @@index([stripeAccountId])
  @@index([stripePayoutId])
  @@index([status])
  @@index([createdAt])
}
```

---

## Webhook Handlers Added

**Location:** `lib/services/stripe-bank-payout-handlers.ts`

### handlePayoutPaid(event)
- Fires when bank successfully receives funds
- Upserts `StripeBankPayout` with `status: 'paid'` and `paidAt` timestamp
- **Security:** Requires `event.account` populated (connected account event)

### handlePayoutFailed(event)
- Fires when bank rejects payout
- Records `failureCode` and `failureMessage`
- Sends HIGH-severity alert to admin
- Funds remain in instructor's Stripe balance

### handlePayoutCanceled(event)
- Fires when Stripe cancels payout before sending (admin action or Stripe decision)
- Records cancellation timestamp

---

## Webhook Configuration Required

**Stripe Dashboard setup:**

1. Navigate to **Webhooks** section
2. Click on existing webhook endpoint OR create new endpoint
3. Enable **"Events on connected accounts"** checkbox
4. Add events:
   - `payout.paid`
   - `payout.failed`
   - `payout.canceled`
5. Verify endpoint receives events with `event.account` populated

**Testing webhook:**
```bash
# Trigger test event in Stripe Dashboard
stripe trigger payout.paid --account=acct_...
```

**Verification:**
```sql
-- Check if events are being recorded
SELECT * FROM "StripeBankPayout" ORDER BY "createdAt" DESC LIMIT 10;
```

---

## Integration with Payout Service (Future)

**Current:** No link between `Payout` and `StripeBankPayout`

**Future (P0-C):**
- Add `stripeBankPayoutId` FK to `Payout` model
- Link via `stripeTransferId` matching (requires fetching Stripe balance transactions)
- Update `Payout.status` when bank payout completes:
  - `TRANSFERRED` → `PAID` (when `payout.paid` received)
  - `TRANSFERRED` → `BANK_FAILED` (when `payout.failed` received)

**Why not implemented yet:**
- Stripe payouts can consolidate multiple transfers
- Need allocation logic to map `po_...` → multiple `tr_...` → multiple DriveBook `Payout` records
- Current implementation provides observability without changing existing payout logic

---

## Instructor Dashboard Display (Future)

**Current:** Shows `Payout.status` only (doesn't distinguish transfer vs bank settlement)

**Proposed (after P0-C):**
```typescript
function getPayoutDisplayStatus(payout: Payout): string {
  if (payout.status === 'TRANSFERRED') {
    // Check if bank payout exists and is paid
    const bankPayout = await getBankPayoutForTransfer(payout.stripeTransferId);
    
    if (bankPayout?.status === 'paid') {
      return `Paid to your bank on ${format(bankPayout.paidAt, 'MMM d, yyyy')}`;
    } else if (bankPayout?.status === 'failed') {
      return 'Bank payout failed — contact support';
    } else {
      return 'Transferred to Stripe — bank payout pending (1-3 business days)';
    }
  }
  
  // ... other statuses
}
```

---

## Status

- [x] Schema designed and deployed
- [x] Webhook handlers implemented
- [x] Event security validation (requires event.account)
- [x] Admin alerts for failures
- [ ] Webhook endpoint configured in Stripe Dashboard (manual step)
- [ ] Tested with real connected account
- [ ] Linked to DriveBook Payout records (P0-C)
- [ ] Instructor dashboard updated to show bank settlement status

---

## Testing Checklist

**Manual tests required:**

1. **Happy path:**
   - Execute real payout to test connected account
   - Wait for `payout.paid` webhook (1-3 days)
   - Verify `StripeBankPayout` record created with `status: 'paid'`

2. **Failure path:**
   - Trigger `payout.failed` in Stripe test mode
   - Verify alert sent to admin
   - Verify `failureCode` and `failureMessage` recorded

3. **Security:**
   - Confirm webhook events have `event.account` populated
   - Verify events without `event.account` are rejected with error

4. **Idempotency:**
   - Re-send same webhook event (Stripe Dashboard → "Resend")
   - Verify no duplicate `StripeBankPayout` records (upsert works)

---

## Next Steps

After webhook configuration verified:
1. **P0-C:** Link `StripeBankPayout` to `Payout` via balance transactions
2. **P0-D:** Add `transfer.reversed` handler
3. Update instructor dashboard to show bank settlement status
4. Add reconciliation cron to flag payouts where transfer succeeded but bank payout failed
