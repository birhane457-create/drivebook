# BV-10 / BV-11 Runtime Test Evidence
HEAD under test: `ec976c144`  
Status: PENDING — fill in results, then return for final verification.

---

## Setup

Seed the following test accounts in a staging environment with isolated data:

| Account | Role | State |
|---|---|---|
| `instructor-approved` | APPROVED, ACTIVE, subscription ACTIVE, documents valid | Accepts bookings |
| `instructor-paused` | APPROVED, ACTIVE, subscription ACTIVE, documents valid | `acceptingBookings: false` |
| `instructor-suspended` | `approvalStatus: SUSPENDED` | — |
| `instructor-docs-expired` | APPROVED, ACTIVE, subscription ACTIVE | At least one document past expiry |
| `instructor-inactive` | APPROVED, `isActive: false` | — |
| `client-funded` | Has wallet balance ≥ $400 | — |
| `client-low` | Has wallet balance = $10 | — |
| `config-300-10pct` | PDATestConfig: price=$300, discountPercent=10, durationMinutes=90, linked to `centre-active` | Owned by `instructor-approved` |
| `config-600` | PDATestConfig: price=$600, discountPercent=null | Owned by `instructor-approved` |
| `config-other` | PDATestConfig | Owned by a **different** instructor |
| `centre-active` | TestCentre: isActive=true, linked to `config-300-10pct` | — |
| `centre-inactive` | TestCentre: isActive=false, linked to `config-300-10pct` | — |
| `centre-unlinked` | TestCentre: isActive=true | NOT linked to `config-300-10pct` |

---

## BV-10 Tests — POST /api/pda-tests (instructor-authenticated)

### A1 — Config from another instructor → 403
```
Auth: instructor-approved session
Body: { customerId, configId: config-other.id, testCentreId: centre-active.id,
        testDate: <future>, testTime: "09:00" }
```
Expected: HTTP 403, `code: 'PDA test configuration does not belong to you'`  
Actual HTTP: ___  Actual body: ___  Pass/Fail: ___

### A2 — Inactive config → 400
Deactivate `config-300-10pct` (set `isActive: false`) before this test.
```
Body: { customerId, configId: config-300-10pct.id, testCentreId: centre-active.id,
        testDate: <future>, testTime: "09:00" }
```
Expected: HTTP 400, `'This PDA test configuration is no longer active'`  
Actual: ___  Pass/Fail: ___  
Reactivate `config-300-10pct` after test.

### A3 — Config but no testCentreId → 400
```
Body: { customerId, configId: config-300-10pct.id, testDate: <future>, testTime: "09:00" }
```
Expected: HTTP 400, `'A test centre must be selected when using a configured PDA package'`  
Actual: ___  Pass/Fail: ___

### A4 — Centre not linked to config → 400
```
Body: { customerId, configId: config-300-10pct.id, testCentreId: centre-unlinked.id,
        testDate: <future>, testTime: "09:00" }
```
Expected: HTTP 400, `'The selected test centre is not linked to this PDA configuration'`  
Actual: ___  Pass/Fail: ___

### A5 — Inactive centre (config path) → 400
```
Body: { customerId, configId: config-300-10pct.id, testCentreId: centre-inactive.id,
        testDate: <future>, testTime: "09:00" }
```
Expected: HTTP 400, `'The selected test centre is no longer active'`  
Actual: ___  Pass/Fail: ___

### A6 — Config $300 / 10% discount, no price override → stored $270
```
Body: { customerId, configId: config-300-10pct.id, testCentreId: centre-active.id,
        testDate: <future>, testTime: "09:00" }
```
Expected: HTTP 201, `booking.price === 270`  
DB check: `SELECT price, provider_payout FROM "Booking" WHERE id = <booking_id>`  
Expected DB: `price = 270.00, provider_payout = 270.00`  
Audit check: `SELECT metadata FROM "AuditLog" WHERE target_id = <booking_id>`  
Expected: `metadata.configBasePrice = 270, metadata.instructorAdjustedPrice = null, metadata.finalPrice = 270`  
Actual HTTP: ___  Actual price: ___  Audit OK: ___  Pass/Fail: ___

