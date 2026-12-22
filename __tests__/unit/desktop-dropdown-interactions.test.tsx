// @vitest-environment jsdom
/**
 * DesktopDropdown component interaction tests.
 *
 * Implements the W3C WAI-ARIA APG Disclosure Navigation pattern:
 * https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/examples/disclosure-navigation/
 *
 * Test categories:
 *   ARIA semantics   — correct attributes for the Disclosure pattern; NO aria-haspopup
 *   Mouse            — click open/close, click-outside, child-link click
 *   Keyboard         — Enter/Space, Escape + focus-restore, ArrowDown/ArrowUp
 *   Tab navigation   — userEvent.tab() through real DOM focus order:
 *                        Tab between internal links keeps dropdown open
 *                        Tab from last link exits component, dropdown closes,
 *                          focus lands on next external control
 *                        Shift+Tab from trigger exits component, dropdown closes,
 *                          focus lands on previous external control
 *   Focus-leave (blur handler) — relatedTarget logic and relatedTarget=null edge case
 *   Touch/pointer    — pointerdown outside, pointerdown inside
 *   Panel contents   — group headings, eight links, hrefs, overview link, no leakage
 */

import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'
import DesktopDropdown from '@/components/marketing/DesktopDropdown'
import type { MarketingNavItem } from '@/lib/marketing/domain-config'

afterEach(cleanup)

// ─── Shared fixture ───────────────────────────────────────────────────────────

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

/** Render the dropdown alone — for tests that don't need surrounding controls. */
function setup() {
  return render(React.createElement(DesktopDropdown, { item: featuresItem }))
}

/**
 * Render the dropdown between a preceding control and a following control so
 * that userEvent.tab() has real focusable neighbours in both directions.
 * Tab order: PreviousControl → Features trigger → [panel links] → NextControl
 */
function setupWithNeighbours() {
  return render(
    React.createElement('div', null,
      React.createElement('button', { 'data-testid': 'prev-control' }, 'Previous control'),
      React.createElement(DesktopDropdown, { item: featuresItem }),
      React.createElement('button', { 'data-testid': 'next-control' }, 'Next control'),
    )
  )
}

/** Returns all focusable links inside the open panel, in DOM order. */
function getPanelLinks(): HTMLElement[] {
  const panel = document.getElementById('features-dropdown-panel')
  if (!panel) return []
  return Array.from(panel.querySelectorAll<HTMLElement>('a'))
}

// ─── ARIA semantics (Disclosure Navigation pattern) ───────────────────────────

describe('DesktopDropdown — ARIA semantics', () => {
  it('trigger is a <button>', () => {
    setup()
    expect(screen.getByRole('button', { name: /Features/i }).tagName).toBe('BUTTON')
  })

  it('trigger has aria-expanded="false" initially', () => {
    setup()
    expect(screen.getByRole('button', { name: /Features/i }).getAttribute('aria-expanded')).toBe('false')
  })

  it('trigger has aria-controls referencing the panel id', () => {
    setup()
    expect(screen.getByRole('button', { name: /Features/i }).getAttribute('aria-controls'))
      .toBe('features-dropdown-panel')
  })

  it('trigger does NOT carry aria-haspopup — Disclosure pattern, not menu-button', () => {
    setup()
    expect(screen.getByRole('button', { name: /Features/i }).hasAttribute('aria-haspopup')).toBe(false)
  })

  it('panel is absent from the DOM before the trigger is activated', () => {
    setup()
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })

  it('panel has role="region" and an accessible name after opening', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    const panel = document.getElementById('features-dropdown-panel')!
    expect(panel.getAttribute('role')).toBe('region')
    expect(panel.getAttribute('aria-label')).toBeTruthy()
  })

  it('panel does NOT have role="menu"', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    expect(document.getElementById('features-dropdown-panel')!.getAttribute('role')).not.toBe('menu')
  })

  it('child links are ordinary <a> elements without a role attribute', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    for (const link of getPanelLinks()) {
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

// ─── Keyboard interaction — Enter/Space/Escape/Arrow ─────────────────────────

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
    expect(document.activeElement).toBe(document.querySelector('#features-dropdown-panel a'))
  })

  it('ArrowDown advances focus through child links', () => {
    setup()
    fireEvent.keyDown(screen.getByRole('button', { name: /Features/i }), { key: 'Enter' })
    const panel = document.getElementById('features-dropdown-panel')!
    const links = Array.from(panel.querySelectorAll<HTMLElement>('a'))
    links[0].focus()
    fireEvent.keyDown(panel, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(links[1])
  })

  it('ArrowUp wraps from first link to last', () => {
    setup()
    fireEvent.keyDown(screen.getByRole('button', { name: /Features/i }), { key: 'Enter' })
    const panel = document.getElementById('features-dropdown-panel')!
    const links = Array.from(panel.querySelectorAll<HTMLElement>('a'))
    links[0].focus()
    fireEvent.keyDown(panel, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(links[links.length - 1])
  })
})

