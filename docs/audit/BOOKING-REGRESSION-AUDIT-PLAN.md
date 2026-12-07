# Booking Release Regression Audit Plan
HEAD: `ec976c144`  
Objective: catch inconsistencies between individually-fixed routes before production release.  
Execute after BV-10 and BV-11 are FIX-VERIFIED.

---

## 1. Public Student Booking

**Route:** `POST /api/public/bookings/bulk`  
**Scenario:** New student books a 1-hour lesson with a 10% discount package (book-now path).

Verify:
- [ ] `booking.price` = `instructorHourlyRate × 1h`
- [ ] `booking.lockedHourlyRate` = live `instructor.hourlyRate`
- [ ] `booking.commissionRate` = tier-based commission fraction
- [ ] `booking.status = PENDING_PAYMENT`
- [ ] Stripe Checkout Session URL returned in response
- [ ] Duration not in `instructor.allowedDurations` → 400 `DURATION_NOT_ALLOWED`
- [ ] Slot outside working hours → 400 `OUTSIDE_WORKING_HOURS`
- [ ] Slot within min-advance window → 400 `SHORT_NOTICE`
- [ ] Paused instructor → 403 `INSTRUCTOR_PAUSED`
- [ ] Pickup outside effective service radius → 400 `SERVICE_AREA_REJECTED`
- [ ] Pickup inside grace band → 201 with `pickupUnvalidated` note in booking notes

---

## 2. Package Booking + Wallet Debit

**Route:** `POST /api/public/bookings/bulk` (bookingType=now, hours>1) → Stripe webhook confirms → `POST /api/client/bookings/create-bulk` (wallet bulk)

Verify:
- [ ] Package purchase creates parent booking with `packageTotalPaid` and `lockedHourlyRate`
- [ ] After Stripe confirmation, wallet is credited via webhook
- [ ] Wallet bulk booking deducts correct amount (child lesson price from `instructorHourlyRate × duration`)
- [ ] Child booking: `source = 'package_credit'`, `isPaid: true`, `parentBookingId` set
- [ ] Concurrent wallet bulk: two requests for same slot → one 201, one slot-conflict error
- [ ] Wallet balance after all bookings = initial balance − sum of child lesson prices

---

## 3. Combined Lesson + PDA Booking

**Route:** `POST /api/bookings/combined`

Verify (BV-04 atomicity):
- [ ] Lesson + PDA both created: DB shows both records with matching `customerId` and `providerId`
- [ ] Deliberately fail PDA creation (e.g. invalid testCentreId): lesson creation rolls back — no orphaned Booking record
- [ ] Duration validation applies to the lesson (not the PDA test)
- [ ] PDA conflict at same centre same day → 409 `PDA_SLOT_TAKEN`
- [ ] `booking.lockedHourlyRate` and `booking.commissionRate` present on the lesson booking

---

## 4. Instructor-Created Booking

**Route:** `POST /api/bookings` (provider session)

Verify:
- [ ] Booking created with `lockedHourlyRate`, `commissionRate`, `providerPayout`
- [ ] Duration restriction bypassed (PROVIDER profile — no `DURATION_NOT_ALLOWED`)
- [ ] Min-advance bypassed (`PB-SEC-02` policy confirmed)
- [ ] Slot conflict still enforced — overlapping CONFIRMED booking → 409
- [ ] Client with insufficient wallet → `PENDING_PAYMENT` booking created + top-up email sent
- [ ] Service-area exception audit recorded when pickup is outside radius (`serviceAreaException: true` in AuditLog metadata)

---

## 5. Admin-Created Booking (BV-11)

See `BV10-BV11-RUNTIME-EVIDENCE.md` tests E1–E8.

---

## 6. Rescheduling (BV-09)

**Routes:** instructor PATCH, client PUT, public POST reschedule

Verify (all three routes):
- [ ] Reschedule to slot within working hours → succeeds
- [ ] Reschedule to slot outside working hours → 400 `OUTSIDE_WORKING_HOURS`
- [ ] Client reschedule to slot within min-advance window → 400 `SHORT_NOTICE`
- [ ] Instructor reschedule to same slot → min-advance bypassed (PROVIDER profile)
- [ ] Public reschedule: time derived from instructor timezone (not server timezone); Perth UTC+8 test: `newDate: "2027-01-01", newTime: "08:00"` for a Perth instructor should produce `startTime: 2027-01-01T00:00:00Z`
- [ ] Concurrent reschedules: `CONCURRENT_RESCHEDULE` error on the second request
- [ ] Duration change on a package booking → `PACKAGE_DURATION_LOCKED`

---

## 7. Cancellation + Refund

**Route:** package cancellation approval, `cancelBooking` service

Verify:
- [ ] `refundable_base = packageTotalPaid − SUM(child booking prices)` (H-01/H-02 policy)
- [ ] Child bookings with `price: 0` correctly report consumed amount as $0
- [ ] ≥48h notice: 100% refund; 24–48h: 50%; <24h: 0%
- [ ] Stripe refund issued for `final_refund` amount
- [ ] Wallet debited by remaining balance (prevents double-pay)
- [ ] AuditLog entry with `action: BOOKING_CANCELLED`

---

## 8. Payment, Payout + FinancialLedger

Verify:
- [ ] After lesson COMPLETED: payout-eligible `Transaction` row exists (`type: BOOKING_PAYMENT`, `status: SETTLED`)
- [ ] `FinancialLedger` row exists for every CONFIRMED/paid booking
- [ ] `buildPayout()` only includes `source != 'offline'` bookings
- [ ] Instructor with no `stripeAccountId` → `buildPayout()` throws before creating a payout row
- [ ] Admin FinancialLedger reconciliation: query `SELECT b.id FROM "Booking" b LEFT JOIN "FinancialLedger" fl ON fl.booking_id = b.id WHERE b.is_paid = true AND fl.id IS NULL` → result should be empty

---

## 9. Timezone + Availability Boundaries (BV-17)

Verify for a Perth (UTC+8) instructor:
- [ ] `GET /api/availability?providerId=<id>&date=2027-01-01` returns Monday slots (not Sunday slots — the BV-17 bug would have returned Sunday slots before the fix)
- [ ] A booking at `08:00 Perth local (00:00 UTC)` correctly appears in the conflict query for the NEXT UTC day's availability query but NOT in that day's Perth slot list
- [ ] An availability exception set for Perth local Monday blocks Monday slots, not Sunday slots

---

## 10. Validation Consistency (shared validator)

Verify that the same rule fires identically across routes:
- [ ] Duration `30 min` (not in `allowedDurations: [60]`): public bulk → 400; combined → 400; wallet bulk → 400; public single → 400
- [ ] Working hours violation: same slot rejected on public bulk, combined, wallet bulk, public single
- [ ] Min-advance: same window enforced on public bulk (all slots), combined, wallet bulk, public single

---

## Evidence Template

For each test above, record:
- Route + method
- Request body (abbreviated)
- HTTP status received
- Response body (abbreviated, or DB query result)
- Pass / Fail

File the completed evidence in `docs/audit/BOOKING-REGRESSION-EVIDENCE.md` before moving to production.
