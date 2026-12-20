import { headers } from 'next/headers'
import {
  classifyPlatformHost,
  TRADIE_ROOT_DOMAIN,
  type PlatformHostClass,
} from '@/lib/utils/host-classification'

/**
 * Central, SERVER-RESOLVED domain marketing configuration (Stage 2).
 *
 * One shared product, two audience experiences:
 *   - MARKETPLACE_ROOT (drivebook.com.au): driving instructor marketplace and
 *     driving-school SaaS audience. Canonical homepage and all Stage 1
 *     marketplace surfaces are unchanged.
 *   - TRADIE_ROOT (drivebook.au): tradies and broader service-business SaaS
 *     audience.
 *
 * Resolution reads ONLY the request Host header via the Stage 1 host
 * classifier. Client-supplied hostname, source-domain or business-model values
 * are never consulted, never accepted as props, and never influence routing
 * or copy selection. CUSTOM, TRADIE_UNSUPPORTED and TRADIE_WWW hosts resolve
 * to null: middleware already redirects or 404s them, and marketing pages fall
 * back to the marketplace audience defensively.
 */

export type MarketingAudience = 'marketplace' | 'tradies'

/** A single child link inside a nav dropdown/accordion. */
export interface NavChild { label: string; href: string }

export interface MarketingNavItem {
  label: string
  href: string
  /**
   * When present, this nav item renders as a dropdown (desktop) / accordion
   * (mobile) rather than a plain link. `href` remains the overview destination
   * reachable when the dropdown is bypassed (direct URL entry, keyboard users
   * who skip the menu, screen readers following the trigger link).
   */
  children?: {
    groups: { heading: string; items: NavChild[] }[]
    /** "See all …" footer link shown at the bottom of the dropdown panel. */
    overviewHref: string
    overviewLabel: string
  }
}
export interface MarketingCta { label: string; href: string; gradient: string }

export interface MarketingContext {
  audience: MarketingAudience
  hostClass: PlatformHostClass
  canonicalOrigin: string
  siteName: string
  navItems: MarketingNavItem[]
  primaryCta: MarketingCta
  registerUrl: string
  contactUrl: string
}

const MARKETPLACE_ORIGIN = () =>
  process.env.NEXTAUTH_URL?.startsWith('http')
    ? process.env.NEXTAUTH_URL.replace(/\/$/, '')
    : `https://${process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'drivebook.com.au'}`

const TRADIE_ORIGIN = () => `https://${TRADIE_ROOT_DOMAIN}`

function marketplaceContext(hostClass: PlatformHostClass): MarketingContext {
  const origin = MARKETPLACE_ORIGIN()
  return {
    audience: 'marketplace',
    hostClass,
    canonicalOrigin: origin,
    siteName: 'DriveBook',
    navItems: [
      { label: 'For Instructors', href: '/for-instructors' },
      { label: 'Platform', href: '/platform' },
      { label: 'Blog', href: '/blog' },
    ],
    primaryCta: {
      label: 'Start Free Trial',
      href: '/teach-with-drivebook',
      gradient: 'from-pink-600 to-violet-600',
    },
    registerUrl: '/register',
    contactUrl: '/contact',
  }
}

function tradiesContext(hostClass: PlatformHostClass): MarketingContext {
  const marketplace = MARKETPLACE_ORIGIN()
  const tradie = TRADIE_ORIGIN()
  return {
    audience: 'tradies',
    hostClass,
    canonicalOrigin: tradie,
    siteName: 'DriveBook for Tradies',
    navItems: [
      { label: 'Industries', href: '/industries/plumber' },
      {
        label: 'Features',
        href: '/features',
        children: {
          groups: [
            {
              heading: 'Manage your business',
              items: [
                { label: 'Online Booking',         href: '/features/online-booking' },
                { label: 'Calendar & Scheduling',  href: '/features/calendar' },
                { label: 'Customer Management',    href: '/features/client-management' },
                { label: 'Payments',               href: '/features/payments' },
              ],
            },
            {
              heading: 'Grow your business',
              items: [
                { label: 'AI Receptionist',         href: '/features/ai-receptionist' },
                { label: 'Website & Custom Domain', href: '/features/custom-domain' },
                { label: 'Marketing Tools',         href: '/features/marketing' },
                { label: 'Analytics',               href: '/features/analytics' },
              ],
            },
          ],
          overviewHref:  '/features',
          overviewLabel: 'See all features',
        },
      },
      { label: 'Pricing', href: '/#pricing' },
    ],
    primaryCta: {
      label: 'Register your trade business',
      href: `${marketplace}/register/tradies`,
      gradient: 'from-violet-600 to-purple-600',
    },
    registerUrl: `${marketplace}/register/tradies`,
    contactUrl: `${marketplace}/contact`,
  }
}

