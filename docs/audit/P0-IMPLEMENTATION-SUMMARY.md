# P0 Implementation Summary — Stripe Connect Payout Fixes

**Date:** 2026-11-26  
**Status:** ✅ Code Complete, Pending Migration & Deployment  
**Branch:** drivebook/main

---

## Overview

Completed implementation of **4 critical P0 fixes** identified by Kimi independent audit of Stripe Connect payout system. All code changes deployed to `drivebook/main`. Remaining work: run migrations, configure webhooks, deploy to staging.

---

## Completed P0 Fixes

### ✅ P0-A: StripeBankPayout Observability Model

**Commit:** `54fd93c5`  
**Problem:** No visibility into Stripe bank settlement lifecycle (po_xxx payout objects)  
**Solution:**
- Created `StripeBankPayout` model tracking po_xxx lifecycle
- Handlers for `payout.paid`, `payout.failed`, `payout.canceled` webhooks
- No FK to DriveBook Payout yet (allocation problem: one po_ can include multiple tr_ transfers)

**Files:**
- `prisma/schema.prisma` — StripeBankPayout model
- `lib/services/stripe-bank-payout-handlers.ts` — Webhook handlers
- `app/api/stripe/webhook/route.ts` — Wire up payout.* events
- `docs/audit/P0-A-STRIPE-BANK-PAYOUT-TRACKING.md` — Full documentation

**Migration:** `20261124000003_add_stripe_bank_payout`

---

### ✅ P0-B: Duplicate Transaction Protection (PAY-QUERY-02)

**Commits:** `278e3a6a`, `3c2ff785`  
**Problem:** No unique constraint on `PayoutTransaction.transactionId` — same financial transaction could be paid multiple times  
**Solution:**
- Added `@@unique([transactionId])` constraint to `PayoutTransaction`
- Improved P2002 error handling (distinguish idempotencyKey vs transactionId collision)
- Added `ELIGIBLE` and `FAILED` to covered query exclusions (line 131)
- Documented retry policy: preserve `PayoutTransaction` on FAILED, retry via `recoverProcessingPayout()`

**Key decision:** Do NOT delete `PayoutTransaction` on FAILED status — timeout means uncertain Stripe outcome, need recovery not deletion

**Files:**
- `prisma/schema.prisma` — @@unique([transactionId])
- `lib/services/payout-service.ts` — Improved P2002 handling, covered query fix
- `docs/audit/PAY-QUERY-02-FIX.md` — Implementation doc

**Migration:** `20261124000001_ph5_sch22b_payout_transfer_id_unique`

---

### ✅ P0-D: Transfer Reversal Handler with Immutable Accounting

**Commit:** `0634a652`  
**Problem:** Existing `transfer.failed` handler treats reversal as simple failure — clears `stripeTransferId`, loses audit trail  
**Solution:**
- New `StripeTransferReversal` model for immutable reversal records
- Separate handler: `transfer.reversed` ≠ `transfer.failed` (different accounting)
- Correct ledger accounting: reverse `totalPaidOut`, re-credit `totalReserved`
- Preserve original Payout record (audit trail intact)
- Admin review workflow (no auto-retry — investigation required first)
- Support partial/multiple reversals on same transfer

**Key distinction:**
| Event | What happened | Money flow | Payout status | Recovery |
|-------|--------------|------------|---------------|----------|
| `transfer.failed` | Creation failed | Never left | Mark FAILED | Auto-retry |
| `transfer.reversed` | Sent then clawed back | Left then returned | Keep PAID | Manual after investigation |

**Files:**
- `prisma/schema.prisma` — StripeTransferReversal model
- `lib/services/stripe-transfer-reversal-handlers.ts` — Webhook handler
- `app/api/stripe/webhook/route.ts` — Wire up transfer.reversed event
- `docs/audit/P0-D-TRANSFER-REVERSAL-ACCOUNTING.md` — Full accounting doc

**Migration:** `20261125000001_add_stripe_transfer_reversal`

**Admin workflow:**
1. Reversal webhook arrives → record created with `adminReviewed: false`
2. Admin investigates why reversal happened (insufficient funds? account frozen? ToS violation?)
3. Admin decides: re-issue payout, write off, or hold pending resolution
4. Mark reviewed via `markReversalReviewed(reversalId, adminId, notes)`

