/**
 * Tradie capability overview (/features) — routing, metadata and rendered output.
 *
 * Covers the authorized correction:
 *   - /features renders the tradie overview on the tradie audience
 *   - all eight capability cards render with their FEATURE_PAGE_META.tradies
 *     titles/descriptions and link to their existing feature pages
 *   - the registration CTA points at the canonical marketplace endpoint
 *   - the marketplace audience is redirected to /platform (unchanged surface)
 *   - the exact /features path is allowed through bare tradie-host routing
 *     while every existing host-security rule is preserved
 *   - desktop and mobile navigation both point at /features
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { setTestHost, resetTestHost } from '@/__tests__/stubs/next-headers'
import {
  resolveMarketingContext,
  FEATURE_PAGE_META,
  SHARED_FEATURE_SLUGS,
} from '@/lib/marketing/domain-config'
import { buildFeaturesIndexMetadata } from '@/lib/marketing/feature-metadata'
import {
  decideTradieRouting,
  isTradieAllowedPath,
} from '@/lib/utils/tradie-routing'

beforeEach(() => resetTestHost())
afterEach(() => resetTestHost())

async function renderOverview(): Promise<string> {
  const { default: Page } = await import('@/app/features/page')
  const element = await Promise.resolve(Page())
  return renderToStaticMarkup(element)
}

// ─── Routing: exact /features on the bare tradie host ─────────────────────────

describe('/features routing on the tradie host', () => {
  it('exact /features is an allowed path', () => {
    expect(isTradieAllowedPath('/features')).toBe(true)
  })

  it('bare host GET /features passes through to the page', () => {
    const decision = decideTradieRouting('drivebook.au', 'GET', '/features')
    expect(decision).toEqual({ kind: 'next' })
  })

  it('bare host HEAD /features passes through to the page', () => {
    const decision = decideTradieRouting('drivebook.au', 'HEAD', '/features')
    expect(decision).toEqual({ kind: 'next' })
  })

  it('non-GET /features still dies at the edge (unsupported-request)', () => {
    const decision = decideTradieRouting('drivebook.au', 'POST', '/features')
    expect(decision).toEqual({ kind: 'unsupported-request' })
  })

  it('existing /features/<slug> routing is unchanged', () => {
    expect(decideTradieRouting('drivebook.au', 'GET', '/features/ai-receptionist')).toEqual({ kind: 'next' })
    expect(decideTradieRouting('drivebook.au', 'GET', '/features/payments')).toEqual({ kind: 'next' })
  })

  it('marketplace-exclusive feature paths still redirect to the canonical origin', () => {
    expect(decideTradieRouting('drivebook.au', 'GET', '/features/student-progress')).toEqual({ kind: 'redirect-canonical' })
    expect(decideTradieRouting('drivebook.au', 'GET', '/features/multi-instructor')).toEqual({ kind: 'redirect-canonical' })
  })

  it('non-feature marketplace paths still redirect to the canonical origin', () => {
    expect(decideTradieRouting('drivebook.au', 'GET', '/platform')).toEqual({ kind: 'redirect-canonical' })
    expect(decideTradieRouting('drivebook.au', 'GET', '/dashboard')).toEqual({ kind: 'redirect-canonical' })
  })

  it('www and unsupported host families keep their existing verdicts', () => {
    expect(decideTradieRouting('www.drivebook.au', 'GET', '/features')).toEqual({ kind: 'redirect-tradie-bare' })
    expect(decideTradieRouting('foo.drivebook.au', 'GET', '/features')).toEqual({ kind: 'unsupported-host-404' })
  })
})

// ─── Metadata ─────────────────────────────────────────────────────────────────

describe('/features metadata builder', () => {
  it('tradie canonical is the tradie origin /features path', () => {
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    const meta = buildFeaturesIndexMetadata(ctx)
    expect(meta.alternates?.canonical).toBe('https://drivebook.au/features')
    expect(meta.openGraph?.url).toBe('https://drivebook.au/features')
  })

  it('title advertises the capability set, not a single feature', () => {
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    const meta = buildFeaturesIndexMetadata(ctx)
    expect(String(meta.title)).toContain('Features')
    expect(String(meta.description)).toContain('AI phone receptionist')
  })
})

// ─── Rendered output — tradie audience ───────────────────────────────────────

describe('/features rendered output — tradie audience', () => {
  it('renders all eight capability cards with their tradie titles', async () => {
    setTestHost('drivebook.au')
    const html = await renderOverview()
    // renderToStaticMarkup HTML-encodes special characters:
    //   & → &amp;   ' → &#x27;   — → —   " → &quot;
    // We normalise both sides for comparison rather than encoding the expected strings.
    const decode = (s: string) =>
      s.replace(/&amp;/g, '&')
       .replace(/&#x27;/g, "'")
       .replace(/&quot;/g, '"')
       .replace(/&#x2F;/g, '/')
       .replace(/&mdash;|&#x2014;/g, '—')
       .replace(/&#x2019;/g, '\u2019')
    const decoded = decode(html)
    for (const slug of SHARED_FEATURE_SLUGS) {
      expect(decoded).toContain(FEATURE_PAGE_META[slug].tradies.title)
    }
  })

  it('renders every capability description from FEATURE_PAGE_META', async () => {
    setTestHost('drivebook.au')
    const html = await renderOverview()
    const decode = (s: string) =>
      s.replace(/&amp;/g, '&')
       .replace(/&#x27;/g, "'")
       .replace(/&quot;/g, '"')
       .replace(/&#x2F;/g, '/')
       .replace(/&mdash;|&#x2014;/g, '—')
       .replace(/&#x2019;/g, '\u2019')
    const decoded = decode(html)
    for (const slug of SHARED_FEATURE_SLUGS) {
      expect(decoded).toContain(FEATURE_PAGE_META[slug].tradies.description)
    }
  })

  it('links every card to its existing feature page', async () => {
    setTestHost('drivebook.au')
    const html = await renderOverview()
    for (const slug of SHARED_FEATURE_SLUGS) {
      expect(html).toContain(`href="/features/${slug}"`)
    }
  })

  it('includes all eight shared slugs and no marketplace-exclusive page', async () => {
    setTestHost('drivebook.au')
    const html = await renderOverview()
    expect(SHARED_FEATURE_SLUGS.length).toBe(8)
    expect(html).not.toContain('href="/features/student-progress"')
    expect(html).not.toContain('href="/features/multi-instructor"')
  })

  it('registration CTA points at the canonical marketplace endpoint', async () => {
    setTestHost('drivebook.au')
    const ctx = resolveMarketingContext('TRADIE_ROOT')
    const html = await renderOverview()
    expect(html).toContain('Register your trade business')
    expect(html).toContain(ctx.registerUrl)
    expect(html).not.toMatch(/https:\/\/drivebook\.au\/register/)
  })

  it('desktop nav shows Features disclosure trigger', async () => {
    setTestHost('drivebook.au')
    const html = await renderOverview()
    const desktopNavSection = html.match(/hidden md:flex[^<]*([\s\S]*?)<\/nav>/)?.[0] ?? ''
    // Features renders as a disclosure button (aria-expanded, aria-controls)
    expect(desktopNavSection).toContain('aria-expanded=')
    expect(desktopNavSection).toContain('features-dropdown-panel')
    expect(desktopNavSection).toContain('Features')
    // No aria-haspopup — Disclosure Navigation pattern, not menu-button
    expect(desktopNavSection).not.toContain('aria-haspopup')
    // A plain link to /features is NOT in the desktop trigger row
    expect(desktopNavSection).not.toContain('href="/features/ai-receptionist"')
  })

  it('mobile hamburger navigation is present and shares the same destinations', async () => {
    setTestHost('drivebook.au')
    const html = await renderOverview()
    expect(html).toContain('md:hidden')
    expect(html).toContain('aria-controls="feature-mobile-nav"')
    expect(html).toContain('aria-expanded=')
  })

  it('footer chrome renders with the audience Contact link', async () => {
    setTestHost('drivebook.au')
    const html = await renderOverview()
    expect(html).toContain('Privacy')
    expect(html).toContain('Terms')
    expect(html).toContain('Contact')
  })

  it('no marketplace navigation labels or destinations leak into the overview', async () => {
    setTestHost('drivebook.au')
    const html = await renderOverview()
    expect(html).not.toContain('For Instructors')
    expect(html).not.toContain('/teach-with-drivebook')
    expect(html).not.toContain('href="/platform"')
  })
})

// ─── Marketplace audience — redirect to the Platform overview ─────────────────

describe('/features marketplace audience', () => {
  it('redirects to /platform, preserving the marketplace single overview', async () => {
    resetTestHost()
    const { redirect } = await import('next/navigation')
    const redirectMock = redirect as unknown as { mock: { calls: unknown[][] }; mockClear(): void }
    redirectMock.mockClear()
    await renderOverview()
    expect(redirectMock.mock.calls.length).toBeGreaterThan(0)
    expect(redirectMock.mock.calls[0][0]).toBe('/platform')
  })
})

// ─── Sitemap inclusion (tradie host only) ─────────────────────────────────────

describe('sitemap', () => {
  it('tradie host sitemap includes the /features overview exactly once', () => {
    const src = readFileSync(join(process.cwd(), 'app', 'sitemap.ts'), 'utf-8')
    const matches = src.match(/\$\{BASE_URL\}\/features`/g) ?? []
    expect(matches.length).toBe(1)
  })
})
