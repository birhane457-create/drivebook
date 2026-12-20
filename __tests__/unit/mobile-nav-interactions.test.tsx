// @vitest-environment jsdom
/**
 * MobileNavMenu interaction tests.
 *
 * These tests use @testing-library/react with a jsdom environment to exercise
 * the component's stateful behaviour: open/close toggling, aria attribute
 * transitions, link presence after open, and menu closure on link/CTA click.
 *
 * Both marketplace and tradie audiences are tested through the same interaction
 * matrix. The audience determines which nav items and CTA are present; the
 * interaction behaviour (toggle, close-on-link, aria) is identical for both.
 *
 * Environment: jsdom (per-file override via @vitest-environment docblock).
 * This keeps the main test suite in the 'node' environment intact.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import React from 'react'
import MobileNavMenu, { type MobileNavItem, type MobileNavCta } from '@/components/marketing/MobileNavMenu'

afterEach(cleanup)

// ─── Test fixtures ────────────────────────────────────────────────────────────

const marketplaceItems: MobileNavItem[] = [
  { label: 'For Instructors', href: '/for-instructors' },
  { label: 'Platform', href: '/platform' },
  { label: 'Blog', href: '/blog' },
]

const marketplaceCta: MobileNavCta = {
  label: 'Start Free Trial',
  shortLabel: 'Free Trial',
  href: '/teach-with-drivebook',
  grad: 'from-pink-600 to-violet-600',
}

const tradieItems: MobileNavItem[] = [
  { label: 'Features', href: '/features/ai-receptionist' },
  { label: 'Industries', href: '/industries/plumber' },
  { label: 'Pricing', href: '/#pricing' },
]

const tradieCta: MobileNavCta = {
  label: 'Register your trade business',
  shortLabel: 'Register',
  href: 'https://drivebook.com.au/register/tradies',
  grad: 'from-violet-600 to-purple-600',
}

// ─── Shared interaction matrix ─────────────────────────────────────────────────

function runInteractionMatrix(
  audience: 'marketplace' | 'tradies',
  items: MobileNavItem[],
  cta: MobileNavCta,
) {
  describe(`MobileNavMenu interactions — ${audience} audience`, () => {
    function setup() {
      return render(React.createElement(MobileNavMenu, { items, cta }))
    }

    it('hamburger button is present and initially shows aria-expanded="false"', () => {
      setup()
      const btn = screen.getByRole('button')
      expect(btn).toBeTruthy()
      expect(btn.getAttribute('aria-expanded')).toBe('false')
    })

    it('aria-label initially says "Open navigation menu"', () => {
      setup()
      const btn = screen.getByRole('button')
      expect(btn.getAttribute('aria-label')).toBe('Open navigation menu')
    })

    it('aria-controls is set to "feature-mobile-nav"', () => {
      setup()
      const btn = screen.getByRole('button')
      expect(btn.getAttribute('aria-controls')).toBe('feature-mobile-nav')
    })

    it('nav links are NOT visible before the menu is opened', () => {
      setup()
      for (const item of items) {
        expect(screen.queryByText(item.label)).toBeNull()
      }
      expect(screen.queryByText(cta.label)).toBeNull()
    })

    it('clicking the hamburger opens the menu', () => {
      setup()
      const btn = screen.getByRole('button')
      fireEvent.click(btn)
      // Panel should now be in the DOM
      const panel = document.getElementById('feature-mobile-nav')
      expect(panel).not.toBeNull()
    })

    it('after open: aria-expanded changes to "true"', () => {
      setup()
      const btn = screen.getByRole('button')
      fireEvent.click(btn)
      expect(btn.getAttribute('aria-expanded')).toBe('true')
    })

    it('after open: aria-label changes to "Close navigation menu"', () => {
      setup()
      const btn = screen.getByRole('button')
      fireEvent.click(btn)
      expect(btn.getAttribute('aria-label')).toBe('Close navigation menu')
    })

    it('after open: all audience-specific nav links are visible', () => {
      setup()
      fireEvent.click(screen.getByRole('button'))
      for (const item of items) {
        expect(screen.getByText(item.label)).toBeTruthy()
      }
    })

    it('after open: each nav link has the correct href', () => {
      setup()
      fireEvent.click(screen.getByRole('button'))
      for (const item of items) {
        const link = screen.getByText(item.label).closest('a')
        expect(link).not.toBeNull()
        expect(link!.getAttribute('href')).toBe(item.href)
      }
    })

    it('after open: the audience CTA is visible with correct text', () => {
      setup()
      fireEvent.click(screen.getByRole('button'))
      expect(screen.getByText(cta.label)).toBeTruthy()
    })

    it('after open: the CTA has the correct href', () => {
      setup()
      fireEvent.click(screen.getByRole('button'))
      const ctaLink = screen.getByText(cta.label).closest('a')
      expect(ctaLink).not.toBeNull()
      expect(ctaLink!.getAttribute('href')).toBe(cta.href)
    })

    it('clicking a nav link closes the menu', () => {
      setup()
      fireEvent.click(screen.getByRole('button'))
      // Click first nav link
      fireEvent.click(screen.getByText(items[0].label))
      // Panel should be gone
      expect(document.getElementById('feature-mobile-nav')).toBeNull()
    })

    it('after nav link click: aria-expanded returns to "false"', () => {
      setup()
      const btn = screen.getByRole('button')
      fireEvent.click(btn)
      fireEvent.click(screen.getByText(items[0].label))
      expect(btn.getAttribute('aria-expanded')).toBe('false')
    })

    it('clicking the CTA closes the menu', () => {
      setup()
      fireEvent.click(screen.getByRole('button'))
      fireEvent.click(screen.getByText(cta.label))
      expect(document.getElementById('feature-mobile-nav')).toBeNull()
    })

    it('after CTA click: aria-expanded returns to "false"', () => {
      setup()
      const btn = screen.getByRole('button')
      fireEvent.click(btn)
      fireEvent.click(screen.getByText(cta.label))
      expect(btn.getAttribute('aria-expanded')).toBe('false')
    })

    it('clicking the hamburger again (while open) closes the menu', () => {
      setup()
      const btn = screen.getByRole('button')
      fireEvent.click(btn)                     // open
      fireEvent.click(btn)                     // close
      expect(document.getElementById('feature-mobile-nav')).toBeNull()
      expect(btn.getAttribute('aria-expanded')).toBe('false')
    })
  })
}

// ─── Run the interaction matrix for both audiences ─────────────────────────────

runInteractionMatrix('marketplace', marketplaceItems, marketplaceCta)
runInteractionMatrix('tradies', tradieItems, tradieCta)

// ─── Audience isolation: open marketplace, verify no tradie content ────────────

describe('MobileNavMenu — no cross-audience content', () => {
  it('marketplace menu contains no tradie labels', () => {
    render(React.createElement(MobileNavMenu, { items: marketplaceItems, cta: marketplaceCta }))
    fireEvent.click(screen.getByRole('button'))
    expect(screen.queryByText('Industries')).toBeNull()
    expect(screen.queryByText('Register your trade business')).toBeNull()
    cleanup()
  })

  it('tradie menu contains no marketplace labels', () => {
    render(React.createElement(MobileNavMenu, { items: tradieItems, cta: tradieCta }))
    fireEvent.click(screen.getByRole('button'))
    expect(screen.queryByText('For Instructors')).toBeNull()
    expect(screen.queryByText('Start Free Trial')).toBeNull()
    cleanup()
  })
})
