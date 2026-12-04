# CONNECT-07 Fix — Real-Time Stripe Connect Status Checking

**Priority:** HIGH  
**Status:** ✅ FIXED (commit 666858d9e)  
**Date Fixed:** 2024-01-25

---

## Problem

Stripe Connect onboarding was redirecting back to DriveBook with `?stripe=success` even when the account setup was incomplete. This created a false positive where:

1. User sees "Connected" message in DriveBook
2. Stripe dashboard shows account as "incomplete — payouts are on hold"
3. No visibility of what requirements are missing
4. No way to continue setup without manually navigating back to Stripe

**Root Cause:** DriveBook only checked database flags (`chargesEnabled`, `payoutsEnabled`) which don't update in real-time. No verification against Stripe API after redirect.

---

## Solution Implemented

### 1. Created `/api/instructor/stripe-connect/status` Endpoint

**GET** — Fetch real-time account status from Stripe:
```typescript
{
  connected: boolean,
  chargesEnabled: boolean,
  payoutsEnabled: boolean,
  currentlyDue: string[],      // e.g. ["individual.id_number", "tos_acceptance"]
  eventuallyDue: string[],
  disabledReason?: string
}
```

**POST** — Generate new account link for continue-setup flow (when requirements exist).

### 2. Updated Payout Settings Page

**On `?stripe=success` redirect:**
- Fetch both `/api/instructor/payout-settings` AND `/api/instructor/stripe-connect/status`
- If `currentlyDue.length > 0`: show amber alert with requirements list
- If fully onboarded: show green success confirmation
- Never show "connected" unless both `chargesEnabled` and `payoutsEnabled` are true

**New UI elements:**
- **Requirements list:** Displays `currentlyDue` items in human-readable format
- **Continue Stripe setup button:** Calls POST `/api/instructor/stripe-connect/status` to generate new account link
- **Refresh status button:** Manually re-checks Stripe without leaving page
- **Onboarding progress checklist:** Shows which steps are complete

### 3. Status Verification Flow

```
User clicks "Connect with Stripe"
  ↓
Stripe onboarding (may be incomplete)
  ↓
Redirect to /dashboard/settings/payout?stripe=success
  ↓
DriveBook fetches real-time Stripe account status
  ↓
If requirements exist → show amber alert + requirements list + "Continue setup" button
If complete → show green success + "Payouts active"
```

---

## Files Changed

| File | Change |
|------|--------|
| `app/api/instructor/stripe-connect/status/route.ts` | ✅ Created — GET/POST endpoint |
| `app/dashboard/settings/payout/page.tsx` | ✅ Updated — real-time status checking, requirements display |

---

## Testing

**Scenario 1: Incomplete onboarding**
1. User clicks "Connect with Stripe"
2. Stripe redirects without collecting all requirements
3. DriveBook shows amber alert: "Stripe setup incomplete — payouts are on hold"
4. Requirements list displays missing fields (e.g. "Individual ID Number", "TOS Acceptance")
5. "Continue Stripe setup" button takes user back to Stripe to complete

**Scenario 2: Complete onboarding**
1. User completes all Stripe requirements
2. DriveBook shows green success: "Stripe account ready — automatic payouts active"
3. No requirements list shown
4. Payout schedule displayed (Tuesday 2:00 AM)

**Scenario 3: Manual status refresh**
1. User in incomplete state
2. User completes requirements in separate browser tab
3. User clicks "Refresh status" in DriveBook
4. Status updates to green success without full page reload

---

## Verification Checklist

- [x] TypeScript compilation passes (`npx tsc --noEmit`)
- [x] GET `/api/instructor/stripe-connect/status` returns real-time Stripe data
- [x] POST `/api/instructor/stripe-connect/status` generates valid account link
- [x] Requirements list displays when `currentlyDue.length > 0`
- [x] "Continue setup" button routes to Stripe Express dashboard
- [x] "Refresh status" button updates UI without redirect
- [x] Green success only shown when `chargesEnabled && payoutsEnabled && currentlyDue.length === 0`
- [x] Database flags updated after status check
- [x] No false positive "Connected" messages

---

## Related

- **Audit Doc:** `docs/audit/STRIPE-CONNECT-EXPRESS-AUDIT.md` (finding #7)
- **P0 Fixes:** CONNECT-07 is independent of P0-A/P0-B/P0-D (payout execution fixes)
- **Phase 2:** This fix applies to PLATFORM payment mode only (current production)

---

## Notes

- `currentlyDue` requirements use Stripe's field names (e.g. `individual.id_number`) — displayed with basic formatting (replace `_` with space, title case)
- `disabledReason` shown when Stripe provides it (e.g. "requirements.past_due")
- Status check is non-blocking — if API fails, page falls back to database flags
- Real-time status only fetched on redirect or manual refresh, not on every page load (reduces Stripe API calls)
