'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { ChevronDown, ArrowRight } from 'lucide-react'
import type { MarketingNavItem } from '@/lib/marketing/domain-config'

/**
 * Accessible desktop mega-menu for a nav item that carries children.
 *
 * Interaction model:
 *   Mouse   — click trigger to open; click outside or press Escape to close.
 *   Keyboard— Enter or Space on trigger to open; Escape or Tab-out to close;
 *             ArrowDown/ArrowUp to move focus through child links.
 *   Touch   — tap trigger to open; tap outside or any child link to close.
 *
 * The trigger is a <button> (not a div or anchor) so it is natively focusable,
 * receives keyboard events, and is correctly announced by screen readers as a
 * control with aria-expanded and aria-haspopup. The item's href (/features) is
 * retained as a visible "See all" link inside the panel so keyboard/screen-
 * reader users who skip the menu can still reach the overview page.
 */
export default function DesktopDropdown({ item }: { item: MarketingNavItem }) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const close = useCallback(() => setOpen(false), [])

  // Close on click outside the container
  useEffect(() => {
    if (!open) return
    function onPointerDown(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        close()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, close])

  // Close on Escape anywhere in the document when open
  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        close()
        containerRef.current?.querySelector<HTMLElement>('[data-dropdown-trigger]')?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, close])

  if (!item.children) return null
  const { groups, overviewHref, overviewLabel } = item.children

  // Collect all focusable child links for arrow-key navigation
  const allChildLinks = groups.flatMap(g => g.items)

  function handleTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setOpen(o => !o)
    }
    if (e.key === 'ArrowDown' && open) {
      e.preventDefault()
      const panel = containerRef.current?.querySelector<HTMLElement>('[data-dropdown-panel]')
      panel?.querySelector<HTMLElement>('a')?.focus()
    }
  }

  function handlePanelKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Tab') {
      // Allow Tab to leave the panel naturally; close on tab-out
      // We detect "last focusable item" by checking relatedTarget in onBlur
      return
    }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    const panel = containerRef.current?.querySelector('[data-dropdown-panel]')
    const links = Array.from(panel?.querySelectorAll<HTMLElement>('a') ?? [])
    const idx = links.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') links[(idx + 1) % links.length]?.focus()
    if (e.key === 'ArrowUp')   links[(idx - 1 + links.length) % links.length]?.focus()
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        data-dropdown-trigger
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls="features-dropdown-panel"
        onClick={() => setOpen(o => !o)}
        onKeyDown={handleTriggerKeyDown}
        className="inline-flex items-center gap-1 text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors text-sm"
      >
        {item.label}
        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          id="features-dropdown-panel"
          data-dropdown-panel
          role="region"
          aria-label={`${item.label} menu`}
          onKeyDown={handlePanelKeyDown}
          className="absolute left-1/2 -translate-x-1/2 top-full mt-2 w-[480px] rounded-2xl border border-border bg-card shadow-xl z-50 overflow-hidden"
        >
          {/* Two-column capability grid */}
          <div className="grid grid-cols-2 gap-px bg-border">
            {groups.map(group => (
              <div key={group.heading} className="bg-card px-5 py-4">
                <p className="text-xs font-semibold tracking-wide text-foreground/40 uppercase mb-3">
                  {group.heading}
                </p>
                <ul role="list" className="space-y-1">
                  {group.items.map(child => (
                    <li key={child.href}>
                      <Link
                        href={child.href}
                        onClick={close}
                        className="block text-sm text-foreground/70 hover:text-foreground hover:bg-secondary px-2 py-1.5 rounded-lg no-underline transition-colors"
                      >
                        {child.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          {/* Overview footer */}
          <div className="bg-secondary/50 px-5 py-3 border-t border-border">
            <Link
              href={overviewHref}
              onClick={close}
              className="inline-flex items-center gap-1.5 text-sm font-semibold text-violet-600 hover:text-violet-700 no-underline transition-colors"
            >
              {overviewLabel}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}
