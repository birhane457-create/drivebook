# PAY-QUERY-02 Fix: Prevent Duplicate Payment via Unique Constraint

**Date:** 2026-11-29  
**Priority:** P0.1 (blocks all other payout changes)  
**Status:** Implementation ready

---

## Problem Statement

**Risk:** A transaction can appear in multiple `PayoutTransaction` records, allowing the same booking to be paid twice.

**Root cause:**
1. `PayoutTransaction` has NO unique constraint on `transactionId`
2. Covered-transaction query excludes: `['PROCESSING', 'PAID', 'ON_HOLD', 'PENDING_TRANSFER', 'SENT']`
3. Does NOT exclude: `'ELIGIBLE'` or `'FAILED'`

**Exploitation scenario:**
```
Payout A: txns [1, 2, 3] → status ELIGIBLE
Payout B: txns [2, 3, 4] → status ELIGIBLE (overlaps!)
Admin executes A → transfers $300
Admin executes B → transfers $250 (txns 2 & 3 paid TWICE)
```

---

## Solution: Database-Level Protection + Graceful P2002 Handling

### Schema Change

```prisma
model PayoutTransaction {
  id            String      @id @default(cuid())
  payoutId      String  
  transactionId String  
  
  payout        Payout      @relation(fields: [payoutId], references: [id], onDelete: Cascade)
  transaction   Transaction @relation(fields: [transactionId], references: [id], onDelete: Cascade)
  
  @@unique([transactionId])  // ← DEPLOYED at 278e3a6a
  @@index([payoutId])
}
```

**Effect:** PostgreSQL enforces that each transaction can appear in at most ONE `PayoutTransaction` record.

**Audit trail preserved:** `PayoutTransaction` records are NEVER deleted, even when payout becomes FAILED. This:
- Preserves record of which transactions were attempted
- Allows recovery via `recoverProcessingPayout()` on the same payout
- Prevents creating second payout for uncertain Stripe outcomes (timeouts)

---

## Implementation Steps

### 1. Create Migration

```bash
npx prisma migrate dev --name add-payout-transaction-unique-constraint
```

**Expected SQL:**
```sql
-- CreateIndex
CREATE UNIQUE INDEX "PayoutTransaction_transactionId_key" ON "PayoutTransaction"("transactionId");
```

### 2. Update `buildPayout()` to Handle P2002 + Exclude FAILED

**File:** `lib/services/payout-service.ts`

**Change 1: Add ELIGIBLE and FAILED to covered-status exclusions (line ~131)**
```typescript
const coveredIds = await prisma.payoutTransaction.findMany({
  where: { 
    payout: { 
      status: { 
        in: ['ELIGIBLE', 'PROCESSING', 'PAID', 'ON_HOLD', 'PENDING_TRANSFER', 'SENT', 'FAILED'] 
      } 
    } 
  },
```

**Rationale:** With unique constraint in place, this is a performance optimization (reduces P2002 conflicts). The database prevents double-claiming even if this query misses something.

**Change 2: Distinguish idempotencyKey P2002 from transactionId P2002 (line ~313)**
```typescript
} catch (err: unknown) {
  if ((err as { code?: string }).code === 'P2002') {
    const race = await prisma.payout.findUnique({ where: { idempotencyKey } });
    if (race) return { payoutId: race.id, idempotencyKey, alreadyPaid: race.status === 'PAID' };
    
    // P2002 on transactionId - transactions already claimed by another payout
    throw new Error(
      'PAY-QUERY-02: One or more transactions are already in another payout. ' +
      'Check for ELIGIBLE or FAILED payouts for this provider and retry/recover those instead.'
    );
  }
  throw err;
}
```

**Admin response to this error:**
1. Check if provider has ELIGIBLE payout → execute that one
2. Check if provider has FAILED payout with uncertain outcome → use `recoverProcessingPayout()`
3. Check if provider has FAILED payout with confirmed failure → manually investigate before releasing

