import { MetadataRoute } from 'next'
import { headers } from 'next/headers'
import { classifyPlatformHost, normalizeHostname, TRADIE_ROOT_DOMAIN } from '@/lib/utils/host-classification'

/**
 * Host-aware robots. The tradie host emits the same crawler policy with its
 * own sitemap pointer; every other host keeps the existing marketplace output
 * byte-for-byte. Registration and auth paths stay disallowed on both hosts.
 */
export default function robots(): MetadataRoute.Robots {
  const hostname = normalizeHostname(headers().get('host') ?? '')
  const isTradieHost = classifyPlatformHost(hostname) === 'TRADIE_ROOT'
  const BASE_URL = isTradieHost
    ? `https://${TRADIE_ROOT_DOMAIN}`
    : process.env.NEXTAUTH_URL || 'https://drivebook.com.au'

  const authish = [
    '/dashboard/',
    '/admin/',
    '/client-dashboard/',
    '/api/',
    '/login',
    '/register',
    '/set-password',
    '/reset-password',
    '/forgot-password',
    '/setup/',
    '/staff/',
    '/payment/',
  ]

  return {
    rules: [
      { userAgent: 'ClaudeBot', disallow: ['/'] },
      { userAgent: 'anthropic-ai', disallow: ['/'] },
      { userAgent: 'GPTBot', disallow: ['/'] },
      { userAgent: 'ChatGPT-User', disallow: ['/'] },
      { userAgent: 'CCBot', disallow: ['/'] },
      { userAgent: 'Google-Extended', disallow: ['/'] },
      { userAgent: 'PerplexityBot', disallow: ['/'] },
      { userAgent: 'cohere-ai', disallow: ['/'] },
      { userAgent: 'ia_archiver', disallow: ['/'] },
      {
        userAgent: 'facebookexternalhit',
        allow: ['/', '/book', '/for-instructors', '/learn-to-drive'],
        disallow: ['/driving-lessons/', '/instructors/', '/blog/', '/api/'],
      },
      {
        userAgent: 'meta-webindexer',
        allow: ['/', '/book', '/for-instructors', '/learn-to-drive'],
        disallow: ['/driving-lessons/', '/instructors/', '/blog/', '/api/'],
      },
      { userAgent: 'Googlebot', allow: '/', disallow: authish },
      { userAgent: 'Bingbot', allow: '/', disallow: authish },
      { userAgent: '*', allow: '/', crawlDelay: 10, disallow: authish },
    ],
    sitemap: `${BASE_URL}/sitemap.xml`,
  }
}
