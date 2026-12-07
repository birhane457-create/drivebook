# Booking Validation — Route-by-Route Matrix & Finding Register

Independent verification of every booking-creation entry point against the six provider booking settings. This register supersedes the Phase 1 audit findings where corrected.

Status: **Ready for policy closure, not implementation.** Default duration list, no-area fallback, grace band, exception mechanism, and packageBypassMinAdvance semantics require explicit decisions before the shared validator is built.

Status: **Phase 2 implementation complete** (D1-D4 fixes pushed, HEAD `cdff05d5e`). Remaining gaps (BV-04/BV-05/BV-06/BV-09/BV-10/BV-11/BV-12/BV-15/BV-16/BV-17) tracked below.

Settled decisions (all closed):
- **D1** — default duration `[60]` min only. Unconfigured providers accept 60-minute lessons only.
- **D2** — no-area fallback: unconfigured = not applicable; geocode failure = allow with instructor notification flag in notes; outside permitted area = reject with explanation.
- **D3** — 2 km permitted service-area extension. Effective radius = configured + 2 km. Within grace: allow + flag. Beyond: reject for students; instructor route records a service-area-exception audit entry.
- **D4** — min-advance enforced on every scheduled student-facing slot. Provider-authored bookings remain exempt (PB-SEC-02). `packageBypassMinAdvance` removed from config and admin form.
- **BV-19** — daily appointment cap `maxAppointmentsPerDayPerProvider` configured but unenforced — recorded separately, out of scope this phase.

Design safeguards adopted: explicit validation profiles (student online / provider-created / offline back-entry / admin override — each names the rules it skips and why, auditable); whole-booking checks (duration membership, working-hours containment incl. duration, exception overlap, buffer/travel gap, min-advance, service area); validator is advisory, transactions retain in-tx conflict recheck (wallet-booking.ts pattern).

Policies settled (approved earlier):
- **Service Area**: hard restriction with controlled exceptions. In-area pickup proceeds; out-of-area rejected with clear explanation; exception requires explicit instructor approval. Existing bookings are never invalidated by later service-area changes. No configured area → defined fallback, never accidental blanket block.
- **Empty allowedDurations**: platform default list, explicitly defined server-side. UI defaults are not the source of truth.

---

## 1. Enforcement Matrix

Legend: ✓ enforced, ✗ not enforced, (policy) = deliberate bypass, n/a = not applicable

| Route | File | Durations | Working hours | Min advance | Pause/eligibility | Service area | Price server-side | Transactional |
|---|---|---|---|---|---|---|---|---|
| Public bulk | `app/api/public/bookings/bulk/route.ts` | ✗ | ✗ | ✓ first slot only | ✓ | ✗ advisory only | ✓ + rate lock | ✓ (PDA outside tx) |
| Public single | `app/api/public/bookings/route.ts` | ✗ | ✗ | ✗ | ✓ | ✗ | ✓ | ✓ |
| Combined | `app/api/bookings/combined/route.ts` | ✗ | ✗ | ✓ | ✓ | ✗ | ✓ **no rate lock** | ✗ lesson/PDA separate |
| Wallet bulk | `app/api/client/bookings/create-bulk/route.ts` | ✗ | ✗ | ✗ | ✓ | ✗ | ✓ | ✓ SERIALIZABLE |
| Provider single | `app/api/bookings/route.ts` | ✗ | ✗ | (policy) | self-booking | ✗ | ✓ + rate lock | ✓ SERIALIZABLE |
| Provider batch | `app/api/bookings/batch/route.ts` | ✗ | ✗ | (policy) | ✗ no eligibility | ✗ | ✓ | per-item only, no rollback |
| Offline | `app/api/bookings/offline/route.ts` | ✗ | ✗ | (policy) | self-booking | n/a | self-reported amount | ✓ |
| Mobile JWT | `app/api/bookings/mobile/route.ts` | ✗ | ✗ | ✗ no past check | ✓ | ✗ | ✓ **no rate lock** | ✓ SERIALIZABLE |
| Admin | `app/api/admin/bookings/route.ts` | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ **no rate lock** | ✓ (stored-balance field) |
| Client PDA | `app/api/pda-bookings/route.ts` | n/a | n/a | ✗ future only | ✗ | n/a | config price | ✓ |
| Instructor PDA | `app/api/pda-tests/route.ts` | n/a | n/a | ✓ future | docs only | n/a | **partially client-set price** | ✗ |
| Voice | `app/api/voice/bookings/route.ts` | — 410 GONE, deprecated; traffic uses public bulk | | | | | | |

