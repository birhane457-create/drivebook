import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { CheckCircle, ChevronRight } from 'lucide-react'
import FeatureNav, { FeatureFooter } from '@/components/marketing/FeatureNav'
import {
  currentMarketingContext,
  FEATURE_PAGE_META,
  SHARED_FEATURE_SLUGS,
} from '@/lib/marketing/domain-config'
import { buildFeaturesIndexMetadata } from '@/lib/marketing/feature-metadata'

/**
 * Tradie capability overview (/features).
 *
 * The tradie audience gets a single index of every shared capability —
 * online booking, payments, customer records, calendar, analytics, custom
 * domain, marketing tools and the AI receptionist — with each card linking
 * to that capability's feature page and a registration CTA pointing at the
 * canonical marketplace registration endpoint.
 *
 * The marketplace audience keeps its existing Platform page as its single
 * capability overview: /features redirects to /platform there, so no
 * marketplace surface changes.
 */
export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeaturesIndexMetadata(ctx)
}

export default async function FeaturesOverviewPage() {
  const ctx = currentMarketingContext()

  // Marketplace audience: /platform remains the capability overview.
  if (ctx.audience !== 'tradies') {
    redirect('/platform')
  }

  const cards = SHARED_FEATURE_SLUGS.map((slug) => ({
    slug,
    title: FEATURE_PAGE_META[slug].tradies.title,
    description: FEATURE_PAGE_META[slug].tradies.description,
    href: `/features/${slug}`,
  }))

  return (
    <div className="light min-h-screen bg-background text-foreground">
      <FeatureNav />
      <main>
        <section className="px-4 pt-16 pb-12 text-center">
          <p className="text-xs font-semibold tracking-widest text-violet-600 uppercase mb-3">
            DriveBook for Tradies
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold bg-gradient-to-r from-violet-600 via-purple-600 to-pink-600 bg-clip-text text-transparent mb-4 max-w-3xl mx-auto">
            Everything your trade business runs on
          </h1>
          <p className="text-foreground/60 max-w-2xl mx-auto mb-8">
            One platform covers the whole job: customers book online, quotes and payments are recorded,
            your calendar stays accurate, your records stay complete, and an AI receptionist answers
            every call while you are on the tools.
          </p>
          <Link
            href={ctx.registerUrl}
            className="inline-flex items-center justify-center px-6 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 text-white font-semibold shadow-lg shadow-violet-500/25 hover:from-violet-500 hover:to-purple-500 transition"
          >
            Register your trade business →
          </Link>
        </section>
        <section className="px-4 pb-14 bg-white border-y border-gray-200">
          <div className="max-w-5xl mx-auto py-12 grid gap-4 sm:grid-cols-2">
            {cards.map((card) => (
              <Link
                key={card.slug}
                href={card.href}
                className="group rounded-2xl border border-gray-200 bg-slate-50 p-6 no-underline hover:border-violet-400 hover:bg-white transition"
              >
                <div className="flex items-start gap-3">
                  <CheckCircle className="w-5 h-5 text-violet-600 shrink-0 mt-1" />
                  <div>
                    <h2 className="text-lg font-bold text-gray-900 mb-2">{card.title}</h2>
                    <p className="text-sm text-gray-600 leading-relaxed">{card.description}</p>
                    <span className="inline-flex items-center gap-1 mt-4 text-sm font-semibold text-violet-700">
                      Explore this feature
                      <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
        <section className="px-4 py-12">
          <div className="max-w-3xl mx-auto text-center">
            <h2 className="text-xl font-semibold text-foreground mb-2">
              Every capability, one subscription
            </h2>
            <p className="text-sm text-foreground/60 mb-6">
              Register, verify your email, and your dashboard, calendar and AI receptionist line are
              provisioned on a free trial. Our team reviews new businesses within one to two business days.
            </p>
            <Link
              href={ctx.registerUrl}
              className="inline-flex items-center justify-center px-6 py-3 rounded-xl border border-violet-300 text-violet-700 font-semibold hover:bg-violet-50 transition"
            >
              Register as a trade business
            </Link>
          </div>
        </section>
      </main>
      <FeatureFooter />
    </div>
  )
}
