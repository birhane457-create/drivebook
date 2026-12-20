'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Menu, X } from 'lucide-react'

export interface MobileNavItem {
  label: string
  href: string
}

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
 * server-side FeatureNav component — the audience cannot be influenced from
 * the client. Implements open/close toggle with accessibility attributes
 * (aria-expanded, aria-controls, aria-label) and responsive md:hidden
 * visibility matching the existing marketplace mobile-nav patterns.
 */
export default function MobileNavMenu({
  items,
  cta,
}: {
  items: MobileNavItem[]
  cta: MobileNavCta
}) {
  const [open, setOpen] = useState(false)

  return (
    <div className="md:hidden">
      <button
        onClick={() => setOpen(!open)}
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
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setOpen(false)}
              className="block text-foreground/70 hover:text-foreground px-3 py-2.5 rounded-lg hover:bg-secondary transition-colors no-underline text-sm font-medium"
            >
              {item.label}
            </Link>
          ))}
          <Link
            href={cta.href}
            onClick={() => setOpen(false)}
            className={`block bg-gradient-to-r ${cta.grad} text-white px-5 py-3 rounded-xl font-bold text-sm no-underline text-center mt-3 transition-all`}
          >
            {cta.label}
          </Link>
        </div>
      )}
    </div>
  )
}
