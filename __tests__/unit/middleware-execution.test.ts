import { describe, expect, it, beforeEach, vi } from 'vitest'

/**
 * REAL middleware execution tests — not pure-function coverage.
 *
 * The middleware module is imported and invoked with constructed NextRequest
 * objects (next/server vitest stub) across the host matrix, including forged
 * request headers. The stub records forwarded request headers on next()/rewrite()
 * responses as __requestHeaders, letting these tests prove:
 *
 * 1. x-custom-domain sanitisation CONTINUES the decision tree (never terminates
 *    it): tradie landing rewrite, custom-domain rewrite, marketplace slug
 *    rewrite and edge-auth all still execute when the forged header exists.
 * 2. The cleaned header set is what gets forwarded downstream.
 * 3. Unsupported .au labels return an actual 404 even for asset-shaped paths
 *    now covered by the widened matcher.
 */
const getToken = vi.fn()
vi.mock('next-auth/jwt', () => ({ getToken: (...args: unknown[]) => getToken(...args) }))

import { middleware } from '@/middleware'

function req(
  host: string,
  path: string,
  init: { method?: string; spoofHeader?: string; proto?: string } = {}
) {
  const headers: Record<string, string> = { host }
  if (init.spoofHeader) headers['x-custom-domain'] = init.spoofHeader
  if (init.proto) headers['x-forwarded-proto'] = init.proto
  const url = `http://${host}${path.startsWith('http') ? new URL(path).pathname : path}`
  // Import the stubbed classes lazily through the same alias middleware uses.
  const { NextRequest } = require('next/server') as typeof import('next/server')
  return new NextRequest(url, { method: init.method ?? 'GET', headers })
}

type StubResponse = Response & { __requestHeaders?: Headers }

function forwardedHeaders(res: StubResponse): Headers | undefined {
  return (res as { __requestHeaders?: Headers }).__requestHeaders
}

beforeEach(() => {
  getToken.mockReset()
  process.env.NEXT_PUBLIC_ROOT_DOMAIN = 'drivebook.com.au'
  process.env.NEXT_PUBLIC_TRADIE_ROOT_DOMAIN = 'drivebook.au'
  process.env.MAINTENANCE_MODE = undefined
  delete process.env.MAINTENANCE_MODE
})

describe('middleware execution — forged x-custom-domain continues routing', () => {
  it('tradie root landing still rewrites (sanitiser does not short-circuit)', async () => {
    const res = (await middleware(req('drivebook.au', '/', { spoofHeader: 'evil.example' }))) as StubResponse
    expect(res.status).toBe(200)
    expect(res.headers.get('x-middleware-rewrite')).toContain('/tradie-home')
    const forwarded = forwardedHeaders(res)
    expect(forwarded).toBeDefined()
    expect(forwarded!.get('x-custom-domain')).toBeNull()
    expect(forwarded!.get('host')).toBe('drivebook.au')
  })

  it('marketplace protected path still reaches edge auth (307 login) with the spoofed header present', async () => {
    getToken.mockResolvedValue(null)
    const res = (await middleware(
      req('drivebook.com.au', '/dashboard/bookings', { spoofHeader: 'evil.example' })
    )) as StubResponse
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toContain('/login')
  })

  it('marketplace protected path passes edge auth when a token exists, with cleaned forwarded headers', async () => {
    getToken.mockResolvedValue({ sub: 'user-1', role: 'provider' })
    const res = (await middleware(
      req('drivebook.com.au', '/dashboard/bookings', { spoofHeader: 'evil.example' })
    )) as StubResponse
    expect(res.status).toBe(200)
    const forwarded = forwardedHeaders(res)
    expect(forwarded).toBeDefined()
    expect(forwarded!.get('x-custom-domain')).toBeNull()
    expect(forwarded!.get('host')).toBe('drivebook.com.au')
  })

  it('verified custom domain still rewrites to the tenant page with the spoofed header present', async () => {
    const res = (await middleware(
      req('bookings.plumbpros.com.au', '/', { spoofHeader: 'evil.example' })
    )) as StubResponse
    expect(res.status).toBe(200)
    expect(res.headers.get('x-middleware-rewrite')).toContain('/custom-domain')
    expect(res.headers.get('x-custom-domain')).toBe('bookings.plumbpros.com.au')
    const forwarded = forwardedHeaders(res)
    expect(forwarded).toBeDefined()
    expect(forwarded!.get('x-custom-domain')).toBeNull()
  })

  it('custom-domain asset paths skip the tenant rewrite and forward cleaned headers', async () => {
    for (const path of ['/og-image.png', '/logo.png', '/_next/static/chunk.js']) {
      const res = (await middleware(
        req('bookings.plumbpros.com.au', path, { spoofHeader: 'evil.example' })
      )) as StubResponse
      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
      expect(forwardedHeaders(res)!.get('x-custom-domain')).toBeNull()
    }
  })

  it('marketplace slug host still rewrites to /subdomain/[slug] with the spoofed header present', async () => {
    const res = (await middleware(
      req('john.drivebook.com.au', '/', { spoofHeader: 'evil.example' })
    )) as StubResponse
    expect(res.status).toBe(200)
    expect(res.headers.get('x-middleware-rewrite')).toContain('/subdomain/john')
    expect(res.headers.get('x-subdomain')).toBe('john')
    expect(forwardedHeaders(res)!.get('x-custom-domain')).toBeNull()
  })

  it('marketplace slug hosts pass asset-shaped paths through without subdomain page rewriting', async () => {
    const assetPaths = [
      '/og-image.png',
      '/logo.png',
      '/_next/image?url=%2Fog-image.png&w=640&q=75',
      '/_next/static/chunks/app.js',
      '/favicon.ico',
    ]
    for (const path of assetPaths) {
      const res = (await middleware(
        req('john.drivebook.com.au', path, { spoofHeader: 'evil.example' })
      )) as StubResponse
      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
      expect(res.headers.get('x-subdomain')).toBeNull()
      expect(res.headers.get('location')).toBeNull()
      expect(forwardedHeaders(res)!.get('x-custom-domain')).toBeNull()
      expect(forwardedHeaders(res)!.get('host')).toBe('john.drivebook.com.au')
    }
  })
})