/**
 * Pure resolver — testable without a request. Accepts the Stage 1 platform
 * host class, never a raw client string.
 */
export function resolveMarketingContext(hostClass: PlatformHostClass): MarketingContext {
  if (hostClass === 'TRADIE_ROOT') return tradiesContext(hostClass)
  // Defensive fallback for CUSTOM / TRADIE_UNSUPPORTED / TRADIE_WWW hosts that
  // somehow reach a marketing page: marketplace copy, marketplace canonical.
  return marketplaceContext(hostClass)
}

/** Server resolver used by page components and generateMetadata. */
export function currentMarketingContext(): MarketingContext {
  const hostname = headers().get('host') ?? ''
  return resolveMarketingContext(classifyPlatformHost(hostname))
}

// ─── Shared feature-page copy ────────────────────────────────────────────────
/**
 * Every shared feature route renders audience-specific SERVER-SIDE content:
 * the marketplace entry preserves the page's exact published title and
 * description; the tradie entry is written for service businesses. Canonical
 * and OG URLs are produced per host by buildFeatureMetadata.
 */
export interface FeaturePageMeta {
  marketplace: { title: string; description: string; ogTitle: string; ogDescription: string }
  tradies: { title: string; description: string; ogTitle: string; ogDescription: string }
}

export const SHARED_FEATURE_SLUGS = [
  'ai-receptionist',
  'analytics',
  'calendar',
  'client-management',
  'custom-domain',
  'marketing',
  'online-booking',
  'payments',
] as const

/** Feature routes exclusive to drivebook.com.au (driving-audience only). */
export const MARKETPLACE_EXCLUSIVE_FEATURE_PATHS = [
  '/features/student-progress',
  '/features/multi-instructor',
] as const

