import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { isOwnDomain, normalizeHostname, isLocalhost, isVercelDomain, extractSubdomain, isTradieDomainFamily } from '@/lib/utils/host-classification'
import { decideTradieRouting, marketplaceCanonicalOrigin, tradieCanonicalOrigin } from '@/lib/utils/tradie-routing'

/**
 * Request-header sanitisation (WLA-017) — CONTINUE-THROUGH, never terminal.
 *
 * A client-supplied x-custom-domain header must never reach any downstream
 * route, but removing it must NOT end middleware processing: returning early
 * here would let a forged header bypass tradie routing, custom-domain
 * rewriting, marketplace slug extraction and the edge-auth checks. The
 * sanitizer therefore returns the cleaned header set (or the original headers
 * when nothing needs stripping) and every subsequent next()/rewrite() response
 * is built with those forwarded request headers, preserving the full decision
 * tree for all hosts.
 */
function forwardedHeadersWithoutSpoofedCustomDomain(req: NextRequest): Headers {
  if (req.headers.get('x-custom-domain')) {
    const cleaned = new Headers(req.headers)
    cleaned.delete('x-custom-domain')
    return cleaned
  }
  return req.headers
}

/**
 * Static/public asset shapes that are deliberately re-included in the
 * middleware matcher so host-family routing can cover them (unsupported .au
 * labels must 404 even for images, and www/.au asset requests must still
 * redirect). The marketplace root serves them unchanged, custom verified
 * domains keep serving their assets via the asset skip below, and the bare
 * tradie root passes its allow-listed artefacts through.
 */
const ASSET_PATH_RE = /\.(?:svg|png|jpe?g|gif|webp|ico)$/

function isStaticAssetPath(pathname: string): boolean {
  return (
    pathname.startsWith('/_next/') ||
    pathname.startsWith('/static/') ||
    pathname.startsWith('/favicon') ||
    pathname.startsWith('/manifest') ||
    pathname.startsWith('/og-image') ||
    pathname.startsWith('/logo') ||
    ASSET_PATH_RE.test(pathname)
  )
}

// Main middleware function
export async function middleware(req: NextRequest) {
  const hostname = normalizeHostname(req.headers.get('host') || '')
  const url = req.nextUrl.clone()
  const forwardedHeaders = forwardedHeadersWithoutSpoofedCustomDomain(req)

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

  // ─── TRADIE HOST FAMILY (drivebook.au) ─────────────────────────────────────
  // Marketing-only host; method-aware decisions only (see lib/utils/tradie-routing).
  // Non-GET requests are never forwarded — 405 on the landing path, direct 404
  // everywhere else. Unsupported labels (including nested labels and asset
  // paths, which the matcher now routes here) resolve to the deterministic 404
  // family with no slug extraction, tenant lookup, auth or registration
  // execution and no cacheable success responses.
  if (isTradieDomainFamily(hostname)) {
    const decision = decideTradieRouting(hostname, req.method, url.pathname)
    switch (decision?.kind) {
      case 'landing-rewrite': {
        url.pathname = '/tradie-home'
        return NextResponse.rewrite(url, { request: { headers: forwardedHeaders } })
      }
      case 'next': {
        return NextResponse.next({ request: { headers: forwardedHeaders } })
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
        return NextResponse.json(
          { error: 'Method not allowed on this host.' },
          { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } }
        )
      }
      case 'unsupported-request': {
        return NextResponse.json(
          { error: 'Unsupported host for this request.' },
          { status: 404, headers: { 'Cache-Control': 'no-store' } }
        )
      }
      case 'unsupported-host-404': {
        url.pathname = '/unsupported-host'
        return NextResponse.rewrite(url, { request: { headers: forwardedHeaders } })
      }
      default:
        break
    }
    return NextResponse.next({ request: { headers: forwardedHeaders } })
  }

  // ─── CUSTOM DOMAIN (Studio tier) ───────────────────────────────────────────
  const rootDomain = process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? 'drivebook.com.au'
  const isOwnDomainResult = isOwnDomain(hostname, rootDomain)
  if (!isOwnDomainResult) {
    // Assets (Next chunks, favicon/manifest/og/logo, image extensions) stay
    // servable on verified tenant domains exactly as before the matcher was
    // widened — they skip the /custom-domain page rewrite.
    if (isStaticAssetPath(url.pathname)) {
      return NextResponse.next({ request: { headers: forwardedHeaders } })
    }
    const skipPaths = ['/api', '/_next', '/static', '/booking', '/book', '/login', '/register', '/dashboard', '/admin', '/client-dashboard', '/privacy', '/terms', '/sitemap.xml', '/robots.txt', '/rss.xml']
    const shouldRewrite = !skipPaths.some(p => url.pathname.startsWith(p))
    if (shouldRewrite) {
      const rest = url.pathname === '/' ? '' : url.pathname
      url.pathname = `/custom-domain${rest}`
      const response = NextResponse.rewrite(url, { request: { headers: forwardedHeaders } })
      response.headers.set('x-custom-domain', hostname)
      return response
    }
    return NextResponse.next({ request: { headers: forwardedHeaders } })
  }

  // ─── SUBDOMAIN EXTRACTION (marketplace root only) ──────────────────────────
  const isVercelPreview = isVercelDomain(hostname)
  const subdomain = isVercelPreview ? null : extractSubdomain(hostname)
  if (subdomain && isStaticAssetPath(url.pathname)) {
    // Asset-shaped requests on provider slug hosts (og/logo images, Next
    // chunks/image optimizer, favicons) pass through unchanged since the
    // matcher was widened to cover them — they must never be rewritten into
    // the /subdomain/[slug] page route.
    return NextResponse.next({ request: { headers: forwardedHeaders } })
  }
  if (subdomain && !url.pathname.startsWith('/dashboard') && !url.pathname.startsWith('/admin') && !url.pathname.startsWith('/client-dashboard')) {
    if (!url.pathname.startsWith('/api') && !url.pathname.startsWith('/_next') && !url.pathname.startsWith('/static') && !url.pathname.startsWith('/booking') && !url.pathname.startsWith('/login') && !url.pathname.startsWith('/register') && !url.pathname.startsWith('/book/') && url.pathname !== '/book' && url.pathname !== '/sitemap.xml' && url.pathname !== '/robots.txt' && url.pathname !== '/rss.xml') {
      const rest = url.pathname === '/' ? '' : url.pathname
      url.pathname = `/subdomain/${subdomain}${rest}`
      const response = NextResponse.rewrite(url, { request: { headers: forwardedHeaders } })
      response.headers.set('x-subdomain', subdomain)
      return response
    }
    return NextResponse.next({ request: { headers: forwardedHeaders } })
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
    return NextResponse.next({ request: { headers: forwardedHeaders } })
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
  return NextResponse.next({ request: { headers: forwardedHeaders } })
}

export const config = {
  matcher: [
    // Broad default: everything except internals/public files (unchanged).
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    // Targeted re-inclusions so HOST-FAMILY routing also covers asset shapes:
    // unsupported .au labels must 404 for images/chunks too, and www/.au
    // asset requests must still 308 to the bare tradie root. Marketplace and
    // verified custom domains keep serving these paths unchanged via the
    // asset-skip branches above.
    '/_next/static/:path*',
    '/_next/image/:path*',
    '/favicon.ico',
    '/:path*.svg',
    '/:path*.png',
    '/:path*.jpg',
    '/:path*.jpeg',
    '/:path*.gif',
    '/:path*.webp',
  ]
}
