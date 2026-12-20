import Link from 'next/link'
import Logo from '@/components/Logo'
import MobileNavMenu from '@/components/marketing/MobileNavMenu'
import type { MarketingContext } from '@/lib/marketing/domain-config'

/**
 * Domain-specific marketing chrome (Stage 2).
 *
 * Marketplace pages keep their existing inline SiteHeader/SiteFooter markup —
 * this chrome renders only where an audience-specific shell is required: the
 * tradie homepage, industry pages on both hosts, and shared feature routes
 * when served on the tradie root. Nav, CTA labels, CTA destinations and footer
 * links all come from the central server-resolved MarketingContext — never
 * from client input.
 *
 * The header renders the same audience navigation on every breakpoint: the
 * full nav row at md and above, and the MobileNavMenu hamburger below md —
 * identical destinations, never a reduced subset.
 */
export function MarketingHeader({ ctx }: { ctx: MarketingContext }) {
  const rootHref = ctx.audience === 'tradies' ? ctx.canonicalOrigin : '/'
  const shortLabel = ctx.audience === 'tradies' ? 'Register' : 'Free Trial'
  return (
    <header className="border-b border-border bg-background/80 backdrop-blur-xl sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
        <Link href={rootHref} className="no-underline"><Logo size={34} dark /></Link>
        <div className="flex items-center gap-3">
          <nav className="hidden md:flex items-center gap-1 text-sm" aria-label="Main navigation">
            {ctx.navItems.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline"
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <Link
            href={ctx.primaryCta.href}
            className={`ml-2 bg-gradient-to-r ${ctx.primaryCta.gradient} text-white px-5 py-2 rounded-xl font-bold text-sm no-underline transition-all`}
          >
            {ctx.primaryCta.label}
          </Link>
          <MobileNavMenu
            items={ctx.navItems}
            cta={{
              label: ctx.primaryCta.label,
              shortLabel,
              href: ctx.primaryCta.href,
              grad: ctx.primaryCta.gradient,
            }}
          />
        </div>
      </div>
    </header>
  )
}

export function MarketingFooter({ ctx }: { ctx: MarketingContext }) {
  return (
    <footer className="border-t border-border py-10 mt-16 text-center text-foreground/40 text-sm">
      <p>
        © {new Date().getFullYear()} DriveBook ·{' '}
        <Link href={`${ctx.canonicalOrigin}/privacy`} className="hover:text-foreground/60 no-underline">Privacy</Link>
        {' · '}
        <Link href={`${ctx.canonicalOrigin}/terms`} className="hover:text-foreground/60 no-underline">Terms</Link>
        {ctx.audience === 'tradies' && (
          <>
            {' · '}
            <Link href={ctx.contactUrl} className="hover:text-foreground/60 no-underline">Contact</Link>
          </>
        )}
      </p>
    </footer>
  )
}

/**
 * Audience-specific server-side content block for shared feature routes.
 * Renders nothing on the marketplace audience (existing page content stands
 * unchanged) and renders the tradie framing + registration CTA on the tradie
 * root — proving per-domain SSR divergence for every shared route.
 */
export function FeatureAudienceNote({ ctx }: { ctx: MarketingContext }) {
  if (ctx.audience !== 'tradies') return null
  return (
    <section className="max-w-4xl mx-auto px-4 pt-10">
      <div className="rounded-2xl border border-violet-500/30 bg-violet-500/5 p-6 text-center">
        <p className="text-sm font-semibold text-violet-400">DriveBook for Tradies</p>
        <p className="text-sm text-foreground/70 mt-2 max-w-2xl mx-auto">
          This feature runs your trade business the same way it runs driving schools: the AI receptionist
          answers calls, jobs and quotes are captured, and your calendar and records stay complete. Register
          your plumbing, electrical, beauty or tax business on the DriveBook marketplace domain.
        </p>
        <Link
          href={ctx.registerUrl}
          className="inline-block mt-4 bg-gradient-to-r from-violet-600 to-purple-600 text-white px-6 py-2.5 rounded-xl font-semibold no-underline hover:from-violet-500 hover:to-purple-500 transition"
        >
          Register your trade business →
        </Link>
      </div>
    </section>
  )
}
