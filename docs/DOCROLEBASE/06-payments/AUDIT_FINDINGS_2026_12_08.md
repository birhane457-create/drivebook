# Financial Golden Path Audit — 2026-12-08

Source trace of checkout → Stripe → webhook → booking confirmation → ledger → payout.

## Findings and status

| ID | Severity | Finding | Status |
|----|----------|---------|--------|
| GP-4.1 | HIGH | Package economics never fully enter PlatformLedger. `recordPaymentCollected` was called with `booking.price` (first lesson only) for package purchases; wallet top-ups never incremented `totalCollected`. Payout balance check (`availableBalance = collected − paidOut − refunded − reserved`) blocked legitimate payouts. | ✅ FIXED — webhook now records `packageTotalPaid` for package bookings; wallet top-up webhook increments `totalCollected` by `amount_received` (replay-guarded). |
| GP-5.1 | HIGH | Check-out backfill transactions used the LIVE tier rate (`getCommissionRate`) instead of the booking's locked `commissionRate`. Mid-cycle tier change re-based every pending payout. | ✅ FIXED — check-out builds Transaction economics from the booking's locked `price`/`commissionRate`/`providerPayout`; live rate is only a fallback for legacy rows missing locked fields. |
| GP-6.2 | MEDIUM | Post-payout ADJUSTMENT recovered-marking ran outside `commitPayoutCompletion`. Crash after the Stripe transfer → same adjustments deducted again on the next payout. Also: original fix marked ALL unrecovered adjustments fully recovered regardless of whether the payout's gross covered the full outstanding balance ($150 outstanding, $100 gross → $50 silently forgiven). | ✅ FIXED (rev 3) — `allocateAdjustmentRecovery()` pure function in `ledger-service.ts` computes FIFO allocation budgeted to `min(outstanding, gross − grossAfterAdjustment)`; `commitPayoutCompletion` applies the plan atomically inside the PAID transaction; `buildPayout` uses `getOutstandingAdjustments()` for consistent deduction. Notification reports `allocated` amount, not original. `allocatedByPayout` map merged across payouts. |
| GP-6.4 | P1 | Concurrent `buildPayout` calls for the same provider could both read the outstanding adjustment balance before either committed, baking an incorrect (too-large) deduction into `netAmount`. PlatformLedger reservation only guards aggregate funds, not per-provider adjustment correctness. | ✅ FIXED + RUNTIME-VERIFIED — (1) buildPayout's adjustment re-read, deduction calculation, and `payout.create` run inside a SERIALIZABLE transaction with `SELECT … FOR UPDATE` on `LedgerEntry` rows; (2) **the reservation is now reflected in the build**: `getOutstandingAdjustments()` subtracts the adjustment claims of active payouts (`grossAmount − netAmount − taxWithheld` per ELIGIBLE/PROCESSING/PENDING_TRANSFER/SENT/ON_HOLD payout), so a second build with a different transaction set sees the reduced balance; (3) `commitPayoutCompletion` excludes the completing payout's own claim when re-reading. T3 runtime test (local PG14): two different transaction sets built concurrently → P2034 serialization conflict observed → retry re-read `was 50, now 0` → deductions sum to exactly $50, entry marked 50 at commit, zero outstanding remaining. FAILED payouts auto-release their claim (excluded from active set). |
| GP-3.1 | MEDIUM | Webhook's `transaction.updateMany({ stripePaymentIntentId })` matched zero rows in the Book Now flow. | ✅ FIXED — webhook falls back to `bookingId` lookup, then creates a SETTLED Transaction from locked economics (single lessons only) with the PI id attached. |
| GP-5.2 | MEDIUM | Backfilled/created Transactions never got `stripePaymentIntentId`. | ✅ FIXED — webhook backfill sets the PI id and charge id; `PACKAGE_FEE` row (packages) already carries the PI. |
| GP-4.2 | MEDIUM | Ledger writes (`recordPaymentCollected`, `recordBookingPayment`) ran after the confirmation transaction with a non-critical catch — a failure left `totalCollected` permanently understated. | ✅ FIXED — both writes moved INSIDE the webhook's SERIALIZABLE confirmation transaction (`txClient` params added); failure rolls back the whole confirmation so Stripe retries. |
| GP-1.1 | MEDIUM | `hours: z.coerce.number()` accepted 0/negative values into package pricing. | ✅ FIXED — `.min(1).max(100)`. |
| GP-3.2 | DONE | Suspected `getPayableAmountCents` returned first-lesson price for packages. | ✅ VERIFIED NOT AN ISSUE — `lib/payments/payable-amount.ts` returns `packageTotalPaid` when set, else `price`. |
| GP-5.3 | DONE | `calculateCommission` callers must pass a percent, not a stored fraction. | ✅ FIXED — `app/api/public/bookings/route.ts` was storing the raw percent (15) into `Booking.commissionRate Decimal(5,4)`; corrected to `.div(100)`. All other callers already stored the fraction. |
| Idempotency catch (webhook) | DONE | Webhook caught ledger failures by string-matching `'idempotency'`. | ✅ FIXED — fragile catch removed; `createLedgerEntriesIdempotently` only throws on conflicting data, which rolls back the confirmation. |
| `$executeRaw` for SELECT | FIXED | `SELECT … FOR UPDATE` used `$executeRaw` instead of `$queryRaw`. | ✅ FIXED — changed to `$queryRaw<Array<{ id: string }>>`, consistent with `reservePayoutFunds`. |
| `logTransition` transaction boundary | FIXED | `logTransition` used the global Prisma client; audit row was not atomic with the payout row inside `buildPayout`. | ✅ FIXED — `txClient?: Prisma.TransactionClient` added; `buildPayout` passes `tx`; all other call sites unchanged. |
| `allocatedByPayout` map merge | FIXED | `commitPayoutCompletion` overwrote the per-payout allocation history map. | ✅ FIXED — existing map merged before writing new entry. |
| GP-1.2, GP-1.3, GP-1.4, GP-2.1, GP-2.2, GP-3.3, GP-6.1, GP-6.3 | LOW | Minor validation, logging, and copy issues. | ➡️ `docs/TODO.md` |

