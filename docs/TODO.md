# TODO

## Financial Golden Path — LOW priority items
> Source: `docs/DOCROLEBASE/06-payments/AUDIT_FINDINGS_2026_12_08.md`

- **GP-1.2** Hours schema: add enum guard so `packageType` matches `hours` (e.g. PACKAGE_6 → 6h only)
- **GP-1.3** Bulk route: validate `scheduledBookings` array length ≤ `hours` before entering DB
- **GP-1.4** `hours: z.coerce.number()` now has `.min(1).max(100)` — confirm max is consistent with product max package size
- **GP-2.1** `create-intent` payment amount validation: re-read `booking.price`/`packageTotalPaid` from DB inside the advisory lock rather than trusting the caller's `amount` param
- **GP-2.2** `create-intent` for packages: set `payment_intent_data.metadata.packageTotalPaid` explicitly so the webhook can cross-check without a DB round-trip
- **GP-3.3** Instrument and alert when the GP-3.1 bookingId fallback activates (means PI id was not set at booking creation — worth tracking in production)
- **GP-5.3** `PaymentService.calculateCommission` optional `lockedCommissionRate` now documented as PERCENT; audit all call sites that pass a fraction to the `options` param
- **GP-6.1** `executePayout` `Promise.all([PAYOUT_PAID, TAX_WITHHELD, incrementLedger])` outside a Stripe-safe transaction (PH5-SCH-22a open) — see `LEDGER-ATOMICITY-AUDIT.md`
- **GP-6.3** Payout email/SMS failure should not leave `recoveredByPayoutId` unset — verify error boundary separates notification from marking (now that marking is in the tx)
- **GP-6.4** ~~Concurrent payout race: two `buildPayout` calls…~~ FIXED in commit after 30362557a — SERIALIZABLE tx + FOR UPDATE on ADJUSTMENT entries.

## Runtime verification blocked
- Japan test DB (`aws-1-ap-northeast-1`) unreachable on 5432 and 6543 — restart/verify the Neon branch, then run `__tests__/integration/platformledger-atomicity.test.ts`
- Live Stripe test payment trace requires confirmed test-mode `STRIPE_SECRET_KEY`
