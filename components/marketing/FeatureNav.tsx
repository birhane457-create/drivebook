import Link from 'next/link'
import Logo from '@/components/Logo'
import MobileNavMenu from '@/components/marketing/MobileNavMenu'
import {
  currentMarketingContext,
  type MarketingContext,
} from '@/lib/marketing/domain-config'

/**
 * Audience-aware navigation for shared feature surfaces.
 *
 * Self-resolving: reads the host from the request headers server-side and
 * renders either marketplace or tradie navigation accordingly. Client-
 * supplied hostname values cannot influence the rendered navigation.
 *
 * Single source of truth: nav items, CTA label, destination and gradient all
 * come from the MarketingContext resolved by lib/marketing/domain-config.ts.
 * This component defines no navigation arrays of its own, so the landing,
 * shared feature pages and industry-page chrome can never drift apart.
 *
 * Desktop (md and above): full nav row with all audience items and CTA.
 * Mobile (below md): hamburger menu via MobileNavMenu exposing the identical
 * destinations — never a reduced subset.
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

  const navItems = ctx.navItems
  const cta = {
    label: ctx.primaryCta.label,
    shortLabel: isTradie ? 'Register' : 'Free Trial',
    href: ctx.primaryCta.href,
    grad: ctx.primaryCta.gradient,
  }

  return (
    <header className="border-b border-border bg-background/80 backdrop-blur-xl sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
        <Link href={rootHref} className="no-underline"><Logo size={34} dark /></Link>

        {/* Desktop navigation — full audience items from the central config */}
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
