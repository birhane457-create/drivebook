// @vitest-environment jsdom
/**
 * DesktopDropdown component interaction tests.
 *
 * Tests mouse, keyboard and touch interaction for the accessible mega-menu:
 *   - Click trigger to open / close
 *   - Keyboard: Enter, Space, Escape, ArrowDown, ArrowUp
 *   - Click-outside closes the panel
 *   - Clicking a child link closes the panel
 *   - aria-expanded, aria-haspopup, aria-controls attributes
 *   - Group headings and all child destinations rendered correctly
 *   - See all features overview link present with correct href
 *   - No cross-audience leakage (marketplace items absent from tradie dropdown)
 */

import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import React from 'react'
import DesktopDropdown from '@/components/marketing/DesktopDropdown'
import type { MarketingNavItem } from '@/lib/marketing/domain-config'

afterEach(cleanup)

const featuresItem: MarketingNavItem = {
  label: 'Features',
  href: '/features',
  children: {
    groups: [
      {
        heading: 'Manage your business',
        items: [
          { label: 'Online Booking',      href: '/features/online-booking' },
          { label: 'Calendar & Scheduling', href: '/features/calendar' },
          { label: 'Customer Management', href: '/features/client-management' },
          { label: 'Payments',            href: '/features/payments' },
        ],
      },
      {
        heading: 'Grow your business',
        items: [
          { label: 'AI Receptionist',         href: '/features/ai-receptionist' },
          { label: 'Website & Custom Domain',  href: '/features/custom-domain' },
          { label: 'Marketing Tools',          href: '/features/marketing' },
          { label: 'Analytics',                href: '/features/analytics' },
        ],
      },
    ],
    overviewHref:  '/features',
    overviewLabel: 'See all features',
  },
}

function setup() {
  return render(React.createElement(DesktopDropdown, { item: featuresItem }))
}

// ─── Trigger attributes ───────────────────────────────────────────────────────

describe('DesktopDropdown — trigger attributes', () => {
  it('renders a button with aria-haspopup="true"', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    expect(btn.getAttribute('aria-haspopup')).toBe('true')
  })

  it('trigger initially has aria-expanded="false"', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    expect(btn.getAttribute('aria-expanded')).toBe('false')
  })

  it('trigger aria-controls references the panel id', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    expect(btn.getAttribute('aria-controls')).toBe('features-dropdown-panel')
  })

  it('panel is not rendered before the trigger is activated', () => {
    setup()
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })
})

// ─── Mouse interaction ────────────────────────────────────────────────────────

describe('DesktopDropdown — mouse interaction', () => {
  it('click opens the panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('click sets aria-expanded to "true"', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    expect(screen.getByRole('button', { name: /Features/i }).getAttribute('aria-expanded')).toBe('true')
  })

  it('second click closes the panel', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.click(btn)
    fireEvent.click(btn)
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
    expect(btn.getAttribute('aria-expanded')).toBe('false')
  })

  it('clicking a child link closes the panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    fireEvent.click(screen.getByText('Online Booking'))
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })

  it('clicking the See all features link closes the panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    fireEvent.click(screen.getByText(/See all features/))
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })
})

// ─── Keyboard interaction ─────────────────────────────────────────────────────

describe('DesktopDropdown — keyboard interaction', () => {
  it('Enter on trigger opens the panel', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.keyDown(btn, { key: 'Enter' })
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('Space on trigger opens the panel', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.keyDown(btn, { key: ' ' })
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('Escape closes the panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })

  it('ArrowDown moves focus to the first child link when panel is open', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.keyDown(btn, { key: 'Enter' })
    fireEvent.keyDown(btn, { key: 'ArrowDown' })
    const firstLink = document.querySelector('#features-dropdown-panel a') as HTMLElement
    expect(document.activeElement).toBe(firstLink)
  })

  it('ArrowDown / ArrowUp cycle through child links', () => {
    setup()
    fireEvent.keyDown(screen.getByRole('button', { name: /Features/i }), { key: 'Enter' })
    const panel = document.getElementById('features-dropdown-panel')!
    const links = Array.from(panel.querySelectorAll<HTMLElement>('a'))
    // Focus first link manually, then arrow down
    links[0].focus()
    fireEvent.keyDown(panel, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(links[1])
    // ArrowUp wraps to last from first
    links[0].focus()
    fireEvent.keyDown(panel, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(links[links.length - 1])
  })
})

// ─── Panel contents ───────────────────────────────────────────────────────────

describe('DesktopDropdown — panel contents', () => {
  function open() {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
  }

  it('renders both group headings', () => {
    open()
    expect(screen.getByText('Manage your business')).toBeTruthy()
    expect(screen.getByText('Grow your business')).toBeTruthy()
  })

  it('renders all eight capability links', () => {
    open()
    const links = ['Online Booking', 'Calendar & Scheduling', 'Customer Management', 'Payments',
                   'AI Receptionist', 'Website & Custom Domain', 'Marketing Tools', 'Analytics']
    for (const label of links) {
      expect(screen.getByText(label)).toBeTruthy()
    }
  })

  it('each child link has the correct href', () => {
    open()
    const cases: [string, string][] = [
      ['Online Booking',          '/features/online-booking'],
      ['AI Receptionist',         '/features/ai-receptionist'],
      ['Website & Custom Domain', '/features/custom-domain'],
      ['Analytics',               '/features/analytics'],
    ]
    for (const [label, href] of cases) {
      const link = screen.getByText(label).closest('a')
      expect(link?.getAttribute('href')).toBe(href)
    }
  })

  it('See all features link has href="/features"', () => {
    open()
    const overviewLink = screen.getByText(/See all features/).closest('a')
    expect(overviewLink?.getAttribute('href')).toBe('/features')
  })

  it('no marketplace navigation labels in the panel', () => {
    open()
    expect(screen.queryByText('For Instructors')).toBeNull()
    expect(screen.queryByText('Platform')).toBeNull()
    expect(screen.queryByText('Start Free Trial')).toBeNull()
  })
})

// ─── Touch interaction (pointer events) ──────────────────────────────────────

describe('DesktopDropdown — touch / pointer interaction', () => {
  it('pointerdown outside the container closes an open panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
    // Simulate tap outside
    fireEvent.pointerDown(document.body)
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })

  it('pointerdown inside the container does not close the panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    const panel = document.getElementById('features-dropdown-panel')!
    fireEvent.pointerDown(panel)
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })
})
