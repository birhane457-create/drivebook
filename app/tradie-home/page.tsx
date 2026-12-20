import type { Metadata } from 'next'
import { SUBSCRIPTION_PLANS } from '@/lib/config/subscriptions'
import { TRADIE_ROOT_DOMAIN } from '@/lib/utils/host-classification'
import TradieHero from '@/components/tradies/Hero'
import TradieVerticals from '@/components/tradies/Verticals'
import TradiePricingTiers from '@/components/tradies/PricingTiers'
import TradieTrustBand from '@/components/tradies/TrustBand'
import TradieFaq from '@/components/tradies/Faq'
import TradieCtaFooter from '@/components/tradies/CtaFooter'
import FeatureNav, { FeatureFooter } from '@/components/marketing/FeatureNav'


/**
 * DriveBook for Tradies landing — served for GET/HEAD '/' on the bare
 * drivebook.au host via middleware rewrite. Marketing surface only: every
 * account action links to the canonical marketplace domain.
 *
 * Renders the audience-aware FeatureNav/FeatureFooter chrome, so the landing
 * exposes the full tradie navigation (Features, Industries, Pricing and the
 * Register-your-trade-business CTA) on desktop and the hamburger menu on
 * mobile — the same navigation every shared feature page serves for this
 * audience.
 *
 * SEO: self-canonical on the tradie origin (no cross-domain duplication of the
 * marketplace landing copy), distinct title/description/OG, Organization +
 * SoftwareApplication JSON-LD only — LocalBusiness is intentionally omitted
 * because this page markets SaaS software, not a physical local business.
 */
export const dynamic = 'force-dynamic'

const TRADIE_ORIGIN = `https://${TRADIE_ROOT_DOMAIN}`

export async function generateMetadata(): Promise<Metadata> {
  return {
    metadataBase: new URL(TRADIE_ORIGIN),
    title: 'DriveBook for Tradies — Job Booking & Business Management Software',
    description:
      'Run your trade business on DriveBook: online job booking, quotes, reminders, receipts and an AI phone receptionist that answers every call while you are on the tools. Built for plumbers, electricians, beauty and tax professionals.',
    alternates: { canonical: TRADIE_ORIGIN },
    robots: { index: true, follow: true },
    openGraph: {
      type: 'website',
      locale: 'en_AU',
      url: TRADIE_ORIGIN,
      siteName: 'DriveBook for Tradies',
      title: 'DriveBook for Tradies — Booking & Business Management Software',
      description:
        'Online job booking, quotes, reminders, receipts and a 24/7 AI phone receptionist for Australian trade and service businesses.',
      images: [{ url: '/og-image.png', width: 1200, height: 630, alt: 'DriveBook for Tradies' }],
    },
    twitter: {
      card: 'summary_large_image',
      title: 'DriveBook for Tradies — Booking & Business Management Software',
      description: 'Job booking, quotes and an AI phone receptionist for Australian trade businesses.',
      images: ['/og-image.png'],
    },
  }
}

const REGISTER_URL = `https://${process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'drivebook.com.au'}/register/tradies`

export default function TradieHomePage() {
  const tiers = [
    {
      tier: 'Basic',
      monthlyPrice: SUBSCRIPTION_PLANS.BASIC.monthlyPrice,
      blurb: 'Bookings, calendar and email confirmations.',
    },
    {
      tier: 'Pro',
      monthlyPrice: SUBSCRIPTION_PLANS.PRO.monthlyPrice,
      blurb: 'Adds SMS reminders and the AI phone receptionist.',
    },
    {
      tier: 'Studio',
      monthlyPrice: SUBSCRIPTION_PLANS.STUDIO.monthlyPrice,
      blurb: 'Adds your own branded booking website address.',
    },
    {
      tier: 'Premium',
      monthlyPrice: SUBSCRIPTION_PLANS.PREMIUM.monthlyPrice,
      blurb: 'Full white-label business identity on one provider.',
    },
  ]

  const organizationLd = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'DriveBook',
    url: TRADIE_ORIGIN,
    description:
      'DriveBook provides booking and business management software for Australian trade and service businesses, with a built-in AI phone receptionist.',
    areaServed: { '@type': 'Country', name: 'Australia' },
  }
  const softwareLd = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'DriveBook for Tradies',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    url: TRADIE_ORIGIN,
    description:
      'Job booking, quoting, scheduling, receipts and an AI phone receptionist for plumbers, electricians, beauty and tax professionals.',
    offers: tiers.map(t => ({
      '@type': 'Offer',
      name: `${t.tier} plan`,
      price: String(t.monthlyPrice),
      priceCurrency: 'AUD',
      url: `${REGISTER_URL}`,
    })),
  }

  return (
    <div className="light min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50 text-gray-900">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareLd) }} />
      <FeatureNav />
      <TradieHero registerUrl={REGISTER_URL} />
      <TradieVerticals registerUrl={REGISTER_URL} />
      <TradieTrustBand />
      <TradiePricingTiers tiers={tiers} registerUrl={REGISTER_URL} />
      <TradieFaq />
      <TradieCtaFooter registerUrl={REGISTER_URL} />
      <FeatureFooter />
    </div>
  )
}
