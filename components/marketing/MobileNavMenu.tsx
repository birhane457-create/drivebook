'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Menu, X, ChevronDown } from 'lucide-react'
import type { MarketingNavItem } from '@/lib/marketing/domain-config'

export type { MarketingNavItem as MobileNavItem }

export interface MobileNavCta {
  label: string
  shortLabel: string
  href: string
  grad: string
}

/**
 * Mobile hamburger menu for audience-aware feature-page navigation.
 *
 * Receives the audience-resolved nav items and CTA as plain props from the
 * server-side FeatureNav / MarketingHeader — the audience cannot be influenced
 * from the client.
 *
 * Items with children render as an accordion: tapping the row toggles
 * visibility of the sub-links. The parent href (/features) is included as a
 * "See all …" link at the bottom of each accordion panel so it remains
 * reachable. Flat items render as direct links exactly as before.
 *
 * Accessibility:
 *   - Hamburger: aria-expanded, aria-controls="feature-mobile-nav", aria-label
 *   - Accordion trigger: aria-expanded, aria-controls="mobile-acc-<label>"
 *   - Any link click closes the whole menu (clean navigation state)
 */
export default function MobileNavMenu({
  items,
  cta,
}: {
  items: MarketingNavItem[]
  cta: MobileNavCta
}) {
  const [open, setOpen] = useState(false)
  const [expandedAccordion, setExpandedAccordion] = useState<string | null>(null)

  function closeAll() {
    setOpen(false)
    setExpandedAccordion(null)
  }

  function toggleAccordion(label: string) {
    setExpandedAccordion(prev => (prev === label ? null : label))
  }

  return (
    <div className="md:hidden">
      <button
        onClick={() => setOpen(o => !o)}
        aria-label={open ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={open}
        aria-controls="feature-mobile-nav"
        className="p-2 rounded-lg text-foreground hover:bg-secondary transition-colors"
      >
        {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
      </button>

      {open && (
        <div
          id="feature-mobile-nav"
          className="absolute top-full left-0 right-0 bg-card border-b border-border shadow-lg z-50 px-4 py-4 space-y-1"
        >
          {items.map((item) =>
            item.children ? (
              /* Accordion item */
              <div key={item.href}>
                <button
                  type="button"
                  aria-expanded={expandedAccordion === item.label}
                  aria-controls={`mobile-acc-${item.label.toLowerCase().replace(/\s+/g, '-')}`}
                  onClick={() => toggleAccordion(item.label)}
                  className="w-full flex items-center justify-between text-foreground/70 hover:text-foreground px-3 py-2.5 rounded-lg hover:bg-secondary transition-colors text-sm font-medium text-left"
                >
                  {item.label}
                  <ChevronDown
                    className={`h-4 w-4 transition-transform duration-200 ${expandedAccordion === item.label ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>

                {expandedAccordion === item.label && (
                  <div
                    id={`mobile-acc-${item.label.toLowerCase().replace(/\s+/g, '-')}`}
                    className="mt-1 ml-3 pl-3 border-l-2 border-violet-200 space-y-0.5"
                  >
                    {item.children.groups.map(group => (
                      <div key={group.heading}>
                        <p className="text-xs font-semibold tracking-wide text-foreground/40 uppercase px-2 pt-2 pb-1">
                          {group.heading}
                        </p>
                        {group.items.map(child => (
                          <Link
                            key={child.href}
                            href={child.href}
                            onClick={closeAll}
                            className="block text-sm text-foreground/70 hover:text-foreground px-2 py-2 rounded-lg hover:bg-secondary transition-colors no-underline"
                          >
                            {child.label}
                          </Link>
                        ))}
                      </div>
                    ))}
                    {/* Overview footer link */}
                    <Link
                      href={item.children.overviewHref}
                      onClick={closeAll}
                      className="block text-sm font-semibold text-violet-600 hover:text-violet-700 px-2 py-2 rounded-lg hover:bg-secondary transition-colors no-underline"
                    >
                      {item.children.overviewLabel} →
                    </Link>
                  </div>
                )}
              </div>
            ) : (
              /* Flat item */
              <Link
                key={item.href}
                href={item.href}
                onClick={closeAll}
                className="block text-foreground/70 hover:text-foreground px-3 py-2.5 rounded-lg hover:bg-secondary transition-colors no-underline text-sm font-medium"
              >
                {item.label}
              </Link>
            )
          )}
          <Link
            href={cta.href}
            onClick={closeAll}
            className={`block bg-gradient-to-r ${cta.grad} text-white px-5 py-3 rounded-xl font-bold text-sm no-underline text-center mt-3 transition-all`}
          >
            {cta.label}
          </Link>
        </div>
      )}
    </div>
  )
}
