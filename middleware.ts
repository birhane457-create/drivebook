import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { isOwnDomain, normalizeHostname, isVercelDomain, extractSubdomain } from '@/lib/utils/host-classification'

// Intentional public entry points: marketing/provider-directory content,
// login/registration/password-recovery pages, the public booking UI, and
// NextAuth endpoints. API handlers still validate credentials, booking tokens,
// and write permissions; this list is never allowed to override a protected
// page/API classification.
const PUBLIC_PATHS = [
  '/', '/login', '/register', '/instructors', '/auth/forgot-password',
  '/reset-password', '/set-password', '/api/auth',
  '/about', '/contact', '/blog', '/privacy', '/terms',
  '/teach-with-drivebook', '/book', '/maintenance',
  '/sitemap.xml', '/robots.txt', '/rss.xml',
  '/learn-to-drive', '/pda-guide', '/for-instructors', '/platform',
  '/features', '/compare',
]

const PROTECTED_PAGE_PATHS = [
  '/dashboard', '/admin', '/client-dashboard', '/business-setup',
  '/onboarding', '/staff',
]

const PROTECTED_API_PATHS = [
  '/api/admin', '/api/instructor', '/api/client', '/api/bookings',
]

// These paths deliberately use handler-level authorization instead of a
// NextAuth cookie: ADMIN_BOOTSTRAP_KEY plus the one-admin guard; mobile JWTs;
// optional-auth, read-only instructor search; or the scoped voice-service
// contract. The route handlers remain authoritative for those controls.
const HANDLER_AUTHENTICATED_API_PATHS = [
  '/api/admin/register',
  '/api/instructor/documents/mobile',
  '/api/instructor/profile/mobile',
  '/api/instructor/settings/mobile',
  '/api/instructor/subscription/mobile',
  '/api/client/bookings/mobile',
  '/api/client/dashboard/mobile',
  '/api/client/instructors/mobile',
  '/api/client/wallet/mobile',
  '/api/bookings/mobile',
]

// A path entry matches only itself and descendants. In particular, '/' means
// the homepage only, and '/login' does not match '/login-elsewhere'.
export function matchesPath(pathname: string, basePath: string): boolean {
  if (basePath === '/') return pathname === '/'
  return pathname === basePath || pathname.startsWith(`${basePath}/`)
}

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some(path => matchesPath(pathname, path))
}

function isProtectedPagePath(pathname: string): boolean {
  return PROTECTED_PAGE_PATHS.some(path => matchesPath(pathname, path))
}

function isProtectedApiPath(pathname: string): boolean {
  return PROTECTED_API_PATHS.some(path => matchesPath(pathname, path))
}

function hasHandlerOwnedApiAuth(pathname: string, searchParams: URLSearchParams): boolean {
  if (HANDLER_AUTHENTICATED_API_PATHS.includes(pathname)) return true

  // /api/bookings/mobile/[id] is an existing bearer-token route. Keep the
  // exemption to exactly one identifier segment, not arbitrary descendants.
  if (/^\/api\/bookings\/mobile\/[^/]+$/.test(pathname)) return true

  // The scoped lookup is wrapped by withVoiceServiceAuth and checks purpose-
  // specific OTP in the handler. The legacy unscoped handler remains unchanged;
  // unauthenticated requests still face the common session gate in this phase.
  const providerId = searchParams.get('providerId')
  return pathname === '/api/bookings/lookup' && Boolean(providerId?.trim())
}