Booking-mutating: `/api/public/bookings/[id]/reschedule` changes startTime without re-validating min-advance, working hours, or durations.

**Zero routes** enforce allowedDurations, working-hours fit, or service radius at submission. These rules exist only in slot generation (`lib/services/availability.ts`) and UI defaults.

---

## 2. Finding Register

| ID | Finding | Status | Priority |
|---|---|---|---|
| BV-01 | allowedDurations not enforced on any create route | ✅ FIXED (D1) — `validateBookingSubmission` enforces durations on all student-facing routes | HIGH |
| BV-02 | Working-hours containment not enforced on any create route | ✅ FIXED — validator checks whole-booking fit (incl. duration) against workingHours JSON | HIGH |
| BV-03 | Wallet bulk (create-bulk) missing min-advance enforcement | ✅ FIXED (D4) — validator checks every slot with stricter-of rule | HIGH |
| BV-04 | Combined lesson/PDA creation not atomic (partial results possible) | ✅ FIXED (1f230ade7) — both creates wrapped in single `$transaction`; authoritative slot conflict checks (lesson overlap and PDA day-window overlap) run inside the tx; config validation and pre-flight fast-fail remain outside | HIGH |
| BV-05 | Combined route missing lockedHourlyRate/commissionRate | ✅ FIXED — combined route now locks both fields on lesson booking | HIGH |
| BV-06 | Mobile + admin routes missing rate lock | ✅ FIXED (089129157) — mobile route: `lockedHourlyRate`, `commissionRate`, `platformFee`, `providerPayout` now stored; commission fetched from `getCommissionRate(subscriptionTier)` at booking time. Admin route already fixed in BV-11 | MEDIUM |
| BV-07 | Public single route missing min-advance check entirely | ✅ FIXED (D4) — validator wired with STUDENT_ONLINE profile | HIGH |
| BV-08 | Public bulk min-advance checks first scheduled slot only | ✅ FIXED (D4) — validator checks every scheduled slot | MEDIUM |
| BV-09 | Reschedule mutates time without re-validation | ✅ FIXED (c3fa042d6) — all three reschedule routes (instructor, client, public) call `validateBookingSubmission` before the financial layer; PROVIDER profile for instructor (bypasses min-advance), STUDENT_ONLINE for client/public; public route server-local TZ bug also fixed (now uses instructor timezone) | MEDIUM |
| BV-10 | Instructor pda-tests price partially client-set; disconnected from PDATestConfig | ✅ FIX-PENDING-RUNTIME-VERIFICATION (127f3fcf3) — API: config ownership, active status, linked+active test-centre enforced; duration from config.durationMinutes or profile fallback; instructor price capped at platform maxPdaTestPrice ($500, admin-configurable); final price capped regardless of source; adjustment reason required when price differs from server base; booking+audit atomic in $transaction; free/complimentary path (price=0) → CONFIRMED+isPaid:true; active-centre checked on standalone testCentreId path. Dashboard: price field initialised with discounted config price (formula matches server); adjustment reason field shown and required when price differs from discounted base; reason cleared on config switch and all reset paths. Note: dashboard only exposes config-based bookings (requires active configs); standalone/manual path supported by API but not exposed in this UI — to be tracked separately. | HIGH |
| BV-11 | Admin route debits stored balance field, no slot conflict, no eligibility | ✅ FIX-PENDING-RUNTIME-VERIFICATION (02b5ddc4a) — SERIALIZABLE isolation; balance from ledger aggregate; slot conflict check inside tx; eligibility gate (bypasses `acceptingBookings` only; blocks approval/active/subscription/documents); `lockedHourlyRate` stored; AuditLog inside tx (atomic); WalletTransaction with idempotency key; FinancialLedger after commit; POST uses write permission | HIGH |
| BV-12 | Batch route: no eligibility gate, no rollback on partial failure | ✅ FIXED (ed9033698) — document-expiry gate added via `checkProviderEligible` after existing approval/subscription checks. Note: partial-failure-no-rollback is intentional per route design; partial rollback would require a database-level saga or a full route rewrite, deferred to a later phase | MEDIUM |
| BV-13 | Public bulk PDA creation silently swallowed outside tx | ✅ FIXED — PDA config validated before tx; PDA booking created inside tx atomically | HIGH |
| BV-14 | Service-area enforcement absent everywhere | ✅ FIXED (D2/D3) — validator enforces with grace band; advisor endpoint replaced | MEDIUM |
| BV-15 | Availability exceptions not checked by create routes | ✅ FIXED — validator checks all exception windows | MEDIUM |
| BV-16 | Buffer/travel gap applied to generated slots only | ✅ FIXED — validator applies effectiveGapMinutes against existing bookings | MEDIUM |
| BV-17 | Slot generation timezone weekday mismatch (BV-17) | ✅ FIXED (ed9033698) — `getAvailableSlots` now uses `getLocalDateKey(date, instructorTz)` for weekday derivation and instructor-local day boundaries for all DB queries (bookings, PDA blocks, availability exceptions), eliminating the server-TZ weekday error for UTC+8 instructors | MEDIUM |
| BV-18 | Min-advance soft-enforcement claim from Phase 1 | REJECTED — hard 400 SHORT_NOTICE exists in public/bulk and combined | — |
| BV-19 | maxAppointmentsPerDayPerProvider (8) configured but never enforced | GAP — recorded separately, out of scope this phase | LOW |
| BV-20 | Admin settings route writes to DB; `getBookingSettings()` reads JSON file — admin edits never reached booking routes | ✅ FIXED — `getBookingSettingsAsync()` reads DB first; booking validation uses it | HIGH |