// ─── Tab navigation — userEvent.tab() through real focus order ────────────────
//
// Each test renders the dropdown between two sibling buttons so that
// userEvent.tab() has real focusable neighbours in the DOM.  The panel
// contains nine focusable links (eight capability links + "See all features").
// Tab order when open:
//   PreviousControl → trigger → link[0] … link[8] → NextControl
// When closed:
//   PreviousControl → trigger → NextControl

describe('DesktopDropdown — Tab navigation (userEvent)', () => {
  it('Tab between internal links keeps the dropdown open', async () => {
    const user = userEvent.setup()
    setupWithNeighbours()

    // Open the dropdown and move to the first link
    const trigger = screen.getByRole('button', { name: /Features/i })
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()

    // Tab from the first link to the second — still inside the container
    const links = getPanelLinks()
    links[0].focus()
    await user.tab()

    // Panel must still be open: focus moved to links[1], still inside
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
    expect(document.activeElement).toBe(links[1])
  })

  it('Tab from the last dropdown link moves focus to the next external control and closes the dropdown', async () => {
    const user = userEvent.setup()
    setupWithNeighbours()

    const trigger = screen.getByRole('button', { name: /Features/i })
    trigger.focus()
    await user.keyboard('{Enter}')

    const links = getPanelLinks()
    const lastLink = links[links.length - 1]
    lastLink.focus()
    await user.tab()

    // The blur handler closes asynchronously; flush microtasks
    await new Promise(r => setTimeout(r, 10))

    // Focus should have moved to NextControl
    expect(document.activeElement).toBe(screen.getByTestId('next-control'))
    // And the dropdown should be closed
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })

  it('Shift+Tab from the trigger moves focus to the previous external control and closes the dropdown', async () => {
    const user = userEvent.setup()
    setupWithNeighbours()

    const trigger = screen.getByRole('button', { name: /Features/i })
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()

    // Shift+Tab from the trigger — focus should leave the component
    trigger.focus()
    await user.tab({ shift: true })
    await new Promise(r => setTimeout(r, 10))

    expect(document.activeElement).toBe(screen.getByTestId('prev-control'))
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
  })

  it('Tab from the trigger when closed moves to the next control without opening the panel', async () => {
    const user = userEvent.setup()
    setupWithNeighbours()

    const trigger = screen.getByRole('button', { name: /Features/i })
    trigger.focus()
    // Panel is closed; Tab should skip the panel entirely
    await user.tab()

    expect(document.getElementById('features-dropdown-panel')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('next-control'))
  })
})

// ─── Focus-leave (blur handler edge cases) ────────────────────────────────────
//
// These tests exercise the handleBlur relatedTarget logic directly.
// They complement the userEvent.tab() tests above: userEvent provides a real
// relatedTarget, so these cover cases userEvent cannot reach (relatedTarget=null
// when the window loses focus) and serve as a unit-level documentation of the
// exact close condition.

describe('DesktopDropdown — focus-leave blur handler', () => {
  it('blur with relatedTarget inside the container does not close the panel', () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.click(btn)
    const firstLink = document.querySelector('#features-dropdown-panel a') as HTMLElement
    fireEvent.blur(btn, { relatedTarget: firstLink })
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('blur between child links does not close the panel', () => {
    setup()
    fireEvent.click(screen.getByRole('button', { name: /Features/i }))
    const links = getPanelLinks()
    fireEvent.blur(links[0], { relatedTarget: links[1] })
    expect(document.getElementById('features-dropdown-panel')).not.toBeNull()
  })

  it('blur with relatedTarget=null (window loses focus) closes the panel', async () => {
    setup()
    const btn = screen.getByRole('button', { name: /Features/i })
    fireEvent.click(btn)
    fireEvent.blur(btn, { relatedTarget: null })
    // Flush the component's deferred (0 ms) focus-leave close inside act so
    // the resulting setOpen(false) state update is tracked by React's test
    // environment instead of emitting an act() warning. The assertion still
    // verifies the deferred close actually lands on the DOM.
    await act(async () => {
      await new Promise(r => setTimeout(r, 10))
    })
    expect(document.getElementById('features-dropdown-panel')).toBeNull()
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
