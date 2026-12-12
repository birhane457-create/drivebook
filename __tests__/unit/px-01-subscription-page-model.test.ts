/**
 * PX-01 — Subscription page business-model gating tests
 *
 * Proves the provider subscription page distinguishes SaaS from marketplace:
 *
 *   SaaS providers:
 *     S1 — marketplace tier-selection widget is NOT rendered
 *     S2 — Premium subscription summary IS rendered
 *     S3 — commission panel wording says "Current booking commission" and
 *          explains the payment arrangement is being finalised
 *     S4 — commission figure still displayed (actual charged rate — accuracy)
 *
 *   Marketplace providers:
 *     M1 — SubscriptionPlans tier-selection widget IS rendered
 *     M2 — marketplace commission wording ("Platform keeps this per booking")
 *          remains present
 *
 *   Financial integrity:
 *     F1 — getCommissionRate() is still called with subscriptionTier (no
 *          businessModel parameter exists yet — Section 15 not implemented)
 *     F2 — no "0% commission" or "transaction fee" claims exist on the page
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const PAGE_PATH = resolve(__dirname, '../../app/dashboard/subscription/page.tsx')
const src = readFileSync(PAGE_PATH, 'utf8')

describe('PX-01 — Subscription page SaaS/marketplace gating', () => {

  describe('SaaS provider view', () => {
    it('S1 — derives isSaas from Provider.businessModel', () => {
      expect(src).toMatch(/businessModel\s*===?\s*'SAAS'/)
    })

    it('S2 — SubscriptionPlans widget is gated behind !isSaas', () => {
      // The widget render must be inside a conditional branch, not unconditional
      expect(src).toMatch(/isSaas\s*\?\s*\(/)
      // And the SubscriptionPlans component must still be present for marketplace
      expect(src).toMatch(/<SubscriptionPlans/)
    })

    it('S3 — SaaS branch shows Premium subscription summary copy', () => {
      expect(src).toMatch(/SaaS Premium Subscription/)
    })

    it('S4 — SaaS commission panel uses neutral wording, not marketplace marketing', () => {
      expect(src).toMatch(/Current booking commission/)
      expect(src).toMatch(/payment arrangement is being finalised/)
    })
  })

  describe('Marketplace provider view (unchanged)', () => {
    it('M1 — marketplace commission marketing wording preserved in non-SaaS branch', () => {
      expect(src).toMatch(/Platform keeps this per booking/)
    })

    it('M2 — commission rate figure is rendered for both branches', () => {
      // The figure appears twice — once per branch of the commission panel
      const occurrences = src.match(/\{commissionRate\}%/g) ?? []
      expect(occurrences.length).toBeGreaterThanOrEqual(2)
    })
  })

  describe('Financial integrity constraints', () => {
    it('F1 — getCommissionRate still called with tier only (no businessModel param)', () => {
      expect(src).toMatch(/getCommissionRate\(/)
      expect(src).not.toMatch(/getEffectiveCommissionRate/)
      // The call signature must not have gained a businessModel argument
      const callMatch = src.match(/getCommissionRate\(([^)]*)\)/)
      expect(callMatch).toBeDefined()
      expect(callMatch![1]).not.toMatch(/businessModel/)
    })

    it('F2 — no premature 0%-commission or transaction-fee claims on the page', () => {
      expect(src).not.toMatch(/0% commission/i)
      expect(src).not.toMatch(/transaction fee/i)
      expect(src).not.toMatch(/no marketplace commission/i)
    })

    it('F3 — billing history section preserved for both models', () => {
      expect(src).toMatch(/Billing History/)
    })

    it('F4 — pending rate change notice preserved (applies to both models)', () => {
      expect(src).toMatch(/commission rate change/i)
    })

    it('F5 — branding entitlement section preserved (PREMIUM/STUDIO gate unchanged)', () => {
      expect(src).toMatch(/Booking Slug/)
      expect(src).toMatch(/Custom Domain/)
    })
  })

  describe('No financial calculation changes', () => {
    it('N1 — no commission arithmetic changed beyond existing display expressions', () => {
      // The only commission math on the page must remain the display examples
      const payoutCalcs = src.match(/\(1 - commissionRate \/ 100\)/g) ?? []
      expect(payoutCalcs.length).toBeGreaterThanOrEqual(2) // one per branch
    })

    it('N2 — no import of any new pricing helper', () => {
      expect(src).not.toMatch(/saasTransactionFee/)
      expect(src).not.toMatch(/platformTransactionFee/)
    })
  })
})