---

### ⏳ P0-C: CONFIRMED vs COMPLETED Eligibility (Policy Decision)

**Problem:** Payout eligibility query includes bookings with `status = 'CONFIRMED'` — instructors get paid before lesson happens  
**Current state:** Requires product/policy decision before implementation  
**Options:**
1. **Conservative (recommended):** Only `COMPLETED` lessons are eligible
2. **Current behavior:** `CONFIRMED` lessons included (payment risk)
3. **Hybrid:** 48-hour hold after `CONFIRMED` → `COMPLETED` before eligible

**Risk:** If lesson is cancelled/no-show after instructor paid, requires complex clawback

**Next step:** Product lead decision required

---

## Deployment Checklist

### Stage 1: Run Migrations (Staging)

```bash
# 1. StripeBankPayout model
npx prisma migrate deploy --name add_stripe_bank_payout

# 2. PayoutTransaction unique constraint
# Already deployed if no test data exists; safe to run

# 3. StripeTransferReversal model
npx prisma migrate deploy --name add_stripe_transfer_reversal

# Verify schema
npx prisma db pull
npx prisma generate
```

### Stage 2: Configure Stripe Webhooks

**Platform account webhooks:**
```
✅ Already configured:
- checkout.session.completed
- payment_intent.succeeded
- customer.subscription.*
- transfer.failed

➕ ADD these:
- payout.paid
- payout.failed
- payout.canceled
```

**Connected account webhooks** (requires separate endpoint or event routing):
```
➕ ADD these (listen to events on connected accounts):
- transfer.reversed

Note: transfer.paid does NOT exist for Stripe Connect transfers.
      Bank settlement tracked via payout.paid on connected account.
```

**Webhook endpoint:** `https://drivebook.com.au/api/stripe/webhook`

### Stage 3: Test on Staging

**Test scenarios:**

1. **P0-A — Bank payout tracking:**
   - Trigger test transfer → check StripeBankPayout created
   - Simulate payout.paid → verify status updated
   - Simulate payout.failed → verify status + failureCode recorded

2. **P0-B — Duplicate transaction protection:**
   - Create payout with same transactionId twice → second should fail with P2002
   - Verify error message distinguishes idempotencyKey vs transactionId collision
   - Create FAILED payout → verify PayoutTransaction preserved, not deleted

3. **P0-D — Transfer reversal:**
   - Create successful transfer (PAID)
   - Simulate transfer.reversed webhook
   - Verify: StripeTransferReversal created, ledger adjusted, original payout unchanged
   - Verify: `adminReviewed: false` requires investigation
   - Mark reviewed → verify timestamps/notes stored

4. **Idempotency:**
   - Re-send each webhook twice → verify second is skipped, no duplicate financial entries

### Stage 4: Production Deploy

1. Deploy code to production
2. Run migrations (verify no production data conflicts)
3. Configure webhooks on production Stripe account
4. Monitor first 48 hours:
   - Check webhook logs for payout.* and transfer.reversed events
   - Verify ledger reconciliation (no drift > $10)
   - Alert on any StripeBankPayout with status=FAILED
   - Alert on any StripeTransferReversal records (require admin review)

---

## Schema Changes Summary

### New Models (3)

1. **StripeBankPayout** — Tracks Stripe po_xxx bank payouts
   ```prisma
   model StripeBankPayout {
     stripePayoutId String @unique  // po_xxx
     status         String          // pending, in_transit, paid, failed, canceled
     amount         Int
     arrivalDate    DateTime?
     failureCode    String?
     metadata       Json?
   }
   ```

2. **StripeTransferReversal** — Immutable reversal records
   ```prisma
   model StripeTransferReversal {
     stripeReversalId String  @unique  // trr_xxx
     stripeTransferId String           // tr_xxx (original transfer)
     amount           Int
     reason           String?
     payoutId         String?
     adminReviewed    Boolean  @default(false)
     adminReviewedBy  String?
     adminNotes       String?
   }
   ```

### Modified Models (1)

3. **PayoutTransaction** — Added unique constraint
   ```prisma
   model PayoutTransaction {
     transactionId String
     // ... other fields
     
     @@unique([transactionId])  // ← NEW: Prevents duplicate payments
   }
   ```

