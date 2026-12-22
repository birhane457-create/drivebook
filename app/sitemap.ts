import { MetadataRoute } from 'next'
import { headers } from 'next/headers'
import { prisma } from '@/lib/prisma'
import { getAllPosts } from '@/lib/blog'
import { classifyPlatformHost, normalizeHostname, TRADIE_ROOT_DOMAIN } from '@/lib/utils/host-classification'

export const dynamic = 'force-dynamic'
export const revalidate = 3600

/**
 * Host-aware sitemap.
 *
 * MARKETPLACE_ROOT (and localhost/vercel previews) emit the full marketplace
 * inventory exactly as before. TRADIE_ROOT emits a minimal tradie sitemap —
 * the landing origin only — so the two domains never share or duplicate URL
 * sets. Custom/tenant hosts receive the marketplace set unchanged (they are
 * provider-owned marketing surfaces whose canonicals live on their own hosts,
 * handled by the custom-domain renderer per WLA-013).
 */
function hostBase(): string {
  const hostname = normalizeHostname(headers().get('host') ?? '')
  const cls = classifyPlatformHost(hostname)
  const BASE_URL = process.env.NEXTAUTH_URL || 'https://drivebook.com.au'
  return cls === 'TRADIE_ROOT' ? `https://${TRADIE_ROOT_DOMAIN}` : BASE_URL
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const BASE_URL = hostBase()
  const hostname = normalizeHostname(headers().get('host') ?? '')
  const isTradieHost = classifyPlatformHost(hostname) === 'TRADIE_ROOT'
  const now = new Date()

  if (isTradieHost) {
    return [
      {
        url: BASE_URL,
        lastModified: now,
        changeFrequency: 'weekly',
        priority: 1.0,
      },
      ...(['plumber', 'electrician', 'beauty', 'tax'] as const).map((slug) => ({
        url: `${BASE_URL}/industries/${slug}`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.9,
      })),
      {
        url: `${BASE_URL}/features`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.9,
      },
      {
        url: `${BASE_URL}/features/ai-receptionist`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.85,
      },
      {
        url: `${BASE_URL}/features/online-booking`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.85,
      },
      {
        url: `${BASE_URL}/features/payments`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.85,
      },
      {
        url: `${BASE_URL}/features/calendar`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.85,
      },
      {
        url: `${BASE_URL}/features/client-management`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.85,
      },
      {
        url: `${BASE_URL}/features/custom-domain`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.85,
      },
      {
        url: `${BASE_URL}/features/analytics`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.85,
      },
      {
        url: `${BASE_URL}/features/marketing`,
        lastModified: now,
        changeFrequency: 'monthly' as const,
        priority: 0.85,
      },
    ]
  }

  const staticPages: MetadataRoute.Sitemap = [
    { url: BASE_URL, lastModified: now, changeFrequency: 'weekly', priority: 1.0 },
    { url: `${BASE_URL}/book`, lastModified: now, changeFrequency: 'daily', priority: 0.9 },
    { url: `${BASE_URL}/teach-with-drivebook`, lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE_URL}/about`, lastModified: now, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE_URL}/contact`, lastModified: now, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/help`, lastModified: now, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE_URL}/blog`, lastModified: now, changeFrequency: 'weekly', priority: 0.7 },
    { url: `${BASE_URL}/learn-to-drive`, lastModified: now, changeFrequency: 'monthly', priority: 0.9 },
    { url: `${BASE_URL}/pda-guide`, lastModified: now, changeFrequency: 'monthly', priority: 0.9 },
    { url: `${BASE_URL}/for-instructors`, lastModified: now, changeFrequency: 'monthly', priority: 0.9 },
    { url: `${BASE_URL}/platform`, lastModified: now, changeFrequency: 'monthly', priority: 0.85 },
    { url: `${BASE_URL}/features/ai-receptionist`, lastModified: now, changeFrequency: 'monthly', priority: 0.85 },
    { url: `${BASE_URL}/features/online-booking`, lastModified: now, changeFrequency: 'monthly', priority: 0.85 },
    { url: `${BASE_URL}/features/custom-domain`, lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE_URL}/features/student-progress`, lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE_URL}/features/multi-instructor`, lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE_URL}/features/payments`, lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE_URL}/compare/google-calendar`, lastModified: now, changeFrequency: 'monthly', priority: 0.75 },
    { url: `${BASE_URL}/compare/paper-diary`, lastModified: now, changeFrequency: 'monthly', priority: 0.75 },
    { url: `${BASE_URL}/compare/calendly`, lastModified: now, changeFrequency: 'monthly', priority: 0.75 },
    { url: `${BASE_URL}/rss.xml`, lastModified: now, changeFrequency: 'daily', priority: 0.3 },
  ]

  let instructorPages: MetadataRoute.Sitemap = []
  try {
    const instructors = await prisma.provider.findMany({
      where: {
        approvalStatus: 'APPROVED',
        isActive: true,
        OR: [
          { subscriptionStatus: 'ACTIVE' },
          { subscriptionStatus: 'TRIAL', trialEndsAt: { gt: now } },
        ],
      },
      select: { id: true, customSlug: true },
    })
    const domainSuffix = BASE_URL.replace(/^https?:\/\//, '')
    instructorPages = instructors.map((i: { id: string; customSlug: string | null }) => {
      const slug = i.customSlug || i.id
      return {
        url: `https://${slug}.${domainSuffix}`,
        lastModified: now,
        changeFrequency: 'weekly' as const,
        priority: 0.8,
      }
    })
  } catch {
    // DB unavailable at build time — static pages only
  }

  let blogPages: MetadataRoute.Sitemap = []
  try {
    const posts = getAllPosts()
    blogPages = posts.map(post => ({
      url: `${BASE_URL}/blog/${post.slug}`,
      lastModified: new Date(post.date),
      changeFrequency: 'monthly' as const,
      priority: 0.75,
    }))
  } catch {
    // content dir unavailable — skip blog entries
  }

  let locationPages: MetadataRoute.Sitemap = []
  try {
    const { AU_STATES } = await import('@/lib/data/au-locations')
    locationPages.push({
      url: `${BASE_URL}/driving-lessons`,
      lastModified: now,
      changeFrequency: 'weekly' as const,
      priority: 0.9,
    })
    for (const state of AU_STATES) {
      locationPages.push({
        url: `${BASE_URL}/driving-lessons/${state.slug}`,
        lastModified: now,
        changeFrequency: 'weekly' as const,
        priority: 0.85,
      })
      for (const suburb of state.suburbs) {
        locationPages.push({
          url: `${BASE_URL}/driving-lessons/${state.slug}/${suburb.slug}`,
          lastModified: now,
          changeFrequency: 'weekly' as const,
          priority: 0.8,
        })
      }
    }
  } catch {
    // location data unavailable — skip
  }

  return [...staticPages, ...blogPages, ...instructorPages, ...locationPages]
}
