# Financial Golden Path Audit — 2026-12-08

Source trace of checkout → Stripe → webhook → booking confirmation → ledger → payout.

## Findings and status

| ID | Severity | Finding | Status |
|----|----------|---------|--------|
| GP-4.1 | HIGH | Package economics never fully enter PlatformLedger. `recordPaymentCollected` was called with `booking.price` (first lesson only) for package purchases; wallet top-ups never incremented `totalCollected`. Payout balance check (`availableBalance = collected − paidOut − refunded − reserved`) blocked legitimate payouts. | ✅ FIXED — webhook now records `packageTotalPaid` for package bookings; wallet top-up webhook increments `totalCollected` by `amount_received` (replay-guarded). |
| GP-5.1 | HIGH | Check-out backfill transactions used the LIVE tier rate (`getCommissionRate`) instead of the booking's locked `commissionRate`. Mid-cycle tier change re-based every pending payout. | ✅ FIXED — check-out builds Transaction economics from the booking's locked `price`/`commissionRate`/`providerPayout`; live rate is only a fallback for legacy rows missing locked fields. |
| GP-6.2 | MEDIUM | Post-payout ADJUSTMENT recovered-marking ran outside `commitPayoutCompletion`. Crash after the Stripe transfer → same adjustments deducted again on the next payout. **Also:** original fix marked ALL unrecovered adjustments fully recovered regardless of whether the payout's gross covered the full outstanding balance. If outstanding adjustments ($150) exceeded gross ($100), $50 would be silently forgiven. | ✅ FIXED (rev 2) — `getOutstandingAdjustments()` in `ledger-service.ts` resolves each entry's remaining balance (`|amount| − recoveredAmount`); `commitPayoutCompletion` allocates budget FIFO limited to `min(outstanding, gross − grossAfterAdjustment)`, marking entries partially or fully based on actual allocation; `buildPayout` uses the same `getOutstandingAdjustments()` function for consistent deduction. 18/18 unit tests PASS. |
| GP-3.1 | MEDIUM | Webhook's `transaction.updateMany({ stripePaymentIntentId })` matched zero rows in the Book Now flow (Transaction created at booking time without a PI id). | ✅ FIXED — webhook falls back to `bookingId` lookup, then creates a SETTLED Transaction from locked economics (single lessons only) with the PI id attached. |
| GP-5.2 | MEDIUM | Backfilled/created Transactions never got `stripePaymentIntentId`. | ✅ FIXED — webhook backfill sets the PI id and charge id; `PACKAGE_FEE` row (packages) already carries the PI. |
| GP-4.2 | MEDIUM | Ledger writes (`recordPaymentCollected`, `recordBookingPayment`) ran after the confirmation transaction with a non-critical catch — a failure left `totalCollected` permanently understated. | ✅ FIXED — both writes moved INSIDE the webhook's SERIALIZABLE confirmation transaction (`txClient` params added); failure rolls back the whole confirmation so Stripe retries. |
| GP-1.1 | MEDIUM | `hours: z.coerce.number()` accepted 0/negative values into package pricing. | ✅ FIXED — `.min(1).max(100)`. |
| GP-3.2 | NEEDS-VERIFY → DONE | Suspected `getPayableAmountCents` returned first-lesson price for packages. | ✅ VERIFIED NOT AN ISSUE — `lib/payments/payable-amount.ts` returns `packageTotalPaid` when set, else `price`. |
| GP-1.2, GP-1.3, GP-1.4, GP-2.1, GP-2.2, GP-3.3, GP-6.1, GP-6.3 | LOW | Minor validation, logging, and copy issues. | ➡️ `docs/TODO.md` |
| GP-5.3 | LOW → DONE | `calculateCommission` callers must pass a percent, not a stored fraction. | ✅ FIXED — `app/api/public/bookings/route.ts` was storing the raw percent (15) into `Booking.commissionRate Decimal(5,4)`; corrected to `.div(100)`. All other callers already stored the fraction. The `lockedCommissionRate` option has no live callers — check-out reads locked fields directly. |
| Idempotency catch (webhook) | MEDIUM → DONE | Webhook caught ledger failures by string-matching `'idempotency'`, swallowing real financial inconsistencies. | ✅ FIXED — the fragile catch removed; `createLedgerEntriesIdempotently` silently verifies identical duplicates and only throws for conflicting data, which must roll back the confirmation. |

## Unit test coverage

`__tests__/unit/gp-financial-fixes.test.ts` — 18 tests, 18 PASS (no DB required):
- GP-3.2: `getPayableAmount` / `getPayableAmountCents` — 5 tests
- GP-6.2: partial-recovery allocation algorithm — 9 tests (including reviewer scenario: $150 outstanding, $100 gross → only recovers $100, entry stays partially recovered)
- GP-5.1: commission fraction/percent convention — 4 tests

## Key conventions confirmed during the fix

- `Booking.commissionRate` and `Transaction.commissionRate` store a FRACTION (0.15 = 15%), `Decimal(5,4)`. `getCommissionRate()` returns a PERCENT (15). Never pass one where the other is expected.
- Package parent booking: `price` = first lesson, `packageTotalPaid` = Stripe charge. Package-level platform fee is recorded as a `PACKAGE_FEE` Transaction (payout 0). Per-lesson `BOOKING_PAYMENT` rows are created at each lesson's check-out.
- Commission rate is locked at booking confirmation; check-out and webhook backfills must never re-read the live rate.

## Verification status

- Typecheck: clean (`tsc --noEmit`, 0 errors).
- Routes compile and respond (dev server, unauthenticated probes → 401/400).
- Unit tests: `__tests__/unit/gp-financial-fixes.test.ts` 23/23 PASS (pure-function tests, no DB required). Tests call production functions directly.
- Integration tests: BLOCKED — Japan test DB (`aws-1-ap-northeast-1`) unreachable on both 5432 and 6543. Runtime verification of ledger atomicity and the live Stripe test payment pending DB/Stripe test-mode availability.
- Stripe test payment trace: BLOCKED — requires positive identification that `STRIPE_SECRET_KEY` is `sk_test_...`, connected account is test mode, webhook endpoint uses matching signing secret, and test customer/payment method are used.
