# Financial Golden Path Audit — 2026-12-08

Source trace of checkout → Stripe → webhook → booking confirmation → ledger → payout.

## Findings and status

| ID | Severity | Finding | Status |
|----|----------|---------|--------|
| GP-4.1 | HIGH | Package economics never fully enter PlatformLedger. `recordPaymentCollected` was called with `booking.price` (first lesson only) for package purchases; wallet top-ups never incremented `totalCollected`. Payout balance check (`availableBalance = collected − paidOut − refunded − reserved`) blocked legitimate payouts. | ✅ FIXED — webhook now records `packageTotalPaid` for package bookings; wallet top-up webhook increments `totalCollected` by `amount_received` (replay-guarded). |
| GP-5.1 | HIGH | Check-out backfill transactions used the LIVE tier rate (`getCommissionRate`) instead of the booking's locked `commissionRate`. Mid-cycle tier change re-based every pending payout. | ✅ FIXED — check-out builds Transaction economics from the booking's locked `price`/`commissionRate`/`providerPayout`; live rate is only a fallback for legacy rows missing locked fields. |
| GP-6.2 | MEDIUM | Post-payout ADJUSTMENT recovered-marking ran outside `commitPayoutCompletion`. Crash after the Stripe transfer → same adjustments deducted again on the next payout. | ✅ FIXED — marking moved inside `commitPayoutCompletion`'s transaction (`ledger-service.ts`); payout-service now only collects email details via `recoveredByPayoutId`. |
| GP-3.1 | MEDIUM | Webhook's `transaction.updateMany({ stripePaymentIntentId })` matched zero rows in the Book Now flow (Transaction created at booking time without a PI id). | ✅ FIXED — webhook falls back to `bookingId` lookup, then creates a SETTLED Transaction from locked economics (single lessons only) with the PI id attached. |
| GP-5.2 | MEDIUM | Backfilled/created Transactions never got `stripePaymentIntentId`. | ✅ FIXED — webhook backfill sets the PI id and charge id; `PACKAGE_FEE` row (packages) already carries the PI. |
| GP-4.2 | MEDIUM | Ledger writes (`recordPaymentCollected`, `recordBookingPayment`) ran after the confirmation transaction with a non-critical catch — a failure left `totalCollected` permanently understated. | ✅ FIXED — both writes moved INSIDE the webhook's SERIALIZABLE confirmation transaction (`txClient` params added); failure rolls back the whole confirmation so Stripe retries. |
| GP-1.1 | MEDIUM | `hours: z.coerce.number()` accepted 0/negative values into package pricing. | ✅ FIXED — `.min(1).max(100)`. |
| GP-3.2 | NEEDS-VERIFY | Suspected `getPayableAmountCents` returned first-lesson price for packages. | ✅ VERIFIED NOT AN ISSUE — `lib/payments/payable-amount.ts` returns `packageTotalPaid` when set, else `price`. |
| GP-1.2, GP-1.3, GP-1.4, GP-2.1, GP-2.2, GP-3.3, GP-5.3, GP-6.1, GP-6.3 | LOW | Minor validation, logging, and copy issues. | ➡️ `docs/TODO.md` |

## Key conventions confirmed during the fix

- `Booking.commissionRate` and `Transaction.commissionRate` store a FRACTION (0.15 = 15%), `Decimal(5,4)`. `getCommissionRate()` returns a PERCENT (15). Never pass one where the other is expected.
- Package parent booking: `price` = first lesson, `packageTotalPaid` = Stripe charge. Package-level platform fee is recorded as a `PACKAGE_FEE` Transaction (payout 0). Per-lesson `BOOKING_PAYMENT` rows are created at each lesson's check-out.
- Commission rate is locked at booking confirmation; check-out and webhook backfills must never re-read the live rate.

## Verification status

- Typecheck: clean (`tsc --noEmit`, 0 errors).
- Routes compile and respond (dev server, unauthenticated probes → 401/400).
- Integration tests: BLOCKED — Japan test DB (`aws-1-ap-northeast-1`) unreachable on both 5432 and 6543 as of 2026-12-08 16:33 AWST. Runtime verification of ledger atomicity and the live Stripe test payment pending DB/Stripe test-mode availability.
