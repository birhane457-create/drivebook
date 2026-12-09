/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    // Lint runs during builds — only errors (not warnings) will fail the build.
    // Run `npx next lint` locally to see all warnings.
    ignoreDuringBuilds: false,
    // Exclude legacy archived code from linting
    dirs: ['app', 'components', 'lib', 'pages'],
  },
  // Enable the instrumentation hook (instrumentation.ts) for startup env validation.
  // https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation
  experimental: {
    instrumentationHook: true,
    missingSuspenseWithCSRBailout: false,
  },
  images: {
    remotePatterns: [
      { protocol: 'http',  hostname: 'localhost' },
      { protocol: 'https', hostname: 'localhost' },
      { protocol: 'https', hostname: 'res.cloudinary.com' },
    ],
  },
  allowedDevOrigins: ['*.localhost', 'localhost', '*.localhost:3000'],
  async headers() {
    return [
      // ── SEO pages: aggressive CDN caching to absorb bot traffic ──────────────
      // These pages are ISR (revalidate=3600). Tell CDN to serve stale responses
      // for up to 1 day while revalidating in the background (s-maxage + stale-while-revalidate).
      // Bots hitting a cached suburb page get an instant CDN response — zero Fluid compute.
      {
        source: '/driving-lessons/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, s-maxage=3600, stale-while-revalidate=86400' },
        ],
      },
      {
        source: '/blog/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, s-maxage=3600, stale-while-revalidate=86400' },
        ],
      },
      {
        source: '/instructors',
        headers: [
          { key: 'Cache-Control', value: 'public, s-maxage=1800, stale-while-revalidate=3600' },
        ],
      },
      // ── Home, marketing, and static pages ────────────────────────────────────
      {
        source: '/(|for-instructors|learn-to-drive|pricing|about|contact|platform|pda-guide|teach-with-drivebook)',
        headers: [
          { key: 'Cache-Control', value: 'public, s-maxage=3600, stale-while-revalidate=86400' },
        ],
      },
      // ── Security headers for all routes ──────────────────────────────────────
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload',
          },
        ],
      },
    ]
  },
}

module.exports = nextConfig
