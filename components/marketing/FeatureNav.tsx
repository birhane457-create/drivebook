import Link from 'next/link'
import Logo from '@/components/Logo'
import DesktopDropdown from '@/components/marketing/DesktopDropdown'
import MobileNavMenu from '@/components/marketing/MobileNavMenu'
import {
  currentMarketingContext,
  type MarketingContext,
} from '@/lib/marketing/domain-config'

/**
 * Audience-aware navigation for shared feature surfaces.
 *
 * Self-resolving: reads the host from the request headers server-side and
 * renders either marketplace or tradie navigation accordingly.
 *
 * Nav items and CTA come exclusively from lib/marketing/domain-config.ts —
 * this component defines no navigation arrays of its own.
 *
 * Desktop: flat Link for items without children; DesktopDropdown (accessible
 *   mega-menu, click/keyboard/touch) for items with children.
 * Mobile: MobileNavMenu with accordion expansion for items with children.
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

        {/* Desktop — flat links or dropdown, driven by ctx.navItems */}
        <nav className="hidden md:flex items-center gap-1 text-sm" aria-label="Main navigation">
          {ctx.navItems.map((item) =>
            item.children ? (
              <DesktopDropdown key={item.href} item={item} />
            ) : (
              <Link
                key={item.href}
                href={item.href}
                className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline"
              >
                {item.label}
              </Link>
            )
          )}
          <Link
            href={cta.href}
            className={`ml-2 bg-gradient-to-r ${cta.grad} text-white px-5 py-2 rounded-xl font-bold text-sm no-underline transition-all`}
          >
            {cta.label}
          </Link>
        </nav>

        {/* Mobile — hamburger with accordion for items that have children */}
        <MobileNavMenu items={ctx.navItems} cta={cta} />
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
