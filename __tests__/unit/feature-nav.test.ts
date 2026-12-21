import { describe, expect, it } from 'vitest'
import { resolveMarketingContext, MARKETPLACE_EXCLUSIVE_FEATURE_PATHS } from '@/lib/marketing/domain-config'

/**
 * Navigation audience-split tests.
 *
 * FeatureNav resolves its audience from the server-side request host via
 * currentMarketingContext(), so client-supplied hostname values cannot
 * influence the rendered navigation. These tests assert the MARKETING CONTEXT
 * data that FeatureNav consumes — nav items, CTA destinations, labels and
 * cross-domain link correctness — for both audiences.
 *
 * Additionally, marketplace regression parity is proven by asserting that the
 * marketplace context produces the same nav items and CTA endpoint that the
 * Stage 1 baseline feature pages used inline, and that the marketplace-specific
 * content strings survive in the page source files.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const FEATURE_PAGES = [
  'ai-receptionist',
  'online-booking',
  'payments',
  'custom-domain',
  'analytics',
  'calendar',
  'client-management',
  'marketing',
] as const

const MARKETPLACE_EXCLUSIVE_PAGES = [
  'student-progress',
  'multi-instructor',
] as const

describe('FeatureNav audience split — marketplace context', () => {
  const ctx = resolveMarketingContext('MARKETPLACE_ROOT')

  it('nav items match Stage 1 baseline inline SiteHeader links', () => {
    expect(ctx.navItems).toEqual([
      { label: 'For Instructors', href: '/for-instructors' },
      { label: 'Platform', href: '/platform' },
      { label: 'Blog', href: '/blog' },
    ])
  })

  it('primary CTA points to /teach-with-drivebook (Stage 1 baseline)', () => {
    expect(ctx.primaryCta.href).toBe('/teach-with-drivebook')
    expect(ctx.primaryCta.label).toBe('Start Free Trial')
  })

  it('registerUrl does not contain tradies path', () => {
    expect(ctx.registerUrl).not.toContain('tradies')
  })
})

describe('FeatureNav audience split — tradie context', () => {
  const ctx = resolveMarketingContext('TRADIE_ROOT')

  it('nav items are tradie-specific, not marketplace', () => {
    const labels = ctx.navItems.map((n) => n.label)
    expect(labels).toContain('Features')
    expect(labels).toContain('Industries')
    expect(labels).toContain('Pricing')
    expect(labels).not.toContain('For Instructors')
    expect(labels).not.toContain('Platform')
    expect(labels).not.toContain('Blog')
  })

  it('Features nav item points at the /features overview route, not one capability', () => {
    const features = ctx.navItems.find((n) => n.label === 'Features')
    expect(features?.href).toBe('/features')
  })

  it('primary CTA is Register your trade business', () => {
    expect(ctx.primaryCta.label).toBe('Register your trade business')
  })

  it('register CTA points to the canonical marketplace endpoint, not the tradie host', () => {
    expect(ctx.registerUrl).toContain('/register/tradies')
    expect(ctx.registerUrl).not.toMatch(/^https:\/\/drivebook\.au/)
  })

  it('contactUrl points to the marketplace domain', () => {
    expect(ctx.contactUrl).not.toMatch(/^https:\/\/drivebook\.au/)
  })
})

describe('navigation labels — audience separation', () => {
  const marketplaceCtx = resolveMarketingContext('MARKETPLACE_ROOT')
  const tradieCtx = resolveMarketingContext('TRADIE_ROOT')
  const marketplaceLabels = marketplaceCtx.navItems.map((n) => n.label)
  const tradieLabels = tradieCtx.navItems.map((n) => n.label)

  it('no marketplace label appears in the tradie nav', () => {
    for (const label of marketplaceLabels) {
      expect(tradieLabels).not.toContain(label)
    }
  })

  it('no tradie label appears in the marketplace nav', () => {
    for (const label of tradieLabels) {
      expect(marketplaceLabels).not.toContain(label)
    }
  })
})

describe('FeatureNav consumes the central marketing config — no duplicated nav arrays', () => {
  const root = process.cwd()

  it('FeatureNav derives items and CTA from ctx.navItems and ctx.primaryCta', () => {
    const src = readFileSync(join(root, 'components', 'marketing', 'FeatureNav.tsx'), 'utf-8')
    expect(src).toContain('ctx.navItems')
    expect(src).toContain('ctx.primaryCta')
  })

  it('FeatureNav defines no hardcoded audience nav labels or CTA destinations', () => {
    const src = readFileSync(join(root, 'components', 'marketing', 'FeatureNav.tsx'), 'utf-8')
    expect(src).not.toContain("label: 'For Instructors'")
    expect(src).not.toContain("label: 'Features'")
    expect(src).not.toContain("'/teach-with-drivebook'")
    expect(src).not.toContain("'/features/ai-receptionist'")
  })

  it('MarketingHeader likewise consumes ctx.navItems and ctx.primaryCta', () => {
    const src = readFileSync(join(root, 'components', 'marketing', 'MarketingChrome.tsx'), 'utf-8')
    expect(src).toContain('ctx.navItems')
    expect(src).toContain('ctx.primaryCta')
    expect(src).not.toContain("label: 'For Instructors'")
  })
  it('FeatureNav uses DesktopDropdown for items with children', () => {
    const src = readFileSync(join(root, 'components', 'marketing', 'FeatureNav.tsx'), 'utf-8')
    expect(src).toContain('DesktopDropdown')
    expect(src).toContain('item.children')
  })

  it('MarketingHeader also uses DesktopDropdown (shared rendering path)', () => {
    const src = readFileSync(join(root, 'components', 'marketing', 'MarketingChrome.tsx'), 'utf-8')
    expect(src).toContain('DesktopDropdown')
    expect(src).toContain('item.children')
  })
})

describe('feature pages use FeatureNav, not PublicNav or inline SiteHeader', () => {
  const root = process.cwd()

  it('all shared feature pages import FeatureNav', () => {
    for (const page of FEATURE_PAGES) {
      const src = readFileSync(join(root, 'app', 'features', page, 'page.tsx'), 'utf-8')
      expect(src).toContain("FeatureNav")
      expect(src).not.toContain('PublicNav')
      expect(src).not.toContain('function SiteHeader')
      expect(src).not.toContain('function SiteFooter')
    }
  })

  it('marketplace-exclusive pages also use FeatureNav', () => {
    for (const page of MARKETPLACE_EXCLUSIVE_PAGES) {
      const src = readFileSync(join(root, 'app', 'features', page, 'page.tsx'), 'utf-8')
      expect(src).toContain('FeatureNav')
      expect(src).not.toContain('PublicNav')
    }
  })
})

describe('marketplace regression parity — content preserved from Stage 1 baseline', () => {
  const root = process.cwd()

  it('all shared feature pages contain the audience branch', () => {
    for (const page of FEATURE_PAGES) {
      const src = readFileSync(join(root, 'app', 'features', page, 'page.tsx'), 'utf-8')
      expect(src).toContain("ctx.audience === 'tradies'")
    }
  })

  it('marketplace-exclusive pages contain the notFound guard and marketplace content', () => {
    for (const page of MARKETPLACE_EXCLUSIVE_PAGES) {
      const src = readFileSync(join(root, 'app', 'features', page, 'page.tsx'), 'utf-8')
      expect(src).toContain('notFound()')
      expect(src).toContain("ctx.audience === 'tradies'")
    }
  })

  it('AI Receptionist marketplace path preserves Stage 1 driving-school copy', () => {
    const src = readFileSync(join(root, 'app', 'features', 'ai-receptionist', 'page.tsx'), 'utf-8')
    expect(src).toContain('Driving School')
    expect(src).toContain('students who prefer Arabic')
    expect(src).toContain('teach-with-drivebook')
  })

  it('AI Receptionist metadata title is preserved in the marketing config', () => {
    const configSrc = readFileSync(join(root, 'lib', 'marketing', 'domain-config.ts'), 'utf-8')
    expect(configSrc).toContain('AI Phone Receptionist for Driving Schools')
  })

  it('Online Booking marketplace path preserves Stage 1 lesson copy', () => {
    const src = readFileSync(join(root, 'app', 'features', 'online-booking', 'page.tsx'), 'utf-8')
    expect(src).toContain('Driving Instructors')
    expect(src).toContain('Student finds your page')
    expect(src).toContain('lesson')
  })

  it('Payments marketplace path preserves Stage 1 wallet/payout copy', () => {
    const src = readFileSync(join(root, 'app', 'features', 'payments', 'page.tsx'), 'utf-8')
    expect(src).toContain('Get Paid Automatically')
    expect(src).toContain('Student wallet')
    expect(src).toContain('weekly payout')
  })

  it('Custom Domain marketplace path preserves Stage 1 driving-school domain copy', () => {
    const src = readFileSync(join(root, 'app', 'features', 'custom-domain', 'page.tsx'), 'utf-8')
    expect(src).toContain('perthdriving.com.au')
    expect(src).toContain('Driving School')
  })

  it('Student Progress page contains Stage 1 PDA/lesson tracking copy', () => {
    const src = readFileSync(join(root, 'app', 'features', 'student-progress', 'page.tsx'), 'utf-8')
    expect(src).toContain('PDA')
    expect(src).toContain('lesson')
    expect(src).toContain('Student Progress')
  })

  it('Multi Instructor page contains Stage 1 school management copy', () => {
    const src = readFileSync(join(root, 'app', 'features', 'multi-instructor', 'page.tsx'), 'utf-8')
    expect(src).toContain('driving school')
    expect(src).toContain('Multi-Instructor')
    expect(src).toContain('STUDIO')
  })

  it('tradie paths contain service-business copy, not driving-school copy', () => {
    const aiSrc = readFileSync(join(root, 'app', 'features', 'ai-receptionist', 'page.tsx'), 'utf-8')
    expect(aiSrc).toContain('Trade Business')
    expect(aiSrc).toContain('job request')
    expect(aiSrc).toContain('callback')

    const obSrc = readFileSync(join(root, 'app', 'features', 'online-booking', 'page.tsx'), 'utf-8')
    expect(obSrc).toContain('Customer finds your page')
    expect(obSrc).toContain('quote')

    const paySrc = readFileSync(join(root, 'app', 'features', 'payments', 'page.tsx'), 'utf-8')
    expect(paySrc).toContain('Quotes, Receipts')
    expect(paySrc).toContain('Quote generation')
  })
})

describe('industry page audience restriction', () => {
  const root = process.cwd()

  it('industry page redirects marketplace audience to tradie canonical URL', () => {
    const src = readFileSync(join(root, 'app', 'industries', '[industry]', 'page.tsx'), 'utf-8')
    expect(src).toContain("ctx.audience !== 'tradies'")
    expect(src).toContain('redirect')
    expect(src).toContain('https://drivebook.au/industries/')
  })

  it('industry page still calls notFound for unknown slugs', () => {
    const src = readFileSync(join(root, 'app', 'industries', '[industry]', 'page.tsx'), 'utf-8')
    expect(src).toContain('notFound()')
  })
})

describe('no mojibake in changed files', () => {
  const root = process.cwd()
  const allPages = [...FEATURE_PAGES, ...MARKETPLACE_EXCLUSIVE_PAGES]

  it('no Windows-1252 mojibake sequences in any feature page source', () => {
    for (const page of allPages) {
      const src = readFileSync(join(root, 'app', 'features', page, 'page.tsx'), 'utf-8')
      // Check for UTF-8 encoding artifacts that indicate double-encoding
      expect(src).not.toMatch(/\u00c3\u00a2|\u00e2\u20ac|\u00c2\u00a9/)
    }
  })

  it('no mojibake in FeatureNav component', () => {
    const src = readFileSync(join(root, 'components', 'marketing', 'FeatureNav.tsx'), 'utf-8')
    expect(src).not.toMatch(/\u00c3\u00a2|\u00e2\u20ac|\u00c2\u00a9/)
  })

  it('no mojibake in industry page', () => {
    const src = readFileSync(join(root, 'app', 'industries', '[industry]', 'page.tsx'), 'utf-8')
    expect(src).not.toMatch(/\u00c3\u00a2|\u00e2\u20ac|\u00c2\u00a9/)
  })
})