### A7 — Price override changes price, reason supplied → stored $250
```
Body: { customerId, configId: config-300-10pct.id, testCentreId: centre-active.id,
        testDate: <future, different from A6>, testTime: "11:00",
        price: 250, priceAdjustmentReason: "Concession rate" }
```
Expected: HTTP 201, `booking.price === 250`  
Audit check: `metadata.instructorAdjustedPrice = 250, metadata.priceAdjustmentReason = "Concession rate"`  
Actual: ___  Pass/Fail: ___

### A8 — Price override without reason → 400
```
Body: { ..., price: 250 }   (no priceAdjustmentReason)
```
Expected: HTTP 400, `'Please provide a reason when adjusting the price'`  
Actual: ___  Pass/Fail: ___

### A9 — Config base price exceeds platform cap ($600 config) → 400
```
Body: { customerId, configId: config-600.id, testCentreId: <linked centre>,
        testDate: <future>, testTime: "10:00" }
```
Expected: HTTP 400, `derivedPrice: 600, maxAllowed: 500`  
Actual: ___  Pass/Fail: ___

### C1 — Free booking (price: 0) → CONFIRMED + isPaid: true
```
Body: { customerId, configId: config-300-10pct.id, testCentreId: centre-active.id,
        testDate: <future>, testTime: "14:00",
        price: 0, priceAdjustmentReason: "Complimentary — returning student" }
```
Expected: HTTP 201, `isFree: true`, `booking.status = 'CONFIRMED'`, `booking.isPaid = true`  
DB check: `SELECT status, is_paid FROM "Booking" WHERE id = <id>`  
Actual: ___  Pass/Fail: ___

### C2 — Free booking: payment page redirects to confirmation
Navigate to `/booking/<C1_booking_id>/payment` in a browser.  
Expected: Immediate redirect to `/booking/<id>/confirmation` (isPaid short-circuit).  
Actual: ___  Pass/Fail: ___

### C3 — Free booking: create-intent rejects it as already-paid
```
POST /api/payments/create-intent  { bookingId: <C1_booking_id> }
```
Expected: HTTP 400, `'Booking already paid'`  
Actual: ___  Pass/Fail: ___

### D1 — Atomic audit: audit failure rolls back booking
Temporarily inject a fault that causes `auditLog.create` to fail inside the transaction.  
Approach: insert a row in AuditLog with the same `targetId` before the POST, so the unique constraint fires.  
Or: temporarily rename the `AuditLog` table to `AuditLog_broken` (staging DB only).  
Expected: booking.create rolled back — no Booking row in DB, HTTP 500.  
DB check: `SELECT COUNT(*) FROM "Booking" WHERE customer_id = <customerId> AND created_at > <test_start>`  
Expected count: 0  
Actual: ___  Pass/Fail: ___

### B1 — Standalone path: inactive testCentreId → 400
```
Body: { customerId, testCentreId: centre-inactive.id, testDate: <future>, testTime: "09:00",
        testCenterName: "x", testCenterAddress: "y" }
```
Expected: HTTP 400, `'The selected test centre is no longer active'`  
Actual: ___  Pass/Fail: ___

---

## BV-11 Tests — POST /api/admin/bookings (admin-authenticated)

Prerequisite: seed a `booking-slot-taken` booking for `instructor-approved` at `<future_date> 10:00–11:00` in CONFIRMED status.

### E1 — Paused instructor → 201 (admin bypasses pause)
```
Auth: admin session
Body: { customerId: client-funded.customerId, providerId: instructor-paused.id,
        startTime: "<future>T08:00:00Z", endTime: "<future>T09:00:00Z" }
```
Expected: HTTP 201, booking created  
Actual: ___  Pass/Fail: ___

### E2 — Suspended instructor → 403
```
Body: { ..., providerId: instructor-suspended.id }
```
Expected: HTTP 403, `code` matching eligibility failure (not `INSTRUCTOR_PAUSED`)  
Actual: ___  Pass/Fail: ___

