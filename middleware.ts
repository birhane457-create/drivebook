import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { isOwnDomain, normalizeHostname, isLocalhost, isVercelDomain, extractSubdomain, isTradieDomainFamily } from '@/lib/utils/host-classification'
import { decideTradieRouting, marketplaceCanonicalOrigin, tradieCanonicalOrigin } from '@/lib/utils/tradie-routing'

// Common request-header sanitisation (WLA-017) applied to EVERY host before any
// host-family branch. A client-supplied x-custom-domain header must never reach
// any downstream route — marketplace pages, the tradie landing rewrite, and the
// custom-domain renderer alike. Hoisting this earlier than the previous
// own-domain-only placement only tightens behaviour: no downstream consumer ever
// read that request header on the custom-domain path (tenant resolution uses
// the Host header), and the parity/security tests assert the strip for both
// own-domain families.
function stripSpoofedCustomDomainHeader(req: NextRequest): NextResponse | null {
  if (req.headers.get('x-custom-domain')) {
    const cleaned = new Headers(req.headers)
    cleaned.delete('x-custom-domain')
    return NextResponse.next({ request: { headers: cleaned } })
  }
  return null
}

// Main middleware function
export async function middleware(req: NextRequest) {
  const hostname = normalizeHostname(req.headers.get('host') || '')
  const url = req.nextUrl.clone()

  // ─── MAINTENANCE MODE ──────────────────────────────────────────────────────
  const maintenanceMode = process.env.MAINTENANCE_MODE === 'true'
  const bypassKey = process.env.MAINTENANCE_BYPASS_KEY ?? null
  if (maintenanceMode) {
    const isMaintenancePage = url.pathname === '/maintenance'
    const isApi = url.pathname.startsWith('/api')
    const isStatic = url.pathname.startsWith('/_next') || url.pathname.startsWith('/static')
    if (bypassKey && url.searchParams.get('bypass') === bypassKey) {
      const res = NextResponse.redirect(new URL(url.pathname, req.url))
      res.cookies.set('maintenance_bypass', bypassKey, { httpOnly: true, path: '/', maxAge: 60 * 60 * 24 })
      return res
    }
    const bypassCookie = req.cookies.get('maintenance_bypass')?.value
    const hasBypass = bypassKey !== null && bypassCookie === bypassKey
    if (!hasBypass && !isMaintenancePage && !isApi && !isStatic) {
      return NextResponse.redirect(new URL('/maintenance', req.url))
    }
  }

  // ─── COMMON SPOOFED-HEADER STRIP (all hosts) ───────────────────────────────
  const stripped = stripSpoofedCustomDomainHeader(req)
  if (stripped) return stripped

  // ─── TRADIE HOST FAMILY (drivebook.au) ─────────────────────────────────────
  // Marketing-only host. Routing is method-aware (see lib/utils/tradie-routing):
  // GET/HEAD non-landing paths 308-redirect to the canonical marketplace origin;
  // non-GET requests are never forwarded — they receive 405 (landing path) or a
  // direct 404 (everything else). Unknown .au labels — including nested labels —
  // are the deterministic 404 family: no slug extraction, no tenant lookup, no
  // auth or registration execution, no cached-success responses.
  if (isTradieDomainFamily(hostname)) {
    const decision = decideTradieRouting(hostname, req.method, url.pathname)
    switch (decision?.kind) {
      case 'landing-rewrite': {
        url.pathname = '/tradie-home'
        return NextResponse.rewrite(url)
      }
      case 'next': {
        return NextResponse.next()
      }
      case 'redirect-canonical': {
        const target = new URL(url.pathname + url.search, marketplaceCanonicalOrigin())
        return NextResponse.redirect(target, 308)
      }
      case 'redirect-tradie-bare': {
        const target = new URL(url.pathname + url.search, tradieCanonicalOrigin())
        return NextResponse.redirect(target, 308)
      }
      case 'method-not-allowed': {
        const res = NextResponse.json(
          { error: 'Method not allowed on this host.' },
          { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } }
        )
        return res
      }
      case 'unsupported-request': {
        return NextResponse.json(
          { error: 'Unsupported host for this request.' },
          { status: 404, headers: { 'Cache-Control': 'no-store' } }
        )
      }
      case 'unsupported-host-404': {
        url.pathname = '/unsupported-host'
        return NextResponse.rewrite(url)
      }
      default:
        break
    }
    return NextResponse.next()
  }

  // ─── CUSTOM DOMAIN (Studio tier) ───────────────────────────────────────────
  const rootDomain = process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? 'drivebook.com.au'
  const isOwnDomainResult = isOwnDomain(hostname, rootDomain)
  if (!isOwnDomainResult) {
    const skipPaths = ['/api', '/_next', '/static', '/booking', '/book', '/login', '/register', '/dashboard', '/admin', '/client-dashboard', '/privacy', '/terms', '/sitemap.xml', '/robots.txt', '/rss.xml']
    const shouldRewrite = !skipPaths.some(p => url.pathname.startsWith(p))
    if (shouldRewrite) {
      const rest = url.pathname === '/' ? '' : url.pathname
      url.pathname = `/custom-domain${rest}`
      const response = NextResponse.rewrite(url)
      response.headers.set('x-custom-domain', hostname)
      return response
    }
    return NextResponse.next()
  }

  // ─── SUBDOMAIN EXTRACTION (marketplace root only) ──────────────────────────
  const isVercelPreview = isVercelDomain(hostname)
  const subdomain = isVercelPreview ? null : extractSubdomain(hostname)
  if (subdomain && !url.pathname.startsWith('/dashboard') && !url.pathname.startsWith('/admin') && !url.pathname.startsWith('/client-dashboard')) {
    if (!url.pathname.startsWith('/api') && !url.pathname.startsWith('/_next') && !url.pathname.startsWith('/static') && !url.pathname.startsWith('/booking') && !url.pathname.startsWith('/login') && !url.pathname.startsWith('/register') && !url.pathname.startsWith('/book/') && url.pathname !== '/book' && url.pathname !== '/sitemap.xml' && url.pathname !== '/robots.txt' && url.pathname !== '/rss.xml') {
      const rest = url.pathname === '/' ? '' : url.pathname
      url.pathname = `/subdomain/${subdomain}${rest}`
      const response = NextResponse.rewrite(url)
      response.headers.set('x-subdomain', subdomain)
      return response
    }
    return NextResponse.next()
  }

  // Skip middleware for public routes (non-subdomain)
  const publicPaths = [
    '/', '/login', '/register', '/instructors', '/auth/forgot-password',
    '/reset-password', '/set-password', '/api/auth',
    '/about', '/contact', '/blog', '/privacy', '/terms',
    '/teach-with-drivebook', '/book', '/maintenance',
    '/sitemap.xml', '/robots.txt', '/rss.xml',
    '/learn-to-drive', '/pda-guide', '/for-instructors', '/platform',
    '/features', '/compare',
    '/tradie-home', '/unsupported-host', '/register/tradies',
  ]
  const isPublicPath = publicPaths.some(path => url.pathname === path || url.pathname.startsWith(path))
  if (isPublicPath && !url.pathname.startsWith('/dashboard') && !url.pathname.startsWith('/admin') && !url.pathname.startsWith('/client-dashboard')) {
    return NextResponse.next()
  }

  // ─── EDGE AUTH (unchanged) ─────────────────────────────────────────────────
  const isProtectedApiPath =
    url.pathname.startsWith('/api/admin/') ||
    url.pathname.startsWith('/api/instructor/') ||
    url.pathname.startsWith('/api/client/') ||
    url.pathname.startsWith('/api/bookings/')
  if (
    url.pathname.startsWith('/dashboard') ||
    url.pathname.startsWith('/admin') ||
    url.pathname.startsWith('/client-dashboard') ||
    url.pathname.startsWith('/business-setup') ||
    url.pathname.startsWith('/onboarding') ||
    url.pathname.startsWith('/staff') ||
    isProtectedApiPath
  ) {
    const isSecure = req.headers.get('x-forwarded-proto') === 'https' || process.env.NODE_ENV === 'production'
    const cookieName = isSecure
      ? '__Secure-next-auth.session-token'
      : 'next-auth.session-token'
    let token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET, cookieName })
    if (!token) {
      const altCookieName = isSecure
        ? 'next-auth.session-token'
        : '__Secure-next-auth.session-token'
      token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET, cookieName: altCookieName })
    }
    if (!token) {
      if (url.pathname.startsWith('/api/')) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      }
      const loginUrl = new URL('/login', req.url)
      loginUrl.searchParams.set('callbackUrl', url.pathname)
      return NextResponse.redirect(loginUrl)
    }
  }
  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ]
}
