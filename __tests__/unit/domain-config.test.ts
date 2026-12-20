import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import {
  resolveMarketingContext,
  SUPPORTED_INDUSTRY_SLUGS,
  COMING_SOON_INDUSTRY_SLUGS,
  INDUSTRY_MARKETING,
  COMING_SOON_INDUSTRY_COPY,
  isSupportedIndustrySlug,
  isComingSoonIndustrySlug,
  FEATURE_PAGE_META,
  MARKETPLACE_EXCLUSIVE_FEATURE_PATHS,
  SHARED_FEATURE_SLUGS,
} from '@/lib/marketing/domain-config'
import { isTradieAllowedPath } from '@/lib/utils/tradie-routing'

/**
 * Stage 2 — central marketing config unit tests.
 *
 * resolveMarketingContext takes a PlatformHostClass (never a raw client
 * string), so hostname forgery cannot influence audience selection.
 * Tests cover both audiences, all industry slugs, feature metadata keys,
 * exclusive feature paths, and registration URL separation.
 */
describe('resolveMarketingContext', () => {
  it('TRADIE_ROOT resolves the tradies audience', () => {
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    expect(ctx.audience).toBe('tradies')
    expect(ctx.canonicalOrigin).toBe('https://drivebook.au')
    expect(ctx.siteName).toBe('DriveBook for Tradies')
    expect(ctx.registerUrl).toContain('/register/tradies')
  })

  it('MARKETPLACE_ROOT resolves the marketplace audience', () => {
    const ctx = resolveMarketingContext('MARKETPLACE_ROOT')
    expect(ctx.audience).toBe('marketplace')
    // In test env NEXTAUTH_URL is localhost; accept that plus the production pattern
    expect(ctx.canonicalOrigin).toMatch(/drivebook\.com\.au|localhost/)
    expect(ctx.siteName).toBe('DriveBook')
    expect(ctx.registerUrl).not.toContain('tradies')
  })

  it('defensive fallback: CUSTOM, TRADIE_UNSUPPORTED and TRADIE_WWW all resolve marketplace', () => {
    for (const cls of ['CUSTOM', 'TRADIE_UNSUPPORTED', 'TRADIE_WWW'] as const) {
      const ctx = resolveMarketingContext(cls)
      expect(ctx.audience).toBe('marketplace')
    }
  })

  it('LOCALHOST and VERCEL resolve marketplace', () => {
    for (const cls of ['LOCALHOST', 'VERCEL'] as const) {
      const ctx = resolveMarketingContext(cls)
      expect(ctx.audience).toBe('marketplace')
    }
  })

  it('register URL is always on the marketplace canonical origin, never the tradie origin', () => {
    const tradiesCtx = resolveMarketingContext('TRADIE_ROOT')
    // registerUrl points at the marketplace domain (drivebook.com.au in prod,
    // localhost in test) — it must never be the tradie root itself
    expect(tradiesCtx.registerUrl).not.toMatch(/^https:\/\/drivebook\.au/)
    expect(tradiesCtx.registerUrl).toContain('/register/tradies')
  })

  it('tradie nav items link to relative paths the middleware allows, not to auth paths', () => {
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    for (const item of ctx.navItems) {
      // Nav items on the tradie host must not point at marketplace-exclusive
      // authenticated paths (/dashboard, /admin, /api/*)
      expect(item.href).not.toMatch(/^\/(dashboard|admin|api)/)
      // Every tradie nav destination must survive bare-host routing. The
      // Pricing item carries a fragment; fragments never reach routing, so
      // evaluate the path portion — '/' is served by the landing rewrite.
      const routable = item.href.replace(/#.*$/, '')
      if (routable === '/') continue
      expect(isTradieAllowedPath(routable)).toBe(true)
    }
  })

  it('tradie Features nav item has dropdown children for all eight capabilities', () => {
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    const features = ctx.navItems.find((i) => i.label === 'Features')
    expect(features).toBeDefined()
    expect(features!.href).toBe('/features')
    expect(features!.children).toBeDefined()
    const groups = features!.children!.groups
    expect(groups.length).toBe(2)
    expect(groups[0].heading).toBe('Manage your business')
    expect(groups[1].heading).toBe('Grow your business')
    const allChildHrefs = groups.flatMap(g => g.items.map(i => i.href))
    expect(allChildHrefs).toHaveLength(8)
    for (const slug of SHARED_FEATURE_SLUGS) {
      expect(allChildHrefs).toContain(`/features/${slug}`)
    }
    expect(features!.children!.overviewHref).toBe('/features')
    expect(features!.children!.overviewLabel).toBe('See all features')
  })

  it('all eight shared capability slugs have tradie copy for the overview page', () => {
    for (const slug of SHARED_FEATURE_SLUGS) {
      expect(FEATURE_PAGE_META[slug].tradies.title.length).toBeGreaterThan(0)
      expect(FEATURE_PAGE_META[slug].tradies.description.length).toBeGreaterThan(0)
    }
    expect(SHARED_FEATURE_SLUGS.length).toBe(8)
  })
})

describe('industry slugs', () => {
  it('four supported slugs have full INDUSTRY_MARKETING entries', () => {
    for (const slug of SUPPORTED_INDUSTRY_SLUGS) {
      expect(isSupportedIndustrySlug(slug)).toBe(true)
      const m = INDUSTRY_MARKETING[slug]
      expect(m.slug).toBe(slug)
      expect(m.headline.length).toBeGreaterThan(0)
      expect(m.bullets.length).toBeGreaterThanOrEqual(3)
      expect(m.registerQuery).toBe(slug)
    }
  })

  it('three coming-soon slugs have COMING_SOON_INDUSTRY_COPY but no registration path', () => {
    for (const slug of COMING_SOON_INDUSTRY_SLUGS) {
      expect(isComingSoonIndustrySlug(slug)).toBe(true)
      expect(isSupportedIndustrySlug(slug)).toBe(false)
      const c = COMING_SOON_INDUSTRY_COPY[slug]
      expect(c.name.length).toBeGreaterThan(0)
    }
  })

  it('driving is not supported or coming-soon — rejected pre-write', () => {
    expect(isSupportedIndustrySlug('driving')).toBe(false)
    expect(isComingSoonIndustrySlug('driving')).toBe(false)
  })

  it('unknown slugs return false for both helpers', () => {
    for (const slug of ['nonsense', '', 'builder-extra', 'PLUMBER']) {
      expect(isSupportedIndustrySlug(slug)).toBe(false)
      expect(isComingSoonIndustrySlug(slug)).toBe(false)
    }
  })
})

describe('feature page metadata', () => {
  it('every shared feature slug has distinct marketplace and tradie copy', () => {
    for (const [slug, meta] of Object.entries(FEATURE_PAGE_META)) {
      expect(meta.marketplace.title).not.toBe(meta.tradies.title)
      expect(meta.marketplace.title.length).toBeGreaterThan(0)
      expect(meta.tradies.title.length).toBeGreaterThan(0)
    }
  })

  it('exclusive feature paths list includes student-progress and multi-instructor', () => {
    expect(MARKETPLACE_EXCLUSIVE_FEATURE_PATHS).toContain('/features/student-progress')
    expect(MARKETPLACE_EXCLUSIVE_FEATURE_PATHS).toContain('/features/multi-instructor')
  })
})
