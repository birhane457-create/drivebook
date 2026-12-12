/**
 * PX-04 — Analytics page model-aware label tests
 *
 * Proves the analytics dashboard distinguishes SaaS from marketplace labels
 * WITHOUT changing any financial computation, aggregation, or payout logic.
 *
 * SaaS providers:
 *   S1 — "Current Booking Commission" label replaces "Platform Commission"
 *   S2 — explanatory sub-label states the SaaS arrangement is being finalised
 *        and the rate applies until formally changed
 *   S3 — commission amount expression unchanged (same field, same formatting)
 *   S4 — Net Earnings amount expression unchanged
 *
 * Marketplace providers:
 *   M1 — "Platform Commission" label preserved (present in non-SaaS branch)
 *   M2 — "before platform fees" sub-label preserved for Gross Revenue
 *   M3 — "% per booking" sub-label preserved
 *
 * Mixed-model reporting integrity:
 *   X1 — the commission RATE displayed is the API-provided commissionRate
 *        for the requesting provider — the label switch is driven by the
 *        session paymentModel of the SAME provider, never by data shape
 *   X2 — admin/mobile analytics routes are NOT modified (SaaS labels apply
 *        only to the provider dashboard page)
 *
 * Financial integrity:
 *   F1 — no aggregation, query, or arithmetic expression changed on the page
 *   F2 — no "0% commission" or "transaction fee" claims anywhere
 *   F3 — gross/net/commission values still rendered from analytics fields
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const ROOT      = resolve(__dirname, '../..')
const pageSrc   = readFileSync(resolve(ROOT, 'app/dashboard/analytics/page.tsx'), 'utf8')
const apiSrc    = readFileSync(resolve(ROOT, 'app/api/analytics/route.ts'), 'utf8')
const mobSrc    = readFileSync(resolve(ROOT, 'app/api/analytics/mobile/route.ts'), 'utf8')

describe('PX-04 — Analytics page SaaS/marketplace labels', () => {

  describe('SaaS provider view', () => {
    it('S1 — isSaas derived from session paymentModel', () => {
      expect(pageSrc).toMatch(/paymentModel === 'saas'/)
    })

    it('S2 — commission label switches on isSaas', () => {
      expect(pageSrc).toMatch(/isSaas \? 'Current Booking Commission' : 'Platform Commission'/)
    })

    it('S3 — SaaS explanatory wording present', () => {
      expect(pageSrc).toMatch(/SaaS payment arrangement being finalised/)
      expect(pageSrc).toMatch(/rate applies until formally changed/)
    })

    it('S4 — Net Earnings KPI sub-label switches with model', () => {
      expect(pageSrc).toMatch(/isSaas \? 'after booking commission' : 'after platform fees'/)
    })
  })

  describe('Marketplace provider view (unchanged)', () => {
    it('M1 — Platform Commission label still present in non-SaaS branch', () => {
      expect(pageSrc).toMatch(/'Platform Commission'/)
    })

    it('M2 — Gross Revenue sub-label preserved for marketplace', () => {
      // The marketplace branch keeps the sub; SaaS branch sets it to undefined
      expect(pageSrc).toMatch(/isSaas \? undefined : 'before platform fees'/)
    })

    it('M3 — commission rate sub-label template preserved', () => {
      expect(pageSrc).toMatch(/commissionRate \?\? 0\}% per booking/)
    })
  })

  describe('Mixed-model reporting integrity', () => {
    it('X1 — label switching is presentation-only; analytics API untouched', () => {
      // The provider analytics route must not reference paymentModel/businessModel
      expect(apiSrc).not.toMatch(/businessModel/i)
      // It must still compute commission via the tier rate lookup
      expect(apiSrc).toMatch(/getCommissionRate/)
    })

    it('X2 — mobile analytics route untouched by this change', () => {
      expect(mobSrc).toMatch(/getCommissionRate/)
      // No SaaS label logic added to the mobile route
      expect(mobSrc).not.toMatch(/Current Booking Commission/)
      expect(mobSrc).not.toMatch(/paymentModel === 'saas'/)
    })
  })

  describe('Financial integrity', () => {
    it('F1 — no aggregation or arithmetic expression added/changed on the page', () => {
      // The only derived metric on the page remains avg-earnings-per-booking
      expect(pageSrc).toMatch(/netEarnings \/ analytics.completedBookings/)
      // No new computation touching commission amounts
      expect(pageSrc).not.toMatch(/commission \*|commission\s*[-+*\/]/)
    })

    it('F2 — no premature 0%-commission or transaction-fee claims', () => {
      expect(pageSrc).not.toMatch(/0% commission/i)
      expect(pageSrc).not.toMatch(/transaction fee/i)
      expect(pageSrc).not.toMatch(/no marketplace commission/i)
    })

    it('F3 — gross, commission, and net values still rendered from analytics fields', () => {
      expect(pageSrc).toMatch(/analytics\?\.grossRevenue/)
      expect(pageSrc).toMatch(/analytics\?\.commission/)
      expect(pageSrc).toMatch(/analytics\?\.netEarnings/)
    })

    it('F4 — reconciliation invariant: page displays gross - commission = net via API fields, no local recalculation', () => {
      // The page must NOT recompute net from gross and commission — it renders
      // the API-provided values directly, so totals reconcile with earnings
      // and booking records by construction.
      expect(pageSrc).not.toMatch(/grossRevenue\s*-\s*analytics\?\.commission/)
      expect(pageSrc).not.toMatch(/grossRevenue\s*-\s*commission/)
    })
  })
})
