// @vitest-environment jsdom
/**
 * DesktopDropdown component interaction tests.
 *
 * Implements the W3C WAI-ARIA APG Disclosure Navigation pattern:
 * https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/examples/disclosure-navigation/
 *
 * Tests:
 *   - Correct ARIA semantics (aria-expanded, aria-controls; NO aria-haspopup,
 *     NO role="menu", ordinary <a> links in the panel)
 *   - Mouse: click to open/close, click outside, child link closes
 *   - Keyboard: Enter/Space, Escape (with focus restoration), ArrowDown/ArrowUp
 *   - Focus-leave: Tab out closes; Shift+Tab from trigger closes; focus moving
 *     within the open dropdown does NOT close it
 *   - Touch/pointer: pointerdown outside closes
 *   - Panel contents: group headings, all eight links, correct hrefs, overview link
 *   - No cross-audience leakage
 */

import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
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
          { label: 'Online Booking',        href: '/features/online-booking' },
          { label: 'Calendar & Scheduling', href: '/features/calendar' },
          { label: 'Customer Management',   href: '/features/client-management' },
          { label: 'Payments',              href: '/features/payments' },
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

// Helpers — panel links in DOM order (child links then overview link)
function getPanelLinks() {
  const panel = document.getElementById('features-dropdown-panel')!
  return Array.from(panel.querySelectorAll<HTMLElement>('a'))
}

// ─── ARIA semantics (Disclosure Navigation pattern) ───────────────────────────

describe('DesktopDropdown — ARIA semantics', () => {
  it('trigger is a <button>', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    expect(btn.tagName).toBe('BUTTON')
  })

  it('trigger has aria-expanded="false" initially', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    expect(btn.getAttribute('aria-expanded')).toBe('false')
  })

  it('trigger has aria-controls referencing the panel id', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    expect(btn.getAttribute('aria-controls')).toBe('features-dropdown-panel')
  })

  it('trigger does NOT carry aria-haspopup (Disclosure pattern, not menu-button)', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    expect(btn.hasAttribute('aria-haspopup')).toBe(false)
  })

  it('panel is not in the DOM before the trigger is activated', () => {
    setup()
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })

  it('panel after open: has role="region" and accessible name', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    const panel = document.getElementById('features-dropdown-panel')!
    expect(panel.getAttribute('role')).toBe('region')
    expect(panel.getAttribute('aria-label')).toBeTruthy()
  })

  it('panel after open: does NOT have role="menu"', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    const panel = document.getElementById('features-dropdown-panel')!
    expect(panel.getAttribute('role')).not.toBe('menu')
  })

  it('child links are ordinary <a> elements, not role="menuitem"', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    const links = getPanelLinks()
    for (const link of links) {
      expect(link.tagName).toBe('A')
      expect(link.hasAttribute('role')).toBe(false)
    }
  })

  it('trigger aria-expanded changes to "true" when panel opens', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    expect(screen.getByRole('button', { name: /Features/i }).getAttribute('aria-expanded')).toBe('true')
  })
})

// ─── Mouse interaction ────────────────────────────────────────────────────────

describe('DesktopDropdown — mouse interaction', () => {
  it('click opens the panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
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
    fireEvent.keyDown(screen.getByRole('button', { name: /Features/i }), { key: 'Enter' })
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('Space on trigger opens the panel', () => {
    setup()
    fireEvent.keyDown(screen.getByRole('button', { name: /Features/i }), { key: ' ' })
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('Escape closes the panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })

  it('Escape restores focus to the trigger', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.click(btn)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(btn)
  })

  it('ArrowDown from trigger moves focus to the first child link', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.keyDown(btn, { key: 'Enter' })
    fireEvent.keyDown(btn, { key: 'ArrowDown' })
    const firstLink = document.querySelector('#features-dropdown-panel a') as HTMLElement
    expect(document.activeElement).toBe(firstLink)
  })

  it('ArrowDown / ArrowUp cycle through child links within the open panel', () => {
    setup()
    fireEvent.keyDown(screen.getByRole('button', { name: /Features/i }), { key: 'Enter' })
    const panel = document.getElementById('features-dropdown-panel')!
    const links = Array.from(panel.querySelectorAll<HTMLElement>('a'))
    links[0].focus()
    fireEvent.keyDown(panel, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(links[1])
    links[0].focus()
    fireEvent.keyDown(panel, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(links[links.length - 1])
  })
})

// ─── Focus-leave behaviour ────────────────────────────────────────────────────

describe('DesktopDropdown — focus-leave', () => {
  it('focus moving from trigger to a child link keeps the panel open', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.click(btn)
    const firstLink = document.querySelector('#features-dropdown-panel a') as HTMLElement
    // Simulate blur from trigger, with relatedTarget = first child link (inside container)
    fireEvent.blur(btn, { relatedTarget: firstLink })
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('focus moving between child links keeps the panel open', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    const links = getPanelLinks()
    // Blur first link toward second link (both inside container)
    fireEvent.blur(links[0], { relatedTarget: links[1] })
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('Tab from the last child link to an element outside the container closes the panel', async () => {
    // Add an external button to simulate the next nav control
    const externalBtn = document.createElement('button')
    externalBtn.textContent = 'Next'
    document.body.appendChild(externalBtn)

    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    const links = getPanelLinks()
    const lastLink = links[links.length - 1]

    // Blur the last link with relatedTarget = external element
    fireEvent.blur(lastLink, { relatedTarget: externalBtn })
    // The blur handler schedules a setTimeout — wait for it
    await new Promise(r => setTimeout(r, 10))

    expect(document.getElementById('features-dropdown-panel')).toBeNull()
    document.body.removeChild(externalBtn)
  })

  it('Shift+Tab from the trigger to an element outside the container closes the panel', async () => {
    const externalBtn = document.createElement('button')
    externalBtn.textContent = 'Previous'
    document.body.appendChild(externalBtn)

    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.click(btn)
    // Blur the trigger toward the external element (Shift+Tab moves focus backwards)
    fireEvent.blur(btn, { relatedTarget: externalBtn })
    await new Promise(r => setTimeout(r, 10))

    expect(document.getElementById('features-dropdown-panel')).toBeNull()
    document.body.removeChild(externalBtn)
  })

  it('blur with relatedTarget=null (focus left the page) closes the panel', async () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.click(btn)
    // relatedTarget null: focus left the browsing context (e.g. window blur)
    fireEvent.blur(btn, { relatedTarget: null })
    await new Promise(r => setTimeout(r, 10))
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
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
    for (const label of [
      'Online Booking', 'Calendar & Scheduling', 'Customer Management', 'Payments',
      'AI Receptionist', 'Website & Custom Domain', 'Marketing Tools', 'Analytics',
    ]) {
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
      expect(screen.getByText(label).closest('a')?.getAttribute('href')).toBe(href)
    }
  })

  it('See all features link has href="/features"', () => {
    open()
    expect(screen.getByText(/See all features/).closest('a')?.getAttribute('href')).toBe('/features')
  })

  it('no marketplace navigation labels in the panel', () => {
    open()
    expect(screen.queryByText('For Instructors')).toBeNull()
    expect(screen.queryByText('Platform')).toBeNull()
    expect(screen.queryByText('Start Free Trial')).toBeNull()
  })
})

// ─── Touch / pointer interaction ──────────────────────────────────────────────

describe('DesktopDropdown — touch / pointer interaction', () => {
  it('pointerdown outside the container closes an open panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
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
