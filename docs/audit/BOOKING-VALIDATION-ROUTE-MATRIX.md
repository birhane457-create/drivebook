# Booking Validation — Route-by-Route Matrix & Finding Register

Independent verification of every booking-creation entry point against the six provider booking settings. This register supersedes the Phase 1 audit findings where corrected.

Status: **Ready for policy closure, not implementation.** Default duration list, no-area fallback, grace band, exception mechanism, and packageBypassMinAdvance semantics require explicit decisions before the shared validator is built.

Open decisions:
- ~~D1 Default durations~~ **SETTLED**: `[60]` only — the 60-minute lesson is the universal default; no extended durations unless the instructor configures them; unconfigured providers accept 60 min only (never any-duration).
- ~~D2 No-service-area fallback~~ **SETTLED**: no service area configured → not applicable, booking proceeds; geocoding fails → allow, set `pickupValidated: false`, notify instructor; pickup outside permitted area → reject with an explanation.
- ~~D3 Grace band and exception~~ **SETTLED (amended)**: 2 km is a permitted service-area *extension*, not an exception. With radius 20 km: ≤20 km allow; 20–22 km allow + flag to instructor; >22 km reject (effective radius 22 km). Beyond effective radius, the instructor-created booking route is the exception mechanism, with these mandatory conditions: authenticated instructor explicitly creates the booking; recorded against that instructor and client; the audit record identifies the booking as outside the permitted service area (a generic BOOKING_CREATED entry is not sufficient); never via a student-facing route.
- ~~D4 packageBypassMinAdvance~~ **SETTLED (approved)**: minimum advance notice applies to every scheduled student-facing lesson, including the first lesson in a package. Every scheduled slot is checked, not just the first. The stricter of platform and instructor settings is used. Provider-authored bookings remain exempt under the documented PB-SEC-02 policy. Package purchases without scheduled lessons carry no advance-notice check. `packageBypassMinAdvance` is removed from live configuration and the admin form (no remaining consumer). Closes BV-03 and BV-08.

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
| BV-01 | allowedDurations not enforced on any create route | GAP | HIGH |
| BV-02 | Working-hours containment not enforced on any create route | GAP | HIGH |
| BV-03 | Wallet bulk (create-bulk) missing min-advance enforcement | GAP | HIGH |
| BV-04 | Combined lesson/PDA creation not atomic (partial results possible) | GAP | HIGH |
| BV-05 | Combined route missing lockedHourlyRate/commissionRate | GAP | HIGH |
| BV-06 | Mobile + admin routes missing rate lock | GAP | MEDIUM |
| BV-07 | Public single route missing min-advance check entirely | GAP | HIGH |
| BV-08 | Public bulk min-advance checks first scheduled slot only | GAP | MEDIUM |
| BV-09 | Reschedule mutates time without re-validation | GAP | MEDIUM |
| BV-10 | Instructor pda-tests price partially client-set | GAP | HIGH |
| BV-11 | Admin route debits stored `clientWallet.balance` field instead of ledger aggregate; no slot conflict check; no eligibility gate | GAP | HIGH |
| BV-12 | Batch route: no eligibility gate, no rollback on partial failure | GAP | MEDIUM |
| BV-13 | Public bulk PDA creation failure silently swallowed (outside tx) | GAP | HIGH |
| BV-14 | Service-area enforcement absent everywhere (advisory endpoint only) | GAP (policy now approved) | MEDIUM |
| BV-15 | Availability exception windows not checked by create routes | GAP | MEDIUM |
| BV-16 | Buffer/travel-time gap applied to generated slots only — create routes use plain overlap | GAP | MEDIUM |
| BV-17 | Timezone: `getAvailableSlots` weekday from server-local `format(date,'EEEE')` vs UTC date string; day window uses UTC boundaries not instructor-local day | GAP | MEDIUM |
| BV-18 | Min-advance soft-enforcement claim from Phase 1 | REJECTED — hard 400 SHORT_NOTICE exists in public/bulk and combined | — |
| BV-19 | maxAppointmentsPerDayPerProvider (8) configured but never enforced on any route | GAP — recorded separately, out of scope this phase | LOW (separate phase) |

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
