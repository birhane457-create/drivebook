/**
 * PX-05 — Payout settings model-aware presentation tests
 *
 * Proves the payout settings page presents accurate, model-specific wording
 * WITHOUT changing onboarding, payout processing, or any DIRECT safeguards.
 *
 * SaaS providers:
 *   S1 — explanatory banner states payments run through DriveBook's payment
 *        infrastructure and payouts go to the connected Stripe account
 *   S2 — banner states the arrangement is temporary and DIRECT is not yet
 *        available
 *   S3 — banner confirms onboarding/account status below apply as shown
 *   S4 — connected-account success wording attributes earnings to bookings
 *        processed through DriveBook (does not imply direct customer charges)
 *
 * Marketplace providers:
 *   M1 — original connected-account success wording preserved verbatim
 *   M2 — no banner rendered for non-SaaS (gated on isSaas)
 *
 * Functional integrity:
 *   F1 — payout method options unchanged (stripe_connect / bank_transfer / manual)
 *   F2 — save handler, settings POST, and ABN verification flow untouched
 *   F3 — Stripe onboarding connect/status endpoints untouched
 *   F4 — schedule claims remain implementation-backed (Tuesday 2AM, 48h buffer)
 *
 * DIRECT safeguards:
 *   D1 — no DIRECT enablement or 503-guard removal on this page
 *   D2 — no promise of direct customer payments via provider's own Stripe account
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const ROOT     = resolve(__dirname, '../..')
const pageSrc  = readFileSync(resolve(ROOT, 'app/dashboard/settings/payout/page.tsx'), 'utf8')
const cronSrc  = readFileSync(resolve(ROOT, 'vercel.json'), 'utf8')
const paySrc   = readFileSync(resolve(ROOT, 'lib/services/payout-service.ts'), 'utf8')

describe('PX-05 — Payout settings SaaS/marketplace presentation', () => {

  describe('SaaS provider view', () => {
    it('S1 — isSaas derived from session paymentModel', () => {
      expect(pageSrc).toMatch(/paymentModel === 'saas'/)
    })

    it('S2 — banner explains DriveBook PLATFORM payment infrastructure + Stripe payout', () => {
      expect(pageSrc).toMatch(/DriveBook&apos;s payment infrastructure/)
      expect(pageSrc).toMatch(/paid out to this connected Stripe account/)
    })

    it('S3 — banner states DIRECT is not yet available and arrangement is temporary', () => {
      expect(pageSrc).toMatch(/direct payment arrangement for SaaS accounts is not yet available/)
      expect(pageSrc).toMatch(/This setup is temporary/)
    })

    it('S4 — banner confirms onboarding/status shown below apply as-is', () => {
      expect(pageSrc).toMatch(/apply exactly as shown/)
    })

    it('S5 — connected-account success wording is model-aware', () => {
      // SaaS branch attributes earnings to DriveBook-processed bookings
      expect(pageSrc).toMatch(/bookings processed through DriveBook/)
      // Marketplace branch keeps the original phrasing
      expect(pageSrc).toMatch(/Your earnings are paid automatically every Tuesday/)
    })
  })

  describe('Marketplace provider view (unchanged)', () => {
    it('M1 — payout method option set unchanged', () => {
      expect(pageSrc).toMatch(/'stripe_connect', label: 'Stripe Connect \(Recommended\)'/)
      expect(pageSrc).toMatch(/'bank_transfer', label: 'Bank Transfer \(EFT\)'/)
      expect(pageSrc).toMatch(/'manual', label: 'Manual \/ Cheque'/)
    })

    it('M2 — banner and wording changes are gated on isSaas', () => {
      expect(pageSrc).toMatch(/\{isSaas && \(/)
      expect(pageSrc).toMatch(/isSaas\s*\?/)
    })
  })

  describe('Functional integrity', () => {
    it('F1 — save handler and settings POST unchanged', () => {
      expect(pageSrc).toMatch(/async function handleSave/)
      expect(pageSrc).toMatch(/\/api\/instructor\/payout-settings'/)
    })

    it('F2 — Stripe connect + status endpoints unchanged', () => {
      expect(pageSrc).toMatch(/\/api\/instructor\/stripe-connect\/status/)
    })

    it('F3 — ABN verification flow preserved', () => {
      expect(pageSrc).toMatch(/isValidABNFormat/)
      expect(pageSrc).toMatch(/abnDebounceRef/)
    })

    it('F4 — schedule claims remain implementation-backed', () => {
      // Page claims Tuesday 2:00 AM — cron runs Mon 18:00 UTC = Tue 02:00 AWST
      expect(cronSrc).toMatch(/weekly-payouts/)
      expect(cronSrc).toMatch(/"0 18 \* \* 1"/)
      expect(pageSrc).toMatch(/every Tuesday at 2:00 AM/)
      // Page claims 48h completion buffer — service computes lateCancellationWindowHours × 2
      expect(paySrc).toMatch(/getPayoutBufferHours/)
      expect(pageSrc).toMatch(/48 hours before the payout run/)
    })
  })

  describe('DIRECT safeguards intact', () => {
    it('D1 — no DIRECT enablement or guard removal in this page', () => {
      expect(pageSrc).not.toMatch(/paymentMode\s*=\s*'DIRECT'/)
      expect(pageSrc).not.toMatch(/direct charge/i)
      expect(pageSrc).not.toMatch(/fees_collector/)
    })

    it('D2 — no claim that customers pay the provider&apos;s own Stripe account directly', () => {
      expect(pageSrc).not.toMatch(/customers pay (you|your) directly/i)
      expect(pageSrc).not.toMatch(/directly into your (own )?Stripe account/i)
    })

    it('D3 — no transaction-fee or 0%-commission claims introduced', () => {
      expect(pageSrc).not.toMatch(/0% commission/i)
      expect(pageSrc).not.toMatch(/transaction fee/i)
    })
  })
})
