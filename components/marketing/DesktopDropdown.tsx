'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { ChevronDown, ArrowRight } from 'lucide-react'
import type { MarketingNavItem } from '@/lib/marketing/domain-config'

/**
 * Accessible desktop mega-menu implementing the W3C WAI-ARIA APG
 * Disclosure Navigation pattern.
 * https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/examples/disclosure-navigation/
 *
 * The trigger is a <button> with aria-expanded and aria-controls. The panel
 * contains ordinary <a> links — no role="menu", no role="menuitem",
 * no aria-haspopup. Screen readers see it as a disclosure button that shows a
 * navigation region containing links, not as a menu widget.
 *
 * Interaction model:
 *   Mouse   — click trigger to toggle; click outside to close.
 *   Keyboard— Enter or Space on trigger to toggle; Escape to close and return
 *             focus to trigger; ArrowDown/ArrowUp to move between child links;
 *             Tab from last link / Shift+Tab from trigger closes and moves
 *             focus out naturally (focus-leave close).
 *   Touch   — tap trigger to toggle; pointerdown outside to close.
 *
 * Focus-leave behaviour:
 *   The container div handles onBlur. When focus moves to any element that
 *   is NOT inside the container, the panel closes. This is detected via
 *   relatedTarget on the blur event. Focus moving between the trigger and
 *   child links does not trigger a close because relatedTarget stays inside
 *   the container.
 */
export default function DesktopDropdown({ item }: { item: MarketingNavItem }) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef   = useRef<HTMLButtonElement>(null)

  const close = useCallback(() => setOpen(false), [])

  // Close on pointerdown outside the container (mouse and touch)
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

  // Close on Escape anywhere in the document when open; restore focus to trigger
  useEffect(() => {
    if (!open) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        close()
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, close])

  if (!item.children) return null
  const { groups, overviewHref, overviewLabel } = item.children

  // ── Focus-leave: close when focus exits the container ──────────────────────
  // onBlur on the container fires whenever any descendant loses focus.
  // relatedTarget is the element that is receiving focus.
  // If relatedTarget is null (focus left the page) or outside the container,
  // close the panel. Use a short timeout so that the new activeElement
  // settles before we evaluate — without it, clicking a child link in the
  // same container would see relatedTarget briefly as null in some browsers.
  function handleBlur(e: React.FocusEvent<HTMLDivElement>) {
    const relatedTarget = e.relatedTarget as Node | null
    if (relatedTarget && containerRef.current?.contains(relatedTarget)) {
      // Focus stayed inside — do not close
      return
    }
    // Schedule to allow React's synthetic event to settle
    setTimeout(() => {
      if (containerRef.current && !containerRef.current.contains(document.activeElement)) {
        close()
      }
    }, 0)
  }

  function handleTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setOpen(o => !o)
    }
    if (e.key === 'ArrowDown' && open) {
      e.preventDefault()
      containerRef.current?.querySelector<HTMLElement>('[data-dropdown-panel] a')?.focus()
    }
  }

  function handlePanelKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    const links = Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>('[data-dropdown-panel] a') ?? []
    )
    const idx = links.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') links[(idx + 1) % links.length]?.focus()
    if (e.key === 'ArrowUp')   links[(idx - 1 + links.length) % links.length]?.focus()
  }

  return (
    <div
      ref={containerRef}
      className="relative"
      onBlur={handleBlur}
    >
      <button
        ref={triggerRef}
        data-dropdown-trigger
        type="button"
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
          aria-label={`${item.label} navigation`}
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