### E3 — Document-expired instructor → 403
```
Body: { ..., providerId: instructor-docs-expired.id }
```
Expected: HTTP 403, `code: 'INSTRUCTOR_DOCUMENT_EXPIRED'`  
Actual: ___  Pass/Fail: ___

### E4 — Slot already CONFIRMED → 409 SLOT_CONFLICT
```
Body: { ..., providerId: instructor-approved.id,
        startTime: <booking-slot-taken start>, endTime: <booking-slot-taken end> }
```
Expected: HTTP 409, `code: 'SLOT_CONFLICT'`, `conflictingBookingId` present  
Actual: ___  Pass/Fail: ___

### E5 — Insufficient ledger balance → 422 INSUFFICIENT_BALANCE
```
Body: { customerId: client-low.customerId, providerId: instructor-approved.id,
        startTime: "<future>T10:00:00Z", endTime: "<future>T11:00:00Z" }
```
(client-low has $10 wallet, 1-hour lesson will cost more)  
Expected: HTTP 422, `insufficientBalance: true`, `balance` and `required` present  
Actual: ___  Pass/Fail: ___

### E6 — Successful booking: AuditLog + WalletTransaction + FinancialLedger
Run a successful admin booking for `client-funded` + `instructor-approved`.  
DB checks (replace `<booking_id>` with returned id):

```sql
-- AuditLog
SELECT action, actor_role, target_id, metadata
FROM "AuditLog"
WHERE target_id = '<booking_id>' AND action = 'BOOKING_CREATED';
-- Expected: 1 row, actor_role = 'ADMIN', metadata.createdBy = 'admin'

-- WalletTransaction idempotency key
SELECT idempotency_key FROM "WalletTransaction"
WHERE description LIKE '%admin%' AND type = 'DEBIT'
  AND created_at > NOW() - INTERVAL '5 minutes';
-- Expected: idempotency_key = 'admin-booking-debit-<booking_id>'

-- FinancialLedger record
SELECT * FROM "FinancialLedger" WHERE booking_id = '<booking_id>';
-- Expected: 1 row present
```

Actual AuditLog: ___  WalletTransaction key: ___  FinancialLedger: ___  Pass/Fail: ___

### E7 — Concurrency: two simultaneous requests for the same slot
Send two POST requests at the same time (e.g. two curl commands in parallel) for the same slot.  
Expected: one HTTP 201, one HTTP 409 `SLOT_CONFLICT`  
Actual: ___  Pass/Fail: ___

### E8 — FinancialLedger failure after commit (reconciliation test)
This test verifies the system can detect and reconcile a missing FinancialLedger record.  
The booking transaction commits; `recordBookingPayment()` can fail silently.

**Step 1**: Temporarily disable the FinancialLedger write by patching `recordBookingPayment` to throw.  
**Step 2**: Create a booking via admin route — it should return HTTP 201 (transaction committed).  
**Step 3**: Check DB — booking exists and is CONFIRMED, but no FinancialLedger row.  
**Step 4**: Check server logs — the `[CRITICAL] Admin booking: FinancialLedger write failed after commit` error must appear.  
**Step 5**: Run the reconciliation cron or the daily-summary endpoint — verify it flags the gap.  

Expected: booking exists, FinancialLedger absent, error logged, reconciliation alerts.  
Actual: ___  Pass/Fail: ___  

Note: This confirms the booking is durable but the financial gap is detected. Manual remediation: insert the FinancialLedger record using the booking's stored `price`, `providerPayout`, and `commissionRate`.

---

## Sign-off

| Finding | Tests passed | Status |
|---|---|---|
| BV-10 | A1–A9, B1, C1–C3, D1 | FIX-PENDING-RUNTIME-VERIFICATION → FIX-VERIFIED |
| BV-11 | E1–E8 | FIX-PENDING-RUNTIME-VERIFICATION → FIX-VERIFIED |

Both findings move to FIX-VERIFIED only when all tests in that group pass.  
Any failure returns to implementation with the failing test case as the defect report.
