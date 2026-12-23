# AI Receptionist — Integration Extraction Tracker

**Integration workspace:** `feat/ai-receptionist-integration`
**Baseline:** `main @ 621c2bf1c`
**Donor snapshot:** `3e49243c2`
**TypeScript status:** 0 errors

---

## Component status

### DONE — Extracted and type-clean

| Component | Files | Notes |
|---|---|---|
| OTP challenge services | `lib/otp/challenges.ts`, `lib/otp/rate-limit.ts` | Redis-backed, fails closed without Upstash config |
| OTP API routes | `app/api/verifications/otp/route.ts`, `app/api/verifications/otp/confirm/route.ts` | Rewritten to use `lib/otp/` services; backward-compatible with existing auth |
| Booking lifecycle proofs | `lib/booking/lifecycle-proofs.ts`, `lib/booking/session-booking-authorization.ts`, `lib/booking/verification.ts` | Depends on `BookingLifecycleProof` model (in schema) |
| Voice browser route | `app/api/voice/browser/route.ts` | Uses `browserReceptionistRateLimit` from updated `lib/ratelimit.ts` |
| Voice receptionist context | `lib/voice/receptionist-provider-context.ts`, `lib/voice/receptionist-business-context.ts`, `lib/voice/receptionist-business-context-data.ts` | Depends on `ProviderVoiceLine` model (in schema) |
| Vapi authorization | `lib/voice/final-receptionist-authorization.ts` | Uses updated `requireActiveSubscription(userId, db)` |
| Voice callbacks | `lib/voice/callbacks.ts` | Depends on `VoiceCallback` model; **gated on December 8 migration** at runtime |
| Browser lesson/workflow | `lib/voice/browser-lesson.ts`, `lib/voice/browser-workflows.ts` | AI booking flows |
| Wallet reconciliation | `lib/services/wallet-payment-reconciliation.ts`, `lib/services/wallet-payment-hold-worker.ts` | Depends on `WalletPaymentReconciliationHold` model (in schema) |
| Wallet payment services | `lib/services/book-later-wallet-payment.ts`, `lib/services/book-now-payment-replay.ts` | Depends on new Stripe utilities |
| Stripe utilities | `lib/services/stripe-payment-intent.ts`, `lib/services/stripe-account-scope.ts` | New, narrow-scoped validation helpers |
| Wallet topup atomic chain | `lib/services/wallet-topup-atomic.ts`, `lib/services/wallet-topup-replay.ts`, `lib/services/wallet-topup-webhook.ts` | Replaces single-step topup with serializable transaction |
| Cron reconciliation route | `app/api/cron/reconcile-wallet-payment-holds/route.ts` | Processes `WalletPaymentReconciliationHold` queue |
| Callback dashboard pages | `app/dashboard/callbacks/page.tsx`, `app/dashboard/callbacks/receptionist/page.tsx` | **Gated on December 8 migration** |

### DONE — Updated (additive/backward-compatible changes from donor)

| File | Change |
|---|---|
| `lib/ratelimit.ts` | Adds `browserReceptionistRateLimit` (60/hr), `callbackWriteRateLimit` (20/hr with 5s timeout) |
| `lib/services/wallet-topup-fee.ts` | Adds `calculateWalletCreditExpiry`, `readWalletCreditExpirySnapshot`; imports `requireStripePaymentIntentId` |
| `lib/services/stripe.ts` | Adds `stripe` direct instance export alongside existing `stripeService` |
| `lib/middleware/subscriptionValidation.ts` | Adds optional `db` param with `= prisma` default to `requireActiveSubscription` and `checkSubscriptionAccess` |
| `app/api/client/wallet-add/route.ts` | Rewired to use atomic topup chain; adds `paymentSucceededAt` to `ConfirmTopupInput` calls |

---

## PENDING — Tests required before this branch is reviewable

| Test area | Required tests | Status |
|---|---|---|
| OTP | Challenge creation, rate limiting (3 sends/hr per contact), Redis fail-closed path, confirm flow | Not yet written |
| Booking lifecycle proofs | Token creation, consumption, expiry, action check constraint (cancel/reschedule only) | Not yet written |
| Voice receptionist context | Provider voice line lookup, subscription check, business context resolution | Not yet written |
| Wallet reconciliation | Hold creation, worker lease/retry cycle, cron route auth | Not yet written |
| Wallet uniqueness (CREDIT + PLATFORM_SUBSIDY same PI) | Discounted purchase creates both; duplicates rejected within type | Blocked on migration deployment approval |
| Atomic wallet topup | Serializable transaction, replay idempotency, `paymentSucceededAt` expiry | Not yet written |

---

## GATED — Not extractable until dependency resolved

| Component | Blocking dependency |
|---|---|
| `lib/voice/callbacks.ts` runtime path | December 8 migration (`VoiceCallback` table) — parked |
| `app/dashboard/callbacks/` pages | Same |
| Wallet PaymentIntent index migration (`20261220000001`) | Business-rule approval + production preflight |

---

## NOT EXTRACTED — Out of scope for Priority 2

| Area | Reason |
|---|---|
| Booking cancel/reschedule API routes (`app/api/bookings/[id]/cancel`, etc.) | Large diffs; require separate reconciliation pass |
| Public booking routes | Same |
| Stripe webhook route modifications | Touches financial logic; separate review |
| Admin voice-line routes | 14 routes removed in donor — intentional vs inadvertent determination pending |
| Tradie/dual-domain surfaces | Already in main; not AI-specific |
| Registration library | Main versions are correct baseline |
| `drivebook-hybrid/` | External service layer; separate scope |

---

## Migration deployment gates (separate approval)

| Migration | Status |
|---|---|
| `20261217000000_booking_lifecycle_proofs` | Ready — guarded, Scenario B verified |
| `20261220000000_wallet_payment_reconciliation_holds` | Ready — guarded, no existing-data risk |
| `20261220000001_wallet_payment_intent_type_unique` | Pending — requires production `PLATFORM_SUBSIDY` data preflight and targeted wallet tests |
| `20261208000000_voice_callback_inbox` | Parked — provenance unconfirmed |
| Stage 6 (three migrations) | Already in main; apply separately to production |

---

## Worktree locations

| Asset | Path | Commit | Status |
|---|---|---|---|
| Integration workspace | `e:\DOC\flowstate-wms\drivebook-ai-integration` | `feat/ai-receptionist-integration` | Active |
| Main baseline | `e:\DOC\flowstate-wms\drivebook-s2` | `main @ 621c2bf1c` | Authoritative |
| Original AI worktree | `C:\Users\DEBESAY\.codex\worktrees\drivebook-receptionist-stage1\drivebook` | `af2856b08` | Preserved, do not modify |
| Frozen donor snapshot | `wip/codex-ai-receptionist-review` | `3e49243c2` | Read-only |
