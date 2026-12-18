import { describe, expect, it } from 'vitest'
import {
  resolveInitialIndustry,
  buildTradieSubmission,
} from '@/lib/registration/tradies-form'

/**
 * Component-level submission contract for the tradie registration form.
 *
 * The form's industry state initialises through resolveInitialIndustry and
 * every submit serialises through buildTradieSubmission, so these assertions
 * prove each of the four landing-page registration choices submits the correct
 * businessType — and that no path can smuggle a businessModel or attribution
 * field into the payload. This is the regression net for the preselection bug
 * where beauty/tax CTAs displayed selected but submitted plumber.
 */
const SUPPORTED = ['plumber', 'electrician', 'beauty', 'tax'] as const

function stateFor(industry: string, overrides: Record<string, unknown> = {}) {
  return {
    industry,
    structure: 'SOLE_TRADER',
    name: 'Alex Tradie',
    email: `${industry}@example.com`,
    phone: '0412345678',
    password: 'Sup3rSecret!',
    privacyAccepted: true,
    saasTermsAccepted: true,
    saasTermsPublished: true,
    ...overrides,
  }
}

describe('tradie registration form helpers', () => {
  it('validates the preselection parameter against the server allow-list only', () => {
    for (const industry of SUPPORTED) {
      expect(resolveInitialIndustry(industry)).toBe(industry)
    }
    expect(resolveInitialIndustry('driving')).toBe('plumber')
    expect(resolveInitialIndustry('cleaner')).toBe('plumber')
    expect(resolveInitialIndustry('builder')).toBe('plumber')
    expect(resolveInitialIndustry('')).toBe('plumber')
    expect(resolveInitialIndustry(null)).toBe('plumber')
    expect(resolveInitialIndustry(undefined)).toBe('plumber')
  })

  it('submits the correct businessType for each of the four landing choices', () => {
    for (const industry of SUPPORTED) {
      const payload = buildTradieSubmission(stateFor(industry)) as Record<string, unknown>
      expect(payload.businessType).toBe(industry)
      expect(payload.privacyAccepted).toBe(true)
    }
  })

  it('never emits businessModel, src, referer or attribution fields', () => {
    for (const industry of SUPPORTED) {
      const payload = buildTradieSubmission(stateFor(industry)) as Record<string, unknown>
      expect(Object.keys(payload)).not.toContain('businessModel')
      expect(Object.keys(payload)).not.toContain('src')
      expect(Object.keys(payload)).not.toContain('referer')
      expect(Object.keys(payload)).not.toContain('origin')
    }
  })

  it('normalises structure and omits SaaS acceptance unless published AND accepted', () => {
    const registered = buildTradieSubmission(stateFor('electrician', { structure: 'REGISTERED_BUSINESS' })) as Record<string, unknown>
    expect(registered.organisationType).toBe('REGISTERED_BUSINESS')

    const bogusStructure = buildTradieSubmission(stateFor('tax', { structure: 'BUSINESS' })) as Record<string, unknown>
    expect(bogusStructure.organisationType).toBe('SOLE_TRADER')

    const unpublished = buildTradieSubmission(stateFor('plumber', { saasTermsPublished: false })) as Record<string, unknown>
    expect(Object.keys(unpublished)).not.toContain('saasTermsAccepted')

    const unaccepted = buildTradieSubmission(stateFor('beauty', { saasTermsAccepted: false })) as Record<string, unknown>
    expect(Object.keys(unaccepted)).not.toContain('saasTermsAccepted')

    const accepted = buildTradieSubmission(stateFor('beauty')) as Record<string, unknown>
    expect(accepted.saasTermsAccepted).toBe(true)
  })

  it('an invalid in-state industry cannot reach the payload — allow-list re-validated at build time', () => {
    const payload = buildTradieSubmission(stateFor('handyman')) as Record<string, unknown>
    expect(payload.businessType).toBe('plumber')
    const driving = buildTradieSubmission(stateFor('driving')) as Record<string, unknown>
    expect(driving.businessType).toBe('plumber')
  })
})
