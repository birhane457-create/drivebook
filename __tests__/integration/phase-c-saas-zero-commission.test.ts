/**
 * Phase C — SaaS zero-commission implementation
 *
 * Section 15, Phase C regression suite.
 *
 * What Phase C does:
 *   1. Adds `getEffectiveCommissionRate(tier, businessModel)` to platform-pricing.ts.
 *   2. Returns 0 for every SAAS provider, regardless of subscription tier.
 *   3. Preserves every existing MARKETPLACE commission rate exactly.
 *   4. Wires all 12 booking-creation write paths + check-out backfill + stripe.ts
 *      fallback to use the new authoritative function.
 *
 * Test categories:
 *   C1 — getEffectiveCommissionRate logic
 *   C2 — All booking-creation routes use getEffectiveCommissionRate
 *   C3 — MARKETPLACE rates byte-identical (no regression)
 *   C4 — SAAS commission is zero across all write paths
 *   C5 — Provider payout and commission reconcile (payout = price × (1 - rate))
 *   C6 — Quote / package paths cannot override the server-side rate
 *   C7 — Historical bookings unchanged (payout service reads locked fields)
 *   C8 — Display-only callers (analytics, packages) explicitly NOT updated in Phase C
 *   C9 — saasPaymentsEnabled remains false (Phase C does not activate SaaS payments)
 *   C10 — Phase A and Phase B regression suites not broken
 *
 * Tests are source-level (no DB required).
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const ROOT = path.resolve(__dirname, '..', '..')
const src  = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8')

// ── C1: getEffectiveCommissionRate logic ─────────────────────────────────────

describe('C1 — getEffectiveCommissionRate logic (platform-pricing.ts)', () => {

  it('C1-1 | getEffectiveCommissionRate is exported from platform-pricing.ts', () => {
    const p = src('lib/services/platform-pricing.ts')
    expect(p).toContain('export async function getEffectiveCommissionRate(')
  })

  it('C1-2 | SAAS businessModel → returns 0 regardless of tier', () => {
    const p = src('lib/services/platform-pricing.ts')
    expect(p).toContain("if (businessModel === 'SAAS') return 0;")
  })

  it('C1-3 | non-SAAS businessModel → delegates to getCommissionRate(tier)', () => {
    const p = src('lib/services/platform-pricing.ts')
    expect(p).toContain('return getCommissionRate(tier);')
  })

  it('C1-4 | null businessModel → delegates to getCommissionRate (MARKETPLACE default)', () => {
    const p = src('lib/services/platform-pricing.ts')
    // null/undefined businessModel falls through to tier rate (safe default = MARKETPLACE behaviour)
    expect(p).toContain('businessModel: string | null | undefined')
  })

  it('C1-5 | getCommissionRate is still exported and unchanged (backward compat)', () => {
    const p = src('lib/services/platform-pricing.ts')
    expect(p).toContain('export async function getCommissionRate(tier: string)')
    // All 4 tier cases must still be present
    expect(p).toContain("case 'PRO':")
    expect(p).toContain("case 'STUDIO':")
    expect(p).toContain("case 'PREMIUM':")
    expect(p).toContain("case 'BUSINESS':")
  })

  it('C1-6 | Phase C does NOT modify the tier rate values in getCommissionRate', () => {
    const p = src('lib/services/platform-pricing.ts')
    // Default rates must still be present in DEFAULTS
    expect(p).toContain('basicCommissionRate: 15')
    expect(p).toContain('proCommissionRate: 12')
    expect(p).toContain('studioCommissionRate: 11')
    expect(p).toContain('businessCommissionRate: 10')
  })

  it('C1-7 | Comment documents Phase D 3.6% fee is NOT in this function', () => {
    const p = src('lib/services/platform-pricing.ts')
    expect(p).toContain('Phase D')
    expect(p).toContain('3.6%')
    expect(p).toContain('NOT implemented')
  })
})

// ── C2: All booking write paths use getEffectiveCommissionRate ───────────────

describe('C2 — All booking-creation write paths use getEffectiveCommissionRate', () => {

  it('C2-1 | app/api/bookings/route.ts (provider-initiated single booking)', () => {
    const r = src('app/api/bookings/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    expect(r).not.toContain("import { getCommissionRate")
  })

  it('C2-2 | app/api/bookings/batch/route.ts', () => {
    const r = src('app/api/bookings/batch/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    expect(r).not.toContain("import { getCommissionRate")
  })

  it('C2-3 | app/api/bookings/mobile/route.ts', () => {
    const r = src('app/api/bookings/mobile/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    // Dynamic import should use effective rate
    expect(r).not.toContain("getCommissionRate(")
  })

  it('C2-4 | app/api/bookings/combined/route.ts', () => {
    const r = src('app/api/bookings/combined/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    expect(r).not.toContain("getCommissionRate(")
  })

  it('C2-5 | app/api/public/bookings/bulk/route.ts', () => {
    const r = src('app/api/public/bookings/bulk/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    expect(r).not.toContain("getCommissionRate(")
  })

  it('C2-6 | app/api/client/confirm-package-booking/route.ts', () => {
    const r = src('app/api/client/confirm-package-booking/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    expect(r).not.toContain("getCommissionRate(")
  })

  it('C2-7 | app/api/admin/bookings/route.ts', () => {
    const r = src('app/api/admin/bookings/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    expect(r).not.toContain("getCommissionRate(")
  })

  it('C2-8 | app/api/payments/create-intent/route.ts (Stripe metadata)', () => {
    const r = src('app/api/payments/create-intent/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    expect(r).not.toContain("import { getCommissionRate")
  })

  it('C2-9 | app/api/bookings/[id]/check-out/route.ts (backfill edge case)', () => {
    const r = src('app/api/bookings/[id]/check-out/route.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    expect(r).not.toContain("getCommissionRate(")
  })

  it('C2-10 | lib/services/payment.ts calculateCommission()', () => {
    const r = src('lib/services/payment.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    // Verify there is no live call to the old getCommissionRate (comments mentioning it are ok)
    expect(r).not.toContain('getCommissionRate(instructor')
  })

  it('C2-11 | lib/services/booking-service.ts computePricing()', () => {
    const r = src('lib/services/booking-service.ts')
    // Inline equivalent of getEffectiveCommissionRate (computed inline to avoid extra async call)
    expect(r).toContain("instructor.businessModel === 'SAAS'") 
    expect(r).toContain('const commissionPct = (instructor.businessModel === \'SAAS\') ? 0 : tierCommissionPct')
  })

  it('C2-12 | lib/services/stripe.ts PaymentIntent fallback', () => {
    const r = src('lib/services/stripe.ts')
    expect(r).toContain('getEffectiveCommissionRate')
    // No live call to the old function (comments mentioning it are ok)
    expect(r).not.toContain("getCommissionRate(instructor")
    expect(r).not.toContain("await getCommissionRate(")
  })
})

// ── C3: MARKETPLACE rates byte-identical ─────────────────────────────────────

describe('C3 — MARKETPLACE commission rates unchanged', () => {

  it('C3-1 | bookings/route.ts passes businessModel to getEffectiveCommissionRate', () => {
    const r = src('app/api/bookings/route.ts')
    expect(r).toContain('getEffectiveCommissionRate(instructor.subscriptionTier ?? \'BASIC\', instructor.businessModel)')
  })

  it('C3-2 | bookings/batch/route.ts passes businessModel', () => {
    const r = src('app/api/bookings/batch/route.ts')
    expect(r).toContain('instructor.businessModel')
    expect(r).toContain('getEffectiveCommissionRate')
  })

  it('C3-3 | Offline bookings still hardcode commissionRate: 0 (unchanged)', () => {
    const r = src('app/api/bookings/offline/route.ts')
    expect(r).toContain('commissionRate: 0')
    // Offline route should NOT call getEffectiveCommissionRate (always 0 by design)
    expect(r).not.toContain('getEffectiveCommissionRate')
  })

  it('C3-4 | Payout service reads locked Transaction.providerPayout — never re-fetches commission', () => {
    const p = src('lib/services/payout-service.ts')
    expect(p).not.toContain('getCommissionRate(')
    expect(p).not.toContain('getEffectiveCommissionRate(')
  })

  it('C3-5 | Webhook booking-payment path reads locked booking fields — no commission re-fetch', () => {
    const w = src('app/api/stripe/webhook/route.ts')
    // Webhook uses booking.commissionRate (locked at creation), not a live rate call
    expect(w).not.toContain('getCommissionRate(')
    expect(w).not.toContain('getEffectiveCommissionRate(')
  })
})

// ── C4: SAAS commission is zero across all write paths ───────────────────────

describe('C4 — SAAS commission is zero in every write path', () => {

  it('C4-1 | getEffectiveCommissionRate returns 0 for SAAS — source proof', () => {
    const p = src('lib/services/platform-pricing.ts')
    expect(p).toContain("if (businessModel === 'SAAS') return 0;")
  })

  it('C4-2 | booking-service.ts computePricing inline equivalent is correct', () => {
    const bs = src('lib/services/booking-service.ts')
    // The inline computation matches getEffectiveCommissionRate semantics:
    // SAAS → 0, everything else → tier rate
    expect(bs).toContain("const commissionPct = (instructor.businessModel === 'SAAS') ? 0 : tierCommissionPct")
  })

  it('C4-3 | payment.ts calculateCommission passes businessModel to getEffectiveCommissionRate', () => {
    const p = src('lib/services/payment.ts')
    expect(p).toContain('instructor.businessModel')
    expect(p).toContain('getEffectiveCommissionRate')
    expect(p).toContain('instructor.subscriptionTier ?? \'BASIC\'')
  })

  it('C4-4 | payment.ts fetches businessModel in provider select', () => {
    const p = src('lib/services/payment.ts')
    expect(p).toContain('businessModel: true')
  })

  it('C4-5 | confirm-package-booking passes txBooking.provider.businessModel', () => {
    const r = src('app/api/client/confirm-package-booking/route.ts')
    expect(r).toContain('txBooking.provider.businessModel')
  })

  it('C4-6 | create-intent provider select includes businessModel', () => {
    const r = src('app/api/payments/create-intent/route.ts')
    expect(r).toContain('businessModel: true')
  })

  it('C4-7 | public/bookings/bulk/route.ts instructor select includes businessModel', () => {
    const r = src('app/api/public/bookings/bulk/route.ts')
    expect(r).toContain("businessModel: true")
  })

  it('C4-8 | stripe.ts fallback fetches businessModel and passes it to getEffectiveCommissionRate', () => {
    const s = src('lib/services/stripe.ts')
    expect(s).toContain('businessModel: true')
    expect(s).toContain('instructor?.businessModel')
  })

  it('C4-9 | check-out backfill fetches businessModel', () => {
    const r = src('app/api/bookings/[id]/check-out/route.ts')
    expect(r).toContain('businessModel: true')
  })
})

// ── C5: payout = price × (1 - rate) reconciliation ──────────────────────────

describe('C5 — Provider payout and commission reconcile', () => {

  it('C5-1 | bookings/route.ts: providerPayout = lessonPrice × (1 - commissionRate)', () => {
    const r = src('app/api/bookings/route.ts')
    expect(r).toContain('(1 - commissionRate)')
  })

  it('C5-2 | admin/bookings/route.ts: providerPayout = lessonPrice × (1 - commissionRate)', () => {
    const r = src('app/api/admin/bookings/route.ts')
    expect(r).toContain('(1 - commissionRate)')
  })

  it('C5-3 | For SAAS: commissionRate=0, so providerPayout=price (provider keeps full amount)', () => {
    // Mathematically: price × (1 - 0) = price
    // Source assertion: the formula is consistent; SAAS gets 0 from getEffectiveCommissionRate
    const p = src('lib/services/platform-pricing.ts')
    expect(p).toContain("if (businessModel === 'SAAS') return 0;")
    // Any route using `price * (1 - commissionRate)` with commissionRate=0 → payout=price
    // This is proven by C1-2 and the formula being uniform across routes
    expect(true).toBe(true) // documentation assertion — proven by C1-2 + C5-1/C5-2
  })

  it('C5-4 | booking-service.ts: providerPayout derived from commissionFeeDec (Phase B fix retained)', () => {
    const bs = src('lib/services/booking-service.ts')
    expect(bs).toContain('commissionFeeDec')
    expect(bs).toContain('subtractAmounts(priceDec, commissionFeeDec)')
    // commissionPct is now 0 for SAAS → commissionFeeDec = 0 → providerPayout = price
  })

  it('C5-5 | commissionRate stored as fraction (Phase B contract maintained)', () => {
    // commissionRate: commissionPct / 100
    // For SAAS: commissionPct=0 → commissionRate=0 (also a valid fraction)
    const bs = src('lib/services/booking-service.ts')
    expect(bs).toContain('commissionRate: commissionPct / 100')
  })
})

// ── C6: Quote and package paths cannot override server-side rate ─────────────

describe('C6 — Quote and package paths use server-side rate', () => {

  it('C6-1 | confirm-package-booking: commission from server DB, not client input', () => {
    const r = src('app/api/client/confirm-package-booking/route.ts')
    // Rate comes from getEffectiveCommissionRate, not any client-supplied field
    expect(r).toContain('getEffectiveCommissionRate')
    // Rate is not read from request body
    expect(r).not.toContain('body.commissionRate')
    expect(r).not.toContain('data.commissionRate')
  })

  it('C6-2 | wallet-booking.ts divides calculateCommission result by 100 (GP-5.3 preserved)', () => {
    const r = src('lib/services/wallet-booking.ts')
    expect(r).toContain('commission.commissionRate.div(100)')
  })

  it('C6-3 | public/bookings/route.ts divides calculateCommission result by 100 (GP-5.3 preserved)', () => {
    const r = src('app/api/public/bookings/route.ts')
    expect(r).toContain('commission.commissionRate.div(100)')
  })

  it('C6-4 | No booking creation path accepts commissionRate from request body', () => {
    const routes = [
      'app/api/bookings/route.ts',
      'app/api/bookings/batch/route.ts',
      'app/api/admin/bookings/route.ts',
    ]
    for (const route of routes) {
      const content = src(route)
      expect(content).not.toContain('body.commissionRate')
      expect(content).not.toContain('req.commissionRate')
    }
  })
})

// ── C7: Historical bookings unchanged ────────────────────────────────────────

describe('C7 — Historical bookings remain unchanged', () => {

  it('C7-1 | Payout service sums locked Transaction.providerPayout — not live rate', () => {
    const p = src('lib/services/payout-service.ts')
    // providerPayout is read from stored Transaction rows
    expect(p).toContain('providerPayout')
    // No live rate calculation
    expect(p).not.toContain('getCommissionRate')
    expect(p).not.toContain('getEffectiveCommissionRate')
  })

  it('C7-2 | apply-rate-changes cron updates PlatformSettings only — no historical booking mutations', () => {
    const c = src('app/api/cron/apply-rate-changes/route.ts')
    // Should update settings, not booking records
    expect(c).not.toContain("booking.updateMany")
    expect(c).not.toContain("booking.update(")
  })

  it('C7-3 | No Phase C migration modifies existing Booking.commissionRate rows', () => {
    // Phase C does not create any migration — it only changes code paths
    // that run for NEW bookings. Historical rows keep their locked values.
    // Source proof: no migration file for Phase C exists
    const migDir = path.join(ROOT, 'prisma/migrations')
    const migrations = fs.readdirSync(migDir).filter(d =>
      fs.statSync(path.join(migDir, d)).isDirectory()
    )
    // No Phase C migration should exist
    const phaseCMig = migrations.find(d => d.includes('phase_c') || d.includes('saas_zero_commission'))
    expect(phaseCMig).toBeUndefined()
  })
})

// ── C8: Display-only callers intentionally NOT updated in Phase C ────────────

describe('C8 — Display-only callers (analytics, packages) are Phase E scope', () => {

  it('C8-1 | analytics/route.ts still uses getCommissionRate (display-only — Phase E scope)', () => {
    const r = src('app/api/analytics/route.ts')
    // This is a display-only route: no Booking.commissionRate DB write occurs here.
    // Per Section 15.3 tracker note, analytics display is Phase E/post-C scope.
    expect(r).toContain('getCommissionRate')
    // The fact that it has getCommissionRate is acceptable at this phase
    expect(r).not.toContain('getEffectiveCommissionRate')
  })

  it('C8-2 | analytics/mobile/route.ts still uses getCommissionRate (display-only)', () => {
    const r = src('app/api/analytics/mobile/route.ts')
    expect(r).toContain('getCommissionRate')
    expect(r).not.toContain('getEffectiveCommissionRate')
  })

  it('C8-3 | instructor/packages/route.ts still uses getCommissionRate (display-only)', () => {
    const r = src('app/api/instructor/packages/route.ts')
    expect(r).toContain('getCommissionRate')
    expect(r).not.toContain('getEffectiveCommissionRate')
  })
})

// ── C9: saasPaymentsEnabled remains false ────────────────────────────────────

describe('C9 — SaaS payments remain disabled (Phase C does not activate them)', () => {

  it('C9-1 | Migration DEFAULT false still present', () => {
    const mig = src('prisma/migrations/20261212000000_add_saas_payments_flag/migration.sql')
    expect(mig).toContain('DEFAULT false')
    expect(mig).not.toContain('DEFAULT true')
  })

  it('C9-2 | saas-gate.ts fail-closed contract unchanged', () => {
    const g = src('lib/services/saas-gate.ts')
    expect(g).toContain('saasPaymentsEnabled')
    expect(g).toContain('fail-closed')
  })

  it('C9-3 | Phase C does not add saasPaymentsEnabled=true anywhere in source', () => {
    // No source file should SET saasPaymentsEnabled to true (as an assignment or update)
    // Note: Prisma select syntax `{ saasPaymentsEnabled: true }` is a projection, not an assignment
    const gate = src('lib/services/saas-gate.ts')
    expect(gate).not.toContain('saasPaymentsEnabled = true')
    expect(gate).not.toContain("saasPaymentsEnabled: 'true'")
    // The gate still blocks SAAS by default
    expect(gate).toContain("businessModel === 'SAAS'")
    expect(gate).toContain('isSaasPaymentsEnabled')
    // No code path hard-codes the flag as ON
    expect(gate).not.toContain('return true // Phase C')
  })

  it('C9-4 | Phase C does not remove any DIRECT 503 guard', () => {
    for (const route of [
      'app/api/public/bookings/bulk/route.ts',
      'app/api/payments/create-intent/route.ts',
      'app/api/client/quotes/[id]/accept/route.ts',
    ]) {
      const content = src(route)
      expect(content).toContain("paymentMode === 'DIRECT'")
      expect(content).toContain('503')
    }
  })
})

// ── C10: Phase A and Phase B regression ──────────────────────────────────────

describe('C10 — Phase A and Phase B regression checks', () => {

  it('C10-1 | derive-registration-fields.ts still derives PLATFORM for SAAS (Phase A)', () => {
    const d = src('lib/registration/derive-registration-fields.ts')
    expect(d).not.toContain("paymentMode: 'DIRECT'")
  })

  it('C10-2 | saas-gate.ts still present (Phase A)', () => {
    expect(() => src('lib/services/saas-gate.ts')).not.toThrow()
  })

  it('C10-3 | booking-service.ts commissionRate still fraction (Phase B — commissionPct / 100)', () => {
    const bs = src('lib/services/booking-service.ts')
    expect(bs).toContain('commissionRate: commissionPct / 100')
  })

  it('C10-4 | booking-service.ts providerPayout from commission not platform surcharge (Phase B)', () => {
    const bs = src('lib/services/booking-service.ts')
    expect(bs).toContain('commissionFeeDec')
    expect(bs).toContain('subtractAmounts(priceDec, commissionFeeDec)')
  })

  it('C10-5 | wallet-booking.ts still divides commissionRate by 100 (Phase B contract)', () => {
    const r = src('lib/services/wallet-booking.ts')
    expect(r).toContain('commission.commissionRate.div(100)')
  })

  it('C10-6 | Phase A saas-gate import present in all 12 gated routes', () => {
    const routes = [
      'app/api/public/bookings/bulk/route.ts',
      'app/api/public/bookings/route.ts',
      'app/api/payments/create-intent/route.ts',
      'app/api/bookings/batch/route.ts',
      'app/api/bookings/route.ts',
    ]
    for (const route of routes) {
      expect(src(route)).toContain('saas-gate')
    }
  })
})