export const FEATURE_PAGE_META: Record<string, FeaturePageMeta> = {
  'ai-receptionist': {
    marketplace: {
      title: 'AI Phone Receptionist for Driving Schools — 24/7 Booking Automation',
      description:
        "DriveBook's AI receptionist answers every call, checks your live calendar, books the lesson, and sends an SMS confirmation — while you're teaching. No missed calls. No lost bookings.",
      ogTitle: 'AI Phone Receptionist for Driving Schools | DriveBook',
      ogDescription: 'Answer every call 24/7 with AI. Books lessons, sends confirmations, never misses a booking. For driving instructors in Australia.',
    },
    tradies: {
      title: 'AI Phone Receptionist for Trade & Service Businesses — Answer Every Call',
      description:
        "While you're on the tools, DriveBook's AI receptionist answers every call, captures the job details, lodges callbacks and books work straight into your calendar.",
      ogTitle: 'AI Phone Receptionist for Tradies | DriveBook',
      ogDescription: 'Never miss a job to voicemail again. AI answers 24/7, captures quote requests and books jobs for Australian trade businesses.',
    },
  },
  'online-booking': {
    marketplace: {
      title: 'Online Booking for Driving Instructors — Ditch the Phone Tag',
      description:
        'DriveBook gives driving instructors a professional online booking page with real-time availability, instant confirmation, and automatic payment collection. No calls, no back-and-forth.',
      ogTitle: 'Online Booking for Driving Instructors | DriveBook',
      ogDescription: 'Real-time availability, instant booking confirmation, automatic payment. Online booking software built for Australian driving instructors.',
    },
    tradies: {
      title: 'Online Job Booking for Tradies — Real Availability, Instant Confirmation',
      description:
        'Give customers a professional booking page showing your real availability. Jobs confirm instantly with reminders and receipts — no phone tag, no double-bookings.',
      ogTitle: 'Online Job Booking for Tradies | DriveBook',
      ogDescription: 'Real-time availability, instant confirmation and automatic reminders for Australian trade and service businesses.',
    },
  },
  'custom-domain': {
    marketplace: {
      title: 'Custom Domain for Driving Instructors — Your Own Website in Minutes',
      description:
        'Connect your own domain to DriveBook and give students a professional booking website at your own web address. No website builder. No developer. Ready in under 30 minutes.',
      ogTitle: 'Custom Domain for Driving Instructors | DriveBook',
      ogDescription: 'Point your own domain to DriveBook. Get a professional booking website at your own web address — no developer required.',
    },
    tradies: {
      title: 'Your Own Business Website — Connect Your Domain in Minutes',
      description:
        'Put your booking page on your own business domain with your branding, services and live availability. No website builder, no developer, SSL included.',
      ogTitle: 'Your Own Business Website for Tradies | DriveBook',
      ogDescription: 'Connect your own domain and get a professional booking website for your trade business — no developer required.',
    },
  },
  payments: {
    marketplace: {
      title: 'Online Payments for Driving Instructors — Wallet, Packages & Payouts | DriveBook',
      description:
        'DriveBook handles all payment collection, lesson packages, weekly instructor payouts, and refunds. Students pay upfront. You get paid automatically. Powered by Stripe.',
      ogTitle: 'Payment System for Driving Instructors | DriveBook',
      ogDescription: 'Upfront lesson payments, prepaid packages, automatic weekly payouts. No invoice chasing. Powered by Stripe.',
    },
    tradies: {
      title: 'Payments for Trade Businesses — Quotes, Records & Weekly Payouts',
      description:
        'Record quotes and completed jobs, issue receipts and receive weekly payouts automatically. Stripe-powered records keep your books clean without paperwork.',
      ogTitle: 'Payments & Records for Tradies | DriveBook',
      ogDescription: 'Quotes, receipts, job records and automatic weekly payouts for Australian trade businesses.',
    },
  },
  analytics: {
    marketplace: {
      title: 'Driving School Analytics — Revenue, Lessons & Student Insights',
      description: 'Track revenue, completed lessons, no-shows and student progress from one dashboard built for driving instructors.',
      ogTitle: 'Analytics for Driving Instructors | DriveBook',
      ogDescription: 'Revenue, lesson and student insights for Australian driving instructors.',
    },
    tradies: {
      title: 'Business Analytics for Tradies — Jobs, Revenue & Trends',
      description: 'See job volumes, revenue trends, quote conversion and busiest services from one dashboard built for trade businesses.',
      ogTitle: 'Business Analytics for Tradies | DriveBook',
      ogDescription: 'Job, revenue and quote insights for Australian service businesses.',
    },
  },
  calendar: {
    marketplace: {
      title: 'Smart Calendar for Driving Instructors — Availability & Reminders',
      description: 'Set working hours, buffers and availability once. Bookings, reminders and reschedules update your calendar automatically.',
      ogTitle: 'Calendar for Driving Instructors | DriveBook',
      ogDescription: 'Availability, reminders and rescheduling handled automatically.',
    },
    tradies: {
      title: 'Job Calendar for Tradies — Availability, Buffers & Reminders',
      description: 'Define working hours and travel buffers once. Booked jobs, reminders and reschedules keep your schedule accurate automatically.',
      ogTitle: 'Job Calendar for Tradies | DriveBook',
      ogDescription: 'Availability, buffers and reminders for service businesses.',
    },
  },
  'client-management': {
    marketplace: {
      title: 'Student Management for Driving Instructors — Records & History',
      description: 'Every student record, lesson history and note in one place — searchable and always current.',
      ogTitle: 'Student Management | DriveBook',
      ogDescription: 'Student records, history and notes for driving instructors.',
    },
    tradies: {
      title: 'Customer Management for Tradies — Records & Job History',
      description: 'Every customer record, job history and note in one place — searchable, always current, ready at renewal time.',
      ogTitle: 'Customer Management for Tradies | DriveBook',
      ogDescription: 'Customer records and job history for service businesses.',
    },
  },
  marketing: {
    marketplace: {
      title: 'Marketing Tools for Driving Instructors — Flyers & Business Cards',
      description: 'Generate branded flyers and business cards from your DriveBook profile and booking link.',
      ogTitle: 'Marketing Tools | DriveBook',
      ogDescription: 'Branded flyers and cards for driving instructors.',
    },
    tradies: {
      title: 'Marketing Tools for Tradies — Flyers & Business Cards',
      description: 'Generate branded flyers and business cards from your business profile and booking link.',
      ogTitle: 'Marketing Tools for Tradies | DriveBook',
      ogDescription: 'Branded flyers and cards for service businesses.',
    },
  },
}

