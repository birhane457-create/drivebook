import { describe, expect, it } from 'vitest'
import { buildFeatureMetadata, buildIndustryMetadata } from '@/lib/marketing/feature-metadata'
import { resolveMarketingContext, INDUSTRY_MARKETING } from '@/lib/marketing/domain-config'

/**
 * Stage 2 — host-aware metadata builder tests.
 *
 * Verifies that marketplace output preserves each page's exact published
 * title/description/canonical, tradie output diverges with audience-specific
 * copy, and no cross-domain URL leaks into either output.
 */
describe('buildFeatureMetadata', () => {
  const meta = {
    marketplace: {
      title: 'AI Phone Receptionist for Driving Schools',
      description: 'Marketplace description.',
      ogTitle: 'AI Receptionist | DriveBook',
      ogDescription: 'Marketplace OG.',
    },
    tradies: {
      title: 'AI Phone Receptionist for Trade Businesses',
      description: 'Tradies description.',
      ogTitle: 'AI Receptionist for Tradies | DriveBook',
      ogDescription: 'Tradies OG.',
    },
  }

  it('marketplace output uses marketplace copy and canonical under the marketplace origin', () => {
    const ctx = resolveMarketingContext('MARKETPLACE_ROOT')
    const result = buildFeatureMetadata(ctx, '/features/ai-receptionist', meta)
    expect(result.title).toBe(meta.marketplace.title)
    expect(result.description).toBe(meta.marketplace.description)
    // canonical must NOT be under the tradie root
    expect(String(result.alternates?.canonical)).not.toMatch(/^https:\/\/drivebook\.au/)
  })

  it('tradie output uses tradie copy and canonical under the tradie origin', () => {
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    const result = buildFeatureMetadata(ctx, '/features/ai-receptionist', meta)
    expect(result.title).toBe(meta.tradies.title)
    expect(result.description).toBe(meta.tradies.description)
    expect(String(result.alternates?.canonical)).toMatch(/^https:\/\/drivebook\.au/)
  })

  it('no cross-domain canonical leakage: tradie canonical never contains marketplace origin', () => {
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    const result = buildFeatureMetadata(ctx, '/features/payments', meta)
    expect(String(result.alternates?.canonical)).toMatch(/^https:\/\/drivebook\.au/)
  })
})

describe('buildIndustryMetadata', () => {
  it('generates correct tradie canonical for each supported industry', () => {
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    for (const [slug, industry] of Object.entries(INDUSTRY_MARKETING)) {
      const result = buildIndustryMetadata(ctx, slug, industry)
      expect(String(result.alternates?.canonical)).toBe(`https://drivebook.au/industries/${slug}`)
      // title must mention either the slug or the industry name word
      const lowerTitle = (result.title as string).toLowerCase()
      const name = industry.name.toLowerCase().split(' ')[0]
      expect(lowerTitle).toContain(name)
    }
  })

  it('generates correct marketplace canonical for each supported industry', () => {
    const ctx = resolveMarketingContext('MARKETPLACE_ROOT')
    for (const [slug] of Object.entries(INDUSTRY_MARKETING)) {
      const result = buildIndustryMetadata(ctx, slug, INDUSTRY_MARKETING[slug])
      // canonical must NOT be the tradie root
      expect(String(result.alternates?.canonical)).not.toMatch(/^https:\/\/drivebook\.au\//)
    }
  })

  it('tradie and marketplace industry titles are distinct', () => {
    const tradieCtx  = resolveMarketingContext('TRADIE_ROOT')
    const mktCtx     = resolveMarketingContext('MARKETPLACE_ROOT')
    for (const [slug, industry] of Object.entries(INDUSTRY_MARKETING)) {
      const tradies     = buildIndustryMetadata(tradieCtx, slug, industry)
      const marketplace = buildIndustryMetadata(mktCtx, slug, industry)
      expect(tradies.title).not.toBe(marketplace.title)
    }
  })
})
