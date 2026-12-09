import { MetadataRoute } from 'next'

const BASE_URL = process.env.NEXTAUTH_URL || 'https://drivebook.com.au'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      // ── Block AI training crawlers — these consume compute but add no SEO value ──
      {
        userAgent: 'ClaudeBot',
        disallow: ['/'],
      },
      {
        userAgent: 'anthropic-ai',
        disallow: ['/'],
      },
      {
        userAgent: 'GPTBot',
        disallow: ['/'],
      },
      {
        userAgent: 'ChatGPT-User',
        disallow: ['/'],
      },
      {
        userAgent: 'CCBot',
        disallow: ['/'],
      },
      {
        userAgent: 'Google-Extended',
        disallow: ['/'],
      },
      {
        userAgent: 'PerplexityBot',
        disallow: ['/'],
      },
      {
        userAgent: 'cohere-ai',
        disallow: ['/'],
      },
      {
        userAgent: 'ia_archiver',
        disallow: ['/'],
      },
      // ── Meta/Facebook web indexer — allow OG preview crawling only ──
      // Allow / and /book so link previews work (this drives real user clicks).
      // Disallow heavy SSR pages that render thousands of suburb combinations.
      {
        userAgent: 'facebookexternalhit',
        allow: ['/', '/book', '/for-instructors', '/learn-to-drive'],
        disallow: [
          '/driving-lessons/',
          '/instructors/',
          '/blog/',
          '/api/',
        ],
      },
      {
        userAgent: 'meta-webindexer',
        allow: ['/', '/book', '/for-instructors', '/learn-to-drive'],
        disallow: [
          '/driving-lessons/',
          '/instructors/',
          '/blog/',
          '/api/',
        ],
      },
      // ── Google / Bing / standard search engines — allow everything useful ──
      {
        userAgent: 'Googlebot',
        allow: '/',
        disallow: [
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
        ],
      },
      {
        userAgent: 'Bingbot',
        allow: '/',
        disallow: [
          '/dashboard/',
          '/admin/',
          '/client-dashboard/',
          '/api/',
          '/login',
          '/register',
          '/set-password',
          '/reset-password',
          '/forgot-password',
        ],
      },
      // ── Default for all other bots ──
      {
        userAgent: '*',
        allow: '/',
        crawlDelay: 10,  // 10-second delay between requests for unrecognised bots
        disallow: [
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
        ],
      },
    ],
    sitemap: `${BASE_URL}/sitemap.xml`,
  }
}