## Unit test coverage

`__tests__/unit/gp-financial-fixes.test.ts` — 23 tests, 23 PASS (no DB required, all call production functions):
- GP-3.2: `getPayableAmount` / `getPayableAmountCents` — 7 tests
- GP-6.2: `allocateAdjustmentRecovery` production function — 12 tests (reviewer scenario; FIFO; sequential payouts; tax; rounding; legacy-entry exclusion; GP-6.4 invariant)
- GP-5.1: commission fraction/percent convention — 4 tests

## Key conventions

- `Booking.commissionRate` and `Transaction.commissionRate` store a FRACTION (0.15 = 15%), `Decimal(5,4)`. `getCommissionRate()` returns a PERCENT (15). Never conflate.
- Package parent booking: `price` = first lesson, `packageTotalPaid` = Stripe charge. Package-level platform fee recorded as `PACKAGE_FEE` Transaction (payout 0). Per-lesson `BOOKING_PAYMENT` rows created at each check-out.
- Commission rate locked at booking confirmation; check-out and webhook backfills must never re-read the live rate.

## Verification status

| Check | Status |
|-------|--------|
| `tsc --noEmit` | ✅ Clean |
| Routes compile (dev server probes) | ✅ 401/400 |
| Unit tests (23 pure-function) | ✅ 23/23 PASS |
| Ledger atomicity under real DB failure (SERIALIZABLE rollback) | ✅ RUNTIME-VERIFIED (local PG14) — `gp42-ledger-atomicity-webhook.test.ts`: poisoned FinancialLedger idempotency key (conflicting data) inside the webhook's SERIALIZABLE tx → HTTP 500, booking stayed PENDING_PAYMENT, no Transaction, no PAYMENT_COLLECTED entry, WebhookEvent rolled back with the tx; after poison removal, the SAME Stripe retry event (same idempotency key) confirmed fully: booking CONFIRMED, Transaction SETTLED with PI id, PAYMENT_COLLECTED entry amount 70, FinancialLedger double-entry present, WebhookEvent recorded. 2/2 PASS. |
| Concurrent payout build under actual PostgreSQL concurrency | ✅ VERIFIED (local PG14) — T3: two different transaction sets, shared $50 adjustment, concurrent builds. P2034 conflict + retry observed; second build re-read `was 50, now 0`; deductions sum to exactly $50; entry marked 50 (not 100) at commit; zero outstanding remaining. 3/3 tests PASS. |
| Complete financial journey: payment → webhook → ledger → payout reconciled to cent | PENDING — Japan DB + confirmed Stripe test environment |
| Stripe test payment trace | BLOCKED — awaits test-mode environment confirmation |

**Full financial suite: 31/31 PASS on local PG14** (run with `--no-file-parallelism` — parallel LedgerEntry writers from different test files cause false SERIALIZABLE conflicts that exhaust the 2-retry budget; production behaviour is unaffected):
- 23 unit (pure functions, production imports)
- 3 GP-6.4 concurrent payout (adjustment deduction, same-set idempotency, different-transaction-set race)
- 2 GP-4.2 webhook ledger atomicity (forced rollback + retry success)
- 3 PlatformLedger atomicity
