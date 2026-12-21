import { notFound, redirect } from 'next/navigation'
import Link from 'next/link'
import { CheckCircle, Clock } from 'lucide-react'
import {
  currentMarketingContext,
  INDUSTRY_MARKETING,
  COMING_SOON_INDUSTRY_COPY,
  isSupportedIndustrySlug,
  isComingSoonIndustrySlug,
  SUPPORTED_INDUSTRY_SLUGS,
} from '@/lib/marketing/domain-config'
import { buildIndustryMetadata } from '@/lib/marketing/feature-metadata'
import {
  MarketingHeader,
  MarketingFooter,
} from '@/components/marketing/MarketingChrome'
import type { Metadata } from 'next'

/**
 * Industry pages (Stage 2).
 *
 * Finding 2 correction: restricted to the tradie audience only.
 * On the marketplace host, 308-redirect to the tradie canonical origin so
 * driving-school visitors are never shown service-business industry marketing.
 * Unknown slugs notFound() on both hosts.
 */
export function generateStaticParams() {
  return [...SUPPORTED_INDUSTRY_SLUGS, 'builder', 'handyman', 'cleaner'].map((industry) => ({
    industry,
  }))
}

export async function generateMetadata({
  params,
}: {
  params: { industry: string }
}): Promise<Metadata> {
  const ctx = currentMarketingContext()
  const slug = params.industry
  if (ctx.audience !== 'tradies') {
    return { robots: { index: false } }
  }
  if (isSupportedIndustrySlug(slug)) {
    return buildIndustryMetadata(ctx, slug, INDUSTRY_MARKETING[slug])
  }
  if (isComingSoonIndustrySlug(slug)) {
    const name = COMING_SOON_INDUSTRY_COPY[slug].name
    return {
      title: `${name} software \u2014 coming soon | ${ctx.siteName}`,
      description: `${name} on DriveBook is coming soon. Join the waitlist and hear first when registration opens.`,
      robots: { index: false, follow: true },
      alternates: { canonical: `${ctx.canonicalOrigin}/industries/${slug}` },
    }
  }
  return { title: 'Industry not found' }
}

export default async function IndustryPage({
  params,
}: {
  params: { industry: string }
}) {
  const ctx = currentMarketingContext()
  const slug = params.industry

  if (!isSupportedIndustrySlug(slug) && !isComingSoonIndustrySlug(slug)) {
    notFound()
  }

  // Marketplace audience: redirect to the tradie canonical origin.
  // The middleware already handles the common case at the edge, but
  // this redirect catches any direct-access path that bypasses it.
  if (ctx.audience !== 'tradies') {
    redirect(`https://drivebook.au/industries/${slug}`)
  }

  if (isComingSoonIndustrySlug(slug)) {
    const copy = COMING_SOON_INDUSTRY_COPY[slug]
    return (
      <div className="light min-h-screen bg-background text-foreground">
        <MarketingHeader ctx={ctx} />
        <main className="max-w-2xl mx-auto px-4 py-20 text-center">
          <p className="text-xs font-semibold tracking-widest text-violet-600 uppercase mb-3">
            Coming soon
          </p>
          <h1 className="text-3xl font-bold text-foreground mb-4">
            {copy.name} on DriveBook
          </h1>
          <p className="text-foreground/60 mb-8">
            {copy.name} registration is not open yet. Join the waitlist and you will hear first
            when it launches. Registration for plumbing, electrical, beauty and tax businesses is
            available today.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              href={ctx.contactUrl}
              className="inline-flex items-center justify-center px-6 py-3 rounded-xl border border-gray-300 bg-white text-gray-800 font-semibold hover:border-violet-400 transition"
            >
              Join the {copy.name.toLowerCase()} waitlist
            </Link>
            <Link
              href="/industries/plumber"
              className="inline-flex items-center justify-center px-6 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 text-white font-semibold hover:from-violet-500 hover:to-purple-500 transition"
            >
              See a live industry page
            </Link>
          </div>
        </main>
        <MarketingFooter ctx={ctx} />
      </div>
    )
  }

  const industry = INDUSTRY_MARKETING[slug]
  const registerHref = `${ctx.registerUrl}?industry=${industry.registerQuery}`

  const serviceLd = {
    '@context': 'https://schema.org',
    '@type': 'Service',
    serviceType: `${industry.name} business management software`,
    provider: { '@type': 'Organization', name: 'DriveBook', url: ctx.canonicalOrigin },
    areaServed: { '@type': 'Country', name: 'Australia' },
    description: industry.subline,
    url: `${ctx.canonicalOrigin}/industries/${slug}`,
  }

  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(serviceLd) }} />
      <MarketingHeader ctx={ctx} />
      <main>
        <section className="px-4 pt-16 pb-12 text-center">
          <p className="text-xs font-semibold tracking-widest text-violet-600 uppercase mb-3">
            DriveBook for Tradies
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold bg-gradient-to-r from-violet-600 via-purple-600 to-pink-600 bg-clip-text text-transparent mb-4 max-w-3xl mx-auto">
            {industry.headline}
          </h1>
          <p className="text-foreground/60 max-w-2xl mx-auto mb-8">{industry.subline}</p>
          <Link
            href={registerHref}
            className="inline-flex items-center justify-center px-6 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 text-white font-semibold shadow-lg shadow-violet-500/25 hover:from-violet-500 hover:to-purple-500 transition"
          >
            Register your {industry.name.toLowerCase()} business →
          </Link>
        </section>
        <section className="px-4 pb-14 bg-white border-y border-gray-200">
          <div className="max-w-4xl mx-auto py-12 grid gap-4 sm:grid-cols-2">
            {industry.bullets.map((bullet) => (
              <div key={bullet} className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-slate-50 p-5">
                <CheckCircle className="w-5 h-5 text-violet-600 shrink-0 mt-0.5" />
                <p className="text-sm text-gray-800">{bullet}</p>
              </div>
            ))}
          </div>
        </section>
        <section className="px-4 py-12">
          <div className="max-w-3xl mx-auto text-center">
            <Clock className="w-8 h-8 text-violet-600 mx-auto mb-3" />
            <h2 className="text-xl font-semibold text-foreground mb-2">
              Free trial starts immediately
            </h2>
            <p className="text-sm text-foreground/60 mb-6">
              Register, verify your email, and your dashboard, calendar and AI receptionist line are
              provisioned on a free trial. Our team reviews new businesses within one to two business days.
            </p>
            <Link
              href={registerHref}
              className="inline-flex items-center justify-center px-6 py-3 rounded-xl border border-violet-300 text-violet-700 font-semibold hover:bg-violet-50 transition"
            >
              Register as a {industry.name.toLowerCase()} business
            </Link>
          </div>
        </section>
      </main>
      <MarketingFooter ctx={ctx} />
    </div>
  )
}
