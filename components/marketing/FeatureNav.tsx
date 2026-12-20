import Link from 'next/link'
import Logo from '@/components/Logo'
import MobileNavMenu from '@/components/marketing/MobileNavMenu'
import {
  currentMarketingContext,
  type MarketingContext,
} from '@/lib/marketing/domain-config'

/**
 * Audience-aware navigation for shared feature pages.
 *
 * Self-resolving: reads the host from the request headers server-side and
 * renders either marketplace or tradie navigation accordingly. Client-
 * supplied hostname values cannot influence the rendered navigation.
 *
 * Desktop (md and above): full nav row with all audience items and CTA.
 * Mobile (below md): hamburger menu via MobileNavMenu client component,
 * exposing every navigation destination for the active audience — the same
 * items and CTA as desktop, not a reduced subset.
 *
 * Marketplace host (drivebook.com.au): Logo, For Instructors, Platform,
 * Blog and Start Free Trial CTA — identical items and destinations to the
 * Stage 1 baseline.
 *
 * Tradie host (drivebook.au): Logo linking to the tradie landing,
 * Features, Industries, Pricing and a Register-your-trade-business CTA
 * pointing to the canonical marketplace registration endpoint.
 */
export default function FeatureNav() {
  const ctx = currentMarketingContext()
  return <NavContent ctx={ctx} />
}

export function FeatureFooter() {
  const ctx = currentMarketingContext()
  return <FooterContent ctx={ctx} />
}

/** Exported for unit-test rendered-output assertions only. Not part of the public API. */
export function NavContent({ ctx }: { ctx: MarketingContext }) {
  const isTradie = ctx.audience === 'tradies'
  const rootHref = isTradie ? ctx.canonicalOrigin : '/'

  const navItems = isTradie
    ? [
        { label: 'Features', href: '/features/ai-receptionist' },
        { label: 'Industries', href: '/industries/plumber' },
        { label: 'Pricing', href: '/#pricing' },
      ]
    : [
        { label: 'For Instructors', href: '/for-instructors' },
        { label: 'Platform', href: '/platform' },
        { label: 'Blog', href: '/blog' },
      ]

  const cta = isTradie
    ? {
        label: 'Register your trade business',
        shortLabel: 'Register',
        href: ctx.registerUrl,
        grad: 'from-violet-600 to-purple-600',
      }
    : {
        label: 'Start Free Trial',
        shortLabel: 'Free Trial',
        href: '/teach-with-drivebook',
        grad: 'from-pink-600 to-violet-600',
      }

  return (
    <header className="border-b border-border bg-background/80 backdrop-blur-xl sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
        <Link href={rootHref} className="no-underline"><Logo size={34} dark /></Link>

        {/* Desktop navigation — full audience items, unchanged */}
        <nav className="hidden md:flex items-center gap-1 text-sm" aria-label="Main navigation">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline"
            >
              {item.label}
            </Link>
          ))}
          <Link
            href={cta.href}
            className={`ml-2 bg-gradient-to-r ${cta.grad} text-white px-5 py-2 rounded-xl font-bold text-sm no-underline transition-all`}
          >
            {cta.label}
          </Link>
        </nav>

        {/* Mobile navigation — hamburger menu exposing all destinations */}
        <MobileNavMenu items={navItems} cta={cta} />
      </div>
    </header>
  )
}

/** Exported for unit-test rendered-output assertions only. Not part of the public API. */
export function FooterContent({ ctx }: { ctx: MarketingContext }) {
  const base = ctx.canonicalOrigin
  return (
    <footer className="border-t border-border py-10 mt-16 text-center text-foreground/40 text-sm">
      <p>
        &copy; {new Date().getFullYear()} DriveBook &middot;{' '}
        <Link href={`${base}/privacy`} className="hover:text-foreground/60 no-underline">Privacy</Link>
        {' '}&middot;{' '}
        <Link href={`${base}/terms`} className="hover:text-foreground/60 no-underline">Terms</Link>
        {ctx.audience === 'tradies' && (
          <>
            {' '}&middot;{' '}
            <Link href={ctx.contactUrl} className="hover:text-foreground/60 no-underline">Contact</Link>
          </>
        )}
      </p>
    </footer>
  )
}
