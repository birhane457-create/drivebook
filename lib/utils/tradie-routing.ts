import {
  normalizeHostname,
  isTradieDomainFamily,
  TRADIE_ROOT_DOMAIN,
} from '@/lib/utils/host-classification'

/**
 * Pure routing decision logic for the drivebook.au host family.
 *
 * Mirrors middlewareSubdomainDecision's testability pattern: middleware stays
 * thin, every branch of the decision table below is unit-testable without a
 * Next.js runtime, and the tests enumerate methods as well as paths.
 *
 * Decision table (drivebook.au bare host):
 *   GET/HEAD  '/'                      → landing-rewrite (/tradie-home)
 *   GET/HEAD  allow-listed artefact    → next()
 *   GET/HEAD  any other path           → redirect-canonical (308, marketplace path preserved)
 *   POST/PUT/PATCH/DELETE/OPTIONS '/'  → method-not-allowed (405, Allow: GET, HEAD)
 *   POST/PUT/PATCH/DELETE/OPTIONS else→ unsupported-request (404, never forwarded)
 *
 * www.drivebook.au:
 *   GET/HEAD any  → redirect-tradie-bare (308 to https://drivebook.au + path)
 *   other methods → method-not-allowed (405)
 *
 * Any other label under the tradie root — including nested labels such as
 * foo.bar.drivebook.au — is the unsupported-host family:
 *   GET/HEAD → unsupported-host-404 (rewrite to /unsupported-host whose route
 *              owns the 404 status)
 *   other    → unsupported-request (direct 404; no rewrite, no downstream execution)
 *
 * null means "not a tradie-family host" — middleware falls through to the
 * existing marketplace/custom-domain/subdomain/auth logic unchanged.
 */

export const TRADIE_ALLOWED_EXACT_PATHS = new Set<string>([
  '/favicon.ico',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/sitemap.xml',
  '/robots.txt',
  '/og-image.png',
  '/logo.png',
])

/** Feature routes exclusive to the marketplace audience; the bare tradie host
 * 308-redirects these paths to the canonical marketplace origin so driving-
 * school surfaces (student progress, multi-instructor) never render under the
 * tradies marketing domain. */
const TRADIE_EXCLUSIVE_PATH_PREFIXES = [
  '/features/student-progress',
  '/features/multi-instructor',
]

function isTradieExclusivePath(pathname: string): boolean {
  return TRADIE_EXCLUSIVE_PATH_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'))
}

export function isTradieAllowedPath(pathname: string): boolean {
  if (pathname.startsWith('/_next/') || pathname.startsWith('/static/')) return true
  // Exact '/features' is the tradie capability overview route; the prefixed
  // forms below remain the per-capability pages. Marketplace-exclusive
  // feature paths still fall through to redirect-canonical via the
  // TRADIE_EXCLUSIVE_PATH_PREFIXES check in decideTradieRouting.
  if (pathname === '/features') return true
  if (pathname.startsWith('/features/') || pathname.startsWith('/industries/')) return true
  if (pathname.startsWith('/register/') || pathname.startsWith('/blog/') || pathname.startsWith('/compare/')) return true
  return TRADIE_ALLOWED_EXACT_PATHS.has(pathname)
}

export type TradieRoutingDecision =
  | { kind: 'landing-rewrite' }
  | { kind: 'next' }
  | { kind: 'redirect-canonical' }
  | { kind: 'redirect-tradie-bare' }
  | { kind: 'method-not-allowed' }
  | { kind: 'unsupported-request' }
  | { kind: 'unsupported-host-404' }
  | null

export function decideTradieRouting(
  hostname: string,
  method: string,
  pathname: string
): TradieRoutingDecision {
  const host = normalizeHostname(hostname)
  const family = isTradieDomainFamily(host)
  if (!family) return null

  const m = method.toUpperCase()

  if (family === 'WWW') {
    return m === 'GET' || m === 'HEAD'
      ? { kind: 'redirect-tradie-bare' }
      : { kind: 'method-not-allowed' }
  }

  if (family === 'UNSUPPORTED') {
    return m === 'GET' || m === 'HEAD'
      ? { kind: 'unsupported-host-404' }
      : { kind: 'unsupported-request' }
  }

  // family === 'BARE'
  if (isTradieExclusivePath(pathname)) {
    return { kind: 'redirect-canonical' }
  }
  if (m !== 'GET' && m !== 'HEAD') {
    return pathname === '/'
      ? { kind: 'method-not-allowed' }
      : { kind: 'unsupported-request' }
  }
  if (pathname === '/') return { kind: 'landing-rewrite' }
  if (isTradieAllowedPath(pathname)) return { kind: 'next' }
  return { kind: 'redirect-canonical' }
}

/** Canonical marketplace origin used for 308 redirects off the tradie host. */
export function marketplaceCanonicalOrigin(): string {
  return process.env.NEXTAUTH_URL?.startsWith('http')
    ? process.env.NEXTAUTH_URL.replace(/\/$/, '')
    : `https://${process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'drivebook.com.au'}`
}

/** Canonical tradie origin used for www → bare redirects. */
export function tradieCanonicalOrigin(): string {
  return `https://${TRADIE_ROOT_DOMAIN}`
}