// ─── Industry pages ──────────────────────────────────────────────────────────
export interface IndustryMarketing {
  slug: string
  name: string
  headline: string
  subline: string
  bullets: string[]
  registerQuery: string
}

export const SUPPORTED_INDUSTRY_SLUGS = ['plumber', 'electrician', 'beauty', 'tax'] as const
export const COMING_SOON_INDUSTRY_SLUGS = ['builder', 'handyman', 'cleaner'] as const

export const INDUSTRY_MARKETING: Record<string, IndustryMarketing> = {
  plumber: {
    slug: 'plumber',
    name: 'Plumbing',
    headline: 'Plumbing job booking software with an AI receptionist',
    subline: 'Capture every callout enquiry, quote request and installation booking while you are on the tools.',
    bullets: [
      'AI receptionist answers every call 24/7 and captures callback details',
      'Quote requests lodged with name, number and reason — never lost',
      'Live job calendar with travel buffers and working hours',
      'Customer records with full job history for repeat callouts',
    ],
    registerQuery: 'plumber',
  },
  electrician: {
    slug: 'electrician',
    name: 'Electrical',
    headline: 'Electrical job booking software with an AI receptionist',
    subline: 'Book installs, repairs and inspections around your jobs without touching the phone.',
    bullets: [
      'AI receptionist answers every call and lodges quote requests',
      'Online booking page with real availability and instant confirmation',
      'Automatic SMS reminders reduce no-shows',
      'Job records and receipts kept tidy for every customer',
    ],
    registerQuery: 'electrician',
  },
  beauty: {
    slug: 'beauty',
    name: 'Beauty & personal care',
    headline: 'Appointment booking software for beauty professionals',
    subline: 'Fill your appointment book with online booking, reminders and an AI receptionist that never misses a call.',
    bullets: [
      'Clients book online from your real availability',
      'AI receptionist answers calls and books appointments 24/7',
      'Automatic SMS reminders cut no-shows',
      'Service records and receipts for every client',
    ],
    registerQuery: 'beauty',
  },
  tax: {
    slug: 'tax',
    name: 'Tax & accounting',
    headline: 'Consultation booking software for tax professionals',
    subline: 'Book consultations, capture client intake and keep every engagement recorded cleanly.',
    bullets: [
      'Clients book consultations from your live availability',
      'AI receptionist captures callback details outside office hours',
      'Automatic confirmations and reminders',
      'Clean records for every client engagement',
    ],
    registerQuery: 'tax',
  },
}

export const COMING_SOON_INDUSTRY_COPY: Record<string, { slug: string; name: string }> = {
  builder: { slug: 'builder', name: 'Building & construction' },
  handyman: { slug: 'handyman', name: 'Handyman services' },
  cleaner: { slug: 'cleaner', name: 'Cleaning services' },
}

export function isSupportedIndustrySlug(slug: string): boolean {
  return (SUPPORTED_INDUSTRY_SLUGS as readonly string[]).includes(slug)
}

export function isComingSoonIndustrySlug(slug: string): boolean {
  return (COMING_SOON_INDUSTRY_SLUGS as readonly string[]).includes(slug)
}