Deliberate bypasses to preserve (documented, not defects): provider-authored routes skip min-advance (PB-SEC-02 policy); offline back-entry; admin override.

---

## 3. Shared Validation Architecture — Current State

- `lib/booking/checkProviderEligible.ts` — the one shared gate (approval, active, subscription, pause, document expiry). Used by public/bulk, public single, combined, wallet bulk, mobile. Unused: provider single/batch, offline (self), admin, pda routes.
- `lib/services/availability.ts` — slot *generation* only. Contains the only correct implementations of working-hours containment, buffer/travel gap, and availability-exception conflicts. Its output never validates submissions.
- `lib/services/wallet-booking.ts` — the model for a shared SERIALIZABLE executor (thin route, shared service, in-tx slot check, idempotency).
- `lib/config/platform-settings.ts` — `getBookingSettings()` (JSON-file config): minAdvanceHours 2, maxAdvanceDays 60, packageBypassMinAdvance, maxAppointmentsPerDayPerProvider 8 (never enforced on any route). DB-backed Business/BusinessService settings exist in schema but are not read by booking routes.
- Platform duration default: **not defined anywhere.** UIs fabricate: book page [60], client dashboard [60,90,120] or [60,90,120,180], instructor settings [60,120]. Per policy, a server-side default must be defined explicitly.

## 4. Required Shared Validator (design constraints)

One authoritative server-side function (e.g. `lib/booking/validateBookingSubmission.ts`) enforcing: allowedDurations (configured list or platform default), working-hours containment incl. duration, stricter-of min-advance, service radius (once enforcement lands), availability exceptions, buffer/travel gap. All student-facing routes call it. Provider/offline/admin routes call it with an explicit bypass profile. Timezone: derive weekday and day window from the instructor's resolved timezone (`getLocalDateKey`), never server-local.

Implementation sequencing (approved): shared validator first, then wire public bulk, public single, combined, wallet bulk. PDA atomicity (BV-04) as a separate transaction-integrity fix. Admin/batch/mobile route hardening after.
