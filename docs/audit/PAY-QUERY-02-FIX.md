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

## Solution: Database-Level Protection

### Schema Change

```prisma
model PayoutTransaction {
  id            String      @id @default(cuid())
  payoutId      String  
  transactionId String  
  
  payout        Payout      @relation(fields: [payoutId], references: [id], onDelete: Cascade)
  transaction   Transaction @relation(fields: [transactionId], references: [id], onDelete: Cascade)
  
  @@unique([transactionId])  // ← ADD THIS
  @@index([payoutId])
}
```

**Effect:** PostgreSQL enforces that each transaction can appear in at most ONE `PayoutTransaction` record.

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

### 2. Update `buildPayout()` to Handle P2002

**File:** `lib/services/payout-service.ts`

**Current behavior:** If a transaction is already in a `PayoutTransaction` record, Prisma throws P2002 error when trying to insert.

**Required change:** Catch P2002 and exclude the conflicting transactions from the payout.

```typescript
// Around line 290 in buildPayout()
try {
  const payout = await prisma.payout.create({
    data: {
      // ... existing fields
      transactions: {
        create: transactions.map(t => ({
          transactionId: t.id
        }))
      }
    },
    include: { transactions: { include: { transaction: true } } }
  });
  
  return { payoutId: payout.id, idempotencyKey, alreadyPaid: false };
  
} catch (err) {
  // Handle race condition where another payout was created with same idempotency key
  if ((err as { code?: string }).code === 'P2002') {
    const race = await prisma.payout.findUnique({ where: { idempotencyKey } });
    if (race) return { payoutId: race.id, idempotencyKey, alreadyPaid: race.status === 'PAID' };
    
    // NEW: If P2002 is on transactionId (not idempotencyKey), some transactions are already claimed
    // This should not happen if covered-transaction query is correct, but catch it safely
    throw new Error(
      'PAY-QUERY-02: One or more transactions are already in another payout. ' +
      'This indicates a covered-transaction query bug. Contact engineering.'
    );
  }
  throw err;
}
```

**Note:** The unique constraint makes the existing covered-transaction exclusion query (`status IN [...]`) a redundancy layer, not the primary protection.

### 3. Retry Policy for FAILED Payouts

**Decision made:** FAILED payouts release their transaction ownership.

**Rationale:**
- If a payout definitively fails (Stripe rejects, insufficient balance, provider blocked), transactions should return to ELIGIBLE pool
- Admin can build a new payout containing those transactions
- Preserves existing retry behavior without code changes

**Implementation:** No change needed — when payout status becomes FAILED, its `PayoutTransaction` records remain in DB but are excluded by covered-status query.

**Wait — this is wrong.** If `PayoutTransaction` records remain, the unique constraint prevents the transactions from entering a new payout!

**Correct retry policy:**

**Option A: Delete PayoutTransaction on FAILED**
```typescript
// In releasePayoutReservation() when marking FAILED
await prisma.payoutTransaction.deleteMany({
  where: { payoutId }
});
```

**Option B: Keep PayoutTransaction, add FAILED to covered exclusions**
```typescript
// In buildPayout() covered query — REMOVE FAILED from exclusions
where: { 
  payout: { 
    status: { 
      in: ['PROCESSING', 'PAID', 'ON_HOLD', 'PENDING_TRANSFER', 'SENT']
      // ELIGIBLE and FAILED intentionally excluded — allow retry
    } 
  } 
}
```

**Recommendation:** Option A (delete on FAILED). Cleaner semantics — FAILED payout releases ownership completely.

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

- [x] Design approved
- [ ] Migration created
- [ ] `releasePayoutReservation()` updated
- [ ] Test suite written
- [ ] Tests passing
- [ ] Deployed to staging
- [ ] Deployed to production