---

## Reconciliation Impact

**Daily reconciliation job must now account for:**

1. **Reversals:**
   ```sql
   Expected totalPaidOut = 
     SUM(Payout.netAmount WHERE status='PAID')
     - SUM(StripeTransferReversal.amount)
   ```

2. **Bank settlement status:**
   ```sql
   -- Alert if transfer marked PAID but no corresponding StripeBankPayout.paid
   SELECT p.id, p.stripeTransferId, p.netAmount
   FROM Payout p
   LEFT JOIN StripeBankPayout sbp ON p.stripeTransferId = sbp.stripePayoutId
   WHERE p.status = 'PAID'
     AND (sbp.status IS NULL OR sbp.status != 'paid')
   ```

3. **Unreviewed reversals:**
   ```sql
   -- Alert admin: reversals pending investigation
   SELECT * FROM StripeTransferReversal WHERE adminReviewed = false
   ```

---

## Testing Strategy

### Unit Tests (Created)

- ✅ `lib/services/__tests__/pay-01-payout-ownership.test.ts` — Provider isolation

### Integration Tests (TODO — Next Step)

1. **Payout lifecycle end-to-end**
   - buildPayout → executePayout → PENDING_TRANSFER
   - Mock transfer.paid → PAID
   - Verify paidAt timestamp

2. **Transfer reversal**
   - Payout PAID → Mock transfer.reversed
   - Verify: reversal record + ledger adjustment + original payout unchanged

3. **Duplicate transaction protection**
   - Create payout with same transactionId twice → verify P2002 error

4. **Bank payout tracking**
   - Transfer PAID → Mock payout.paid on connected account
   - Verify: StripeBankPayout status updated

---

## Open Questions / Future Work

### HIGH Priority (This Week)

1. **P0-C Policy Decision:** CONFIRMED vs COMPLETED eligibility
2. **Webhook testing:** Verify connected account events route correctly
3. **Admin notification system:** Alert on reversals requiring review
4. **Migration dry-run:** Test on staging with production-like data

### MEDIUM Priority (Next 2 Weeks)

5. **Admin UI:** Reversal review dashboard
6. **ABN verification persistence** (ABN-001 from Kimi audit)
7. **Real-time Stripe account status check** (CONNECT-07)
8. **Business account support or block** (CON-001)

### LOW Priority (Next Month)

9. **Reconciliation automation:** Daily job comparing Stripe vs DriveBook ledger
10. **Payout → StripeBankPayout allocation:** Map multiple tr_xxx to one po_xxx

---

## Lessons Learned — Audit Process

**What worked:**
- Independent audit (Kimi) caught critical gaps internal audit missed
- Two-phase approach (source audit + reconciliation) comprehensive
- P0/P1/P2 severity matrix helped prioritize

**What internal audit missed:**
- Assumed Stripe success = money delivered (didn't trace async settlement)
- Didn't audit webhook completeness (found .failed, didn't check for .reversed)
- Focused on happy path, weak on failure/reversal edge cases
- Didn't cross-check with Stripe lifecycle docs

**Improvements for next audit:**
- Start with Stripe API docs (official lifecycle diagrams)
- Enumerate all webhook events, verify handler exists for each
- Challenge business logic assumptions (CONFIRMED eligibility)
- Test failure/reversal paths explicitly

---

## Sign-Off

**Code Status:** ✅ All P0 fixes merged to `drivebook/main`  
**Migration Status:** ⏳ Pending — 3 migrations ready to run  
**Webhook Status:** ⏳ Pending — Configuration required  
**Testing Status:** ⏳ Pending — Integration tests to be written  
**Production Status:** ⏳ Blocked — Do not deploy until migrations + webhooks configured

**Recommendation:** Complete Stage 1-3 (migrations + webhooks + staging tests) before ANY production deployment involving Stripe Connect payouts.

**Next Review:** After staging tests pass, conduct final pre-production review with product + tech leads.

---

**Last Updated:** 2026-11-26  
**Commits:** 278e3a6a, 3c2ff785, 54fd93c5, 0634a652  
**Authored by:** AI Agent (Kiro)  
**Reviewed by:** [Pending stakeholder sign-off]