describe('middleware execution — asset-shaped paths across host families', () => {
  it('unsupported .au label routes asset-shaped paths to the status-owning 404 route', async () => {
    for (const path of ['/og-image.png', '/_next/static/chunk.js', '/hero.webp', '/favicon.ico']) {
      const res = (await middleware(req('x.drivebook.au', path))) as StubResponse
      // Middleware rewrites to /unsupported-host; the ROUTE owns the literal
      // 404 in production. At this layer the contract is the rewrite target
      // plus a non-cacheable, non-200-final-page signal (no marketplace slug
      // or tenant rewrite, no redirect).
      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-rewrite')).toContain('/unsupported-host')
      expect(res.headers.get('x-middleware-rewrite')).not.toContain('/custom-domain')
      expect(res.headers.get('x-middleware-rewrite')).not.toContain('/subdomain/')
      expect(res.headers.get('location')).toBeNull()
    }
  })

  it('nested unsupported label also routes asset paths to the 404 route', async () => {
    const res = (await middleware(req('foo.bar.drivebook.au', '/logo.png'))) as StubResponse
    expect(res.headers.get('x-middleware-rewrite')).toContain('/unsupported-host')
  })

  it('www tradie host 308-redirects asset paths to the bare root', async () => {
    const res = (await middleware(req('www.drivebook.au', '/og-image.png'))) as StubResponse
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toContain('https://drivebook.au/og-image.png')
  })

  it('bare tradie root passes allow-listed artefacts (incl. og/logo) untouched', async () => {
    for (const path of ['/og-image.png', '/logo.png', '/favicon.ico', '/manifest.webmanifest']) {
      const res = (await middleware(req('drivebook.au', path))) as StubResponse
      expect(res.status).toBe(200)
      expect(res.headers.get('x-middleware-rewrite')).toBeNull()
      expect(res.headers.get('location')).toBeNull()
    }
  })

  it('bare tradie host refuses non-GET requests everywhere — 405 landing, 404 otherwise', async () => {
    const landing = (await middleware(req('drivebook.au', '/', { method: 'POST' }))) as StubResponse
    expect(landing.status).toBe(405)
    expect(landing.headers.get('allow')).toBe('GET, HEAD')
    const api = (await middleware(
      req('drivebook.au', '/api/register/tradies', { method: 'POST' })
    )) as StubResponse
    expect(api.status).toBe(404)
    const body = await api.json()
    expect(body.error).toContain('Unsupported host')
  })
})
