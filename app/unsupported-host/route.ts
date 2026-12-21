import { NextResponse } from 'next/server'

/**
 * Status-owning handler for the unsupported drivebook.au host family.
 *
 * Middleware rewrites GET/HEAD requests for any unknown tradie-root label —
 * including nested labels such as foo.bar.drivebook.au — to /unsupported-host,
 * and this route is solely responsible for the HTTP status: a real 404, never
 * a branded 200. Non-GET methods are answered directly by middleware with 404
 * and never reach this handler, so no slug extraction, tenant resolution,
 * authentication or registration code executes anywhere in this family.
 */
export function GET() {
  return new NextResponse(unsupportedHostHtml(), {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-host-family': 'tradie-unsupported',
      'x-robots-tag': 'noindex',
    },
  })
}

export const dynamic = 'force-dynamic'

function unsupportedHostHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Host not found — DriveBook</title></head>
<body style="font-family:system-ui,Arial,sans-serif;background:#f8fafc;color:#0f172a;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center">
  <main style="text-align:center;padding:2rem">
    <p style="font-size:.8rem;letter-spacing:.12em;text-transform:uppercase;color:#64748b">404 — host not found</p>
    <h1 style="font-size:1.5rem;margin:.5rem 0">This DriveBook address is not in use</h1>
    <p style="color:#475569;max-width:28rem;margin:0 auto 1.25rem">The subdomain you requested does not exist. Visit <a href="https://drivebook.au" style="color:#7c3aed">DriveBook for Tradies</a> or the <a href="https://drivebook.com.au" style="color:#7c3aed">DriveBook Marketplace</a>.</p>
  </main>
</body></html>`
}