// Main middleware function
export async function middleware(req: NextRequest) {
  // WLA-011 FIX: normalize hostname once — lowercase, strip port, strip trailing dot.
  // All downstream checks use the normalized value.
  const hostname = normalizeHostname(req.headers.get('host') || '')
  const url = req.nextUrl.clone()
  // Never forward a client-supplied tenant-routing header. Sanitization must
  // not return early: all requests continue through host routing and auth.
  const requestHeaders = new Headers(req.headers)
  requestHeaders.delete('x-custom-domain')
  const nextWithCleanRequest = () => NextResponse.next({ request: { headers: requestHeaders } })
  const rewriteWithCleanRequest = (destination: URL) =>
    NextResponse.rewrite(destination, { request: { headers: requestHeaders } })

  // ── MAINTENANCE MODE ──────────────────────────────────────────────────────
  const maintenanceMode = process.env.MAINTENANCE_MODE === 'true'
  // No fallback — if key is not set, bypass is disabled entirely
  const bypassKey = process.env.MAINTENANCE_BYPASS_KEY ?? null

  if (maintenanceMode) {
    const isMaintenancePage = url.pathname === '/maintenance'
    const isApi = matchesPath(url.pathname, '/api')
    const isStatic = matchesPath(url.pathname, '/_next') || matchesPath(url.pathname, '/static')

    // Allow bypass via query param only if bypassKey is configured
    if (bypassKey && url.searchParams.get('bypass') === bypassKey) {
      const res = NextResponse.redirect(new URL(url.pathname, req.url))
      res.cookies.set('maintenance_bypass', bypassKey, { httpOnly: true, path: '/', maxAge: 60 * 60 * 24 })
      return res
    }

    // Allow if bypass cookie is set and matches configured key
    const bypassCookie = req.cookies.get('maintenance_bypass')?.value
    const hasBypass = bypassKey !== null && bypassCookie === bypassKey

    if (!hasBypass && !isMaintenancePage && !isApi && !isStatic) {
      return NextResponse.redirect(new URL('/maintenance', req.url))
    }
  }
  // ─────────────────────────────────────────────────────────────────────────

  // ── CUSTOM DOMAIN (Studio tier) ──────────────────────────────────────────
  // If the host is not our own domain, treat it as a custom domain booking page
  // WLA-011 FIX: use shared helper with exact hostname-boundary matching
  // (was: hostname.includes(rootDomain) — unsafe substring matching)
  const rootDomain = process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? 'drivebook.com.au'
  const isOwnDomainResult = isOwnDomain(hostname, rootDomain)
  if (!isOwnDomainResult) {
    // WLA-010 FIX: added /book, /privacy, /terms to skip-paths.
    // BusinessWebsitePage.tsx links to /book/{provider.id}, /privacy and /terms.
    // Without these exemptions those links are rewritten to /custom-domain/book/...,
    // /custom-domain/privacy and /custom-domain/terms — wrong routes that 404.
    // Note: subdomain rewrite (below) already exempts /book and /book/ — this aligns
    // the custom-domain path with the same behaviour.
    const skipPaths = ['/api', '/_next', '/static', '/booking', '/book', '/login', '/register', '/dashboard', '/admin', '/client-dashboard', '/privacy', '/terms', '/sitemap.xml', '/robots.txt', '/rss.xml']
    const protectedPath = isProtectedPagePath(url.pathname) || isProtectedApiPath(url.pathname)
    const shouldRewrite = !protectedPath && !skipPaths.some(path => matchesPath(url.pathname, path))
    if (shouldRewrite) {
      const rest = url.pathname === '/' ? '' : url.pathname
      url.pathname = `/custom-domain${rest}`
      const response = rewriteWithCleanRequest(url)
      response.headers.set('x-custom-domain', hostname)
      return response
    }
  }

  // WLA-017: the untrusted x-custom-domain value was removed before any host
  // routing. Continue rather than returning here so it cannot bypass auth.

  // Extract subdomain FIRST — before any public path short-circuits
  // Do NOT extract subdomains from vercel.app preview URLs — the full hostname
  // is not a customer subdomain (e.g. drivebook2-abc123-drivebook.vercel.app)
  // WLA-011 FIX: use shared isVercelDomain (was: hostname.endsWith('vercel.app') — unsafe)
  const isVercelPreview = isVercelDomain(hostname)
  const subdomain = isVercelPreview ? null : extractSubdomain(hostname)

  // Provider subdomains rewrite public website paths. API and protected paths
  // continue through the shared auth decision below instead of returning early.
  const protectedPath = isProtectedPagePath(url.pathname) || isProtectedApiPath(url.pathname)
  if (isOwnDomainResult && subdomain && !protectedPath) {
    const skipPaths = ['/api', '/_next', '/static', '/booking', '/login', '/register', '/book', '/sitemap.xml', '/robots.txt', '/rss.xml']
    const shouldRewrite = !skipPaths.some(path => matchesPath(url.pathname, path))
    if (shouldRewrite) {
      const rest = url.pathname === '/' ? '' : url.pathname
      url.pathname = `/subdomain/${subdomain}${rest}`
      const response = rewriteWithCleanRequest(url)
      response.headers.set('x-subdomain', subdomain)
      return response
    }
  }

  const isProtectedRoute = isProtectedPagePath(url.pathname) || isProtectedApiPath(url.pathname)
  const routeUsesHandlerAuth = isProtectedApiPath(url.pathname)
    && hasHandlerOwnedApiAuth(url.pathname, url.searchParams)

  // Public routes continue only after protected classification. A public path
  // can never override a protected page/API path if the lists overlap later.
  if (!isProtectedRoute && isPublicPath(url.pathname)) return nextWithCleanRequest()

  // Route handlers remain responsible for role, ownership, OTP, and action checks.
  if (isProtectedRoute && !routeUsesHandlerAuth) {
    // On production (https), NextAuth uses __Secure- prefixed cookie name.
    // Pass both names so getToken() can find the cookie regardless of environment.
    const isSecure = req.headers.get('x-forwarded-proto') === 'https' || process.env.NODE_ENV === 'production'
    const cookieName = isSecure
      ? '__Secure-next-auth.session-token'
      : 'next-auth.session-token'

    // Try primary cookie name first, fall back to alternate
    let token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET, cookieName })
    if (!token) {
      const altCookieName = isSecure
        ? 'next-auth.session-token'
        : '__Secure-next-auth.session-token'
      token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET, cookieName: altCookieName })
    }
    
    if (!token) {
      // API routes: return 401 JSON — redirect would break fetch() callers
      if (matchesPath(url.pathname, '/api')) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
      const loginUrl = new URL('/login', req.url)
      loginUrl.searchParams.set('callbackUrl', url.pathname)
      return NextResponse.redirect(loginUrl)
    }
    // Token exists — let the layout handle role-based access control
  }
  
  return nextWithCleanRequest()
}


export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public files (public folder)
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ]
}
