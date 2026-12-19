import type { Metadata } from 'next'
import type { MarketingContext, FeaturePageMeta } from '@/lib/marketing/domain-config'

/**
 * Host-aware metadata builder for shared feature routes.
 *
 * Marketplace output preserves each page's published title/description and
 * canonical/OG URL under the marketplace origin — byte-equivalent to the
 * previous static exports. Tradie-root output swaps in the tradie audience
 * copy and points canonical/OG at the tradie origin for the same path.
 */
export function buildFeatureMetadata(
  ctx: MarketingContext,
  featurePath: string,
  meta: FeaturePageMeta
): Metadata {
  const isTradie = ctx.audience === 'tradies'
  const copy = isTradie ? meta.tradies : meta.marketplace
  const url = `${ctx.canonicalOrigin}${featurePath}`
  return {
    title: copy.title,
    description: copy.description,
    openGraph: {
      title: copy.ogTitle,
      description: copy.ogDescription,
      url,
    },
    alternates: { canonical: url },
  }
}

/** Host-aware metadata builder for industry pages (both audiences served). */
export function buildIndustryMetadata(
  ctx: MarketingContext,
  slug: string,
  industry: { name: string; headline: string; subline: string }
): Metadata {
  const url = `${ctx.canonicalOrigin}/industries/${slug}`
  const isTradie = ctx.audience === 'tradies'
  const title = isTradie
    ? `${industry.headline} | DriveBook for Tradies`
    : `${industry.name} business management software — booking, quoting and AI receptionist | DriveBook`
  const description = isTradie
    ? industry.subline
    : `Run your ${industry.name.toLowerCase()} business on DriveBook: booking, quoting, reminders, records and an AI phone receptionist. Free trial for Australian service businesses.`
  return {
    title,
    description,
    openGraph: { title, description, url },
    alternates: { canonical: url },
  }
}
