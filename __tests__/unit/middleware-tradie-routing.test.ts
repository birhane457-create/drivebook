import { describe, expect, it } from 'vitest'
import {
  decideTradieRouting,
  isTradieAllowedPath,
  marketplaceCanonicalOrigin,
  tradieCanonicalOrigin,
} from '@/lib/utils/tradie-routing'

/**
 * Exhaustive decision-table coverage for the drivebook.au host family,
 * methods included. These tests exercise the exact pure function the
 * middleware consults, so every routing branch below is asserted without a
 * Next.js runtime while remaining coupled to production logic.
 */
describe('tradie routing decision table', () => {
  describe('bare host', () => {
    it('GET/HEAD "/" rewrites to the landing', () => {
      expect(decideTradieRouting('drivebook.au', 'GET', '/')).toEqual({ kind: 'landing-rewrite' })
      expect(decideTradieRouting('drivebook.au', 'HEAD', '/')).toEqual({ kind: 'landing-rewrite' })
    })
    it('GET/HEAD allow-listed artefacts pass through', () => {
      for (const p of ['/_next/static/chunk.js', '/static/x.css', '/favicon.ico', '/favicon.svg', '/manifest.webmanifest', '/sitemap.xml', '/robots.txt', '/og-image.png', '/logo.png']) {
        expect(decideTradieRouting('drivebook.au', 'GET', p)).toEqual({ kind: 'next' })
      }
    })
    it('GET/HEAD other paths 308-redirect to the canonical marketplace origin', () => {
      expect(decideTradieRouting('drivebook.au', 'GET', '/register')).toEqual({ kind: 'redirect-canonical' })
      expect(decideTradieRouting('drivebook.au', 'HEAD', '/dashboard/bookings')).toEqual({ kind: 'redirect-canonical' })
      expect(decideTradieRouting('drivebook.au', 'GET', '/api/register/tradies')).toEqual({ kind: 'redirect-canonical' })
    })
    it('non-GET on the landing path is 405; anywhere else is a direct 404 — never forwarded', () => {
      for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        expect(decideTradieRouting('drivebook.au', m, '/')).toEqual({ kind: 'method-not-allowed' })
        expect(decideTradieRouting('drivebook.au', m, '/api/register/tradies')).toEqual({ kind: 'unsupported-request' })
        expect(decideTradieRouting('drivebook.au', m, '/login')).toEqual({ kind: 'unsupported-request' })
      }
    })
    it('method matching is case-insensitive', () => {
      expect(decideTradieRouting('drivebook.au', 'get', '/')).toEqual({ kind: 'landing-rewrite' })
      expect(decideTradieRouting('drivebook.au', 'post', '/')).toEqual({ kind: 'method-not-allowed' })
    })
  })

  describe('www host', () => {
    it('GET/HEAD redirect to the bare tradie origin; other methods are 405', () => {
      expect(decideTradieRouting('www.drivebook.au', 'GET', '/')).toEqual({ kind: 'redirect-tradie-bare' })
      expect(decideTradieRouting('www.drivebook.au', 'HEAD', '/pricing')).toEqual({ kind: 'redirect-tradie-bare' })
      expect(decideTradieRouting('www.drivebook.au', 'POST', '/')).toEqual({ kind: 'method-not-allowed' })
    })
  })

  describe('unsupported label family — including nested labels', () => {
    it('GET/HEAD resolve to the status-owning 404 route; other methods are direct 404s', () => {
      for (const host of ['x.drivebook.au', 'foo.bar.drivebook.au', 'deep.nested.label.drivebook.au']) {
        expect(decideTradieRouting(host, 'GET', '/')).toEqual({ kind: 'unsupported-host-404' })
        expect(decideTradieRouting(host, 'HEAD', '/anything')).toEqual({ kind: 'unsupported-host-404' })
        expect(decideTradieRouting(host, 'POST', '/')).toEqual({ kind: 'unsupported-request' })
        expect(decideTradieRouting(host, 'DELETE', '/api/admin/users')).toEqual({ kind: 'unsupported-request' })
      }
    })
    it('never produces slug-extraction or tenant-resolution outcomes', () => {
      const outcomes = ['landing-rewrite', 'redirect-canonical', 'redirect-tradie-bare', 'method-not-allowed', 'unsupported-request', 'unsupported-host-404', 'next'] as const
      for (const m of ['GET', 'HEAD', 'POST']) {
        const d = decideTradieRouting('foo.bar.drivebook.au', m, '/book/plumber')
        expect(d).not.toBeNull()
        expect(outcomes).toContain((d as { kind: string }).kind)
      }
    })
  })

  describe('non-tradie hosts fall through untouched', () => {
    it('returns null for marketplace, slug, localhost, vercel and custom hosts', () => {
      expect(decideTradieRouting('drivebook.com.au', 'GET', '/')).toBeNull()
      expect(decideTradieRouting('john.drivebook.com.au', 'GET', '/')).toBeNull()
      expect(decideTradieRouting('localhost', 'GET', '/')).toBeNull()
      expect(decideTradieRouting('preview.vercel.app', 'POST', '/api/x')).toBeNull()
      expect(decideTradieRouting('bookings.plumbpros.com.au', 'GET', '/')).toBeNull()
      expect(decideTradieRouting('evil-drivebook.au', 'GET', '/')).toBeNull()
      expect(decideTradieRouting('drivebook.au.evil.com', 'GET', '/')).toBeNull()
    })
  })

  describe('allow-list precision and canonical origins', () => {
    it('rejects path prefixes that merely resemble allow-listed artefacts', () => {
      expect(isTradieAllowedPath('/manifest.evil')).toBe(false)
      expect(isTradieAllowedPath('/sitemap.xml.bak')).toBe(false)
      expect(isTradieAllowedPath('/favicon.icox')).toBe(false)
    })
    it('canonical origins come from server env with hard defaults', () => {
      // Test runs with a local NEXTAUTH_URL; production resolves the https
      // marketplace origin. Accept both shapes and assert no trailing slash.
      expect(marketplaceCanonicalOrigin()).toMatch(/^(https:\/\/drivebook\.com\.au|http:\/\/localhost:3000)$/)
      expect(marketplaceCanonicalOrigin().endsWith('/')).toBe(false)
      expect(tradieCanonicalOrigin()).toMatch(/^https:\/\/[a-z.]+$/)
      expect(tradieCanonicalOrigin()).not.toContain('localhost')
    })
  })
})
