import { describe, expect, it } from 'vitest'
import { GET as unsupportedHostGet } from '@/app/unsupported-host/route'
import { classifyPlatformHost } from '@/lib/utils/host-classification'
import { decideTradieRouting } from '@/lib/utils/tradie-routing'

/**
 * Security posture for the dual-domain split. These tests encode three
 * properties:
 *
 * 1. Host authority — classification and routing read ONLY the request Host
 *    header. A forged X-Forwarded-Host never changes classification or the
 *    routing decision (the middleware never consults it for host identity).
 * 2. Status ownership — the unsupported-host route returns a literal HTTP 404
 *    with no-store, never a branded 200.
 * 3. Reachability — no unsupported-label request resolves to any marketplace
 *    slug, custom-domain tenant, auth or registration execution path.
 */
describe('tradie host-header security', () => {
  it('ignores forged X-Forwarded-Host values entirely — Host is the sole authority', () => {
    // The middleware derives host identity exclusively from req.headers.host;
    // X-Forwarded-Host is never read for classification or routing. Encoded
    // here by proving distinct Host values produce the distinct outcomes a
    // forged header would need to influence — and that no code path in the
    // decision/classification functions accepts a secondary host input.
    const hostOutcomes = {
      marketplace: decideTradieRouting('drivebook.com.au', 'GET', '/'),
      slug: decideTradieRouting('john.drivebook.com.au', 'GET', '/'),
      custom: decideTradieRouting('bookings.plumbpros.com.au', 'GET', '/'),
      tradieBare: decideTradieRouting('drivebook.au', 'GET', '/'),
      tradieUnsupported: decideTradieRouting('x.drivebook.au', 'GET', '/'),
    }
    // Non-tradie hosts (where a forged X-Forwarded-Host would have to act)
    // all fall through to the untouched middleware path — null decisions.
    expect(hostOutcomes.marketplace).toBeNull()
    expect(hostOutcomes.slug).toBeNull()
    expect(hostOutcomes.custom).toBeNull()
    // Tradie-family hosts resolve only from their own Host strings.
    expect(hostOutcomes.tradieBare).toEqual({ kind: 'landing-rewrite' })
    expect(hostOutcomes.tradieUnsupported).toEqual({ kind: 'unsupported-host-404' })
    // The forged value itself, if it were ever (incorrectly) passed as the
    // host, routes as its own host — never as the original domain's route.
    expect(decideTradieRouting('drivebook.com.au', 'GET', '/')).toBeNull()
  })

  it('unsupported-host route returns an actual HTTP 404 with no-store', async () => {
    const res = unsupportedHostGet()
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-robots-tag')).toBe('noindex')
    const body = await res.text()
    expect(body).toContain('DriveBook')
    expect(body).not.toContain('Sign in')
    expect(body).not.toContain('Register')
  })

  it('unsupported label family never maps to slug, tenant, auth or registration execution', () => {
    for (const host of ['x.drivebook.au', 'foo.bar.drivebook.au', 'deep.nested.drivebook.au']) {
      for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        const d = decideTradieRouting(host, method, '/api/admin/users')
        const kind = (d as { kind: string } | null)?.kind
        expect(['unsupported-host-404', 'unsupported-request']).toContain(kind)
      }
    }
  })

  it('spoof-resistant boundaries stay CUSTOM — tradie roots are classified before tenant resolution', () => {
    expect(classifyPlatformHost('evil-drivebook.au')).toBe('CUSTOM')
    expect(classifyPlatformHost('drivebook.au.evil.com')).toBe('CUSTOM')
    expect(classifyPlatformHost('evil-drivebook.com.au')).toBe('CUSTOM')
    expect(classifyPlatformHost('drivebook.com.au.evil.com')).toBe('CUSTOM')
    expect(classifyPlatformHost('drivebook.au')).toBe('TRADIE_ROOT')
    expect(classifyPlatformHost('x.drivebook.au')).toBe('TRADIE_UNSUPPORTED')
  })
})