**DO NOT delete PayoutTransaction records.** Ownership is released only when the payout is definitively completed or admin manually resolves the conflict.

---

## Testing Requirements

### Test Suite: `lib/services/__tests__/payout-duplicate-protection.test.ts`

```typescript
describe('PAY-QUERY-02: Duplicate payment protection', () => {
  
  test('T1: Cannot create two payouts with same transaction', async () => {
    const booking = await createCompletedBooking()
    const txn = await createTransaction(booking)
    
    // Payout A claims the transaction
    const payoutA = await buildPayout(provider.id, adminId)
    expect(payoutA.transactionIds).toContain(txn.id)
    
    // Payout B tries to claim same transaction
    await expect(
      buildPayout(provider.id, adminId, [txn.id])
    ).rejects.toThrow(/already in another payout/)
  })
  
  test('T2: FAILED payout releases transaction ownership', async () => {
    const booking = await createCompletedBooking()
    const txn = await createTransaction(booking)
    
    const payoutA = await buildPayout(provider.id, adminId, [txn.id])
    
    // Mark FAILED
    await markPayoutFailed(payoutA.payoutId)
    
    // Should allow retry with new payout
    const payoutB = await buildPayout(provider.id, adminId, [txn.id])
    expect(payoutB.transactionIds).toContain(txn.id)
  })
  
  test('T3: Concurrent payout creation for same transactions', async () => {
    // Test race condition between two admin users
    // One should succeed, other should get P2002 or empty payout
  })
  
  test('T4: Covered-status query excludes active payouts', async () => {
    const bookings = await createCompletedBookings(3)
    const txnIds = bookings.map(b => b.transactionId)
    
    // Payout A: txns [1, 2, 3] → PROCESSING
    const payoutA = await buildPayout(provider.id, adminId, txnIds)
    await executePayoutWithoutTransfer(payoutA.payoutId) // Sets PROCESSING
    
    // Payout B should not see these transactions
    const payoutB = await buildPayout(provider.id, adminId)
    expect(payoutB.transactionIds).not.toContainAny(txnIds)
  })
  
  test('T5: PAID payout permanently claims transactions', async () => {
    // Similar to T4, but with PAID status
  })
  
})
```

---

## Deployment Steps

1. **Verify no production data** (you confirmed this ✅)
2. **Apply migration:** `npx prisma migrate deploy`
3. **Update `releasePayoutReservation()`** to delete `PayoutTransaction` records when marking FAILED
4. **Run test suite**
5. **Deploy to production**

---

## Verification After Deployment

```sql
-- Verify unique constraint exists
SELECT indexname, indexdef 
FROM pg_indexes 
WHERE tablename = 'PayoutTransaction' 
AND indexdef LIKE '%UNIQUE%';

-- Should return:
-- payouttransaction_transactionid_key | CREATE UNIQUE INDEX ...

-- Verify no duplicate transactionIds (should return 0 rows)
SELECT "transactionId", COUNT(*) 
FROM "PayoutTransaction" 
GROUP BY "transactionId" 
HAVING COUNT(*) > 1;
```

---

## Status

- [x] Design corrected after source review
- [x] Schema change deployed (278e3a6a)
- [x] P2002 handling improved (transactionId vs idempotencyKey)
- [x] Covered-status query includes ELIGIBLE and FAILED
- [ ] Migration verified in production database
- [ ] Test suite written
- [ ] Tests passing against PostgreSQL
- [ ] Verified FAILED payout retry workflow

---

## Production Verification Required

**Before marking FIX-VERIFIED:**

1. Confirm migration ran: `\d "PayoutTransaction"` shows unique index
2. Test concurrent payout creation (two admins, same transactions)
3. Test FAILED payout → recovery attempt
4. Test ELIGIBLE payout → cannot create overlapping payout
5. Verify no existing production payouts have overlapping transactions

**Current status:** Schema deployed, code updated, tests pending.
