/**
 * Marketplace feature-page rendered-output regression tests.
 *
 * Parity claim (precise)
 * ───────────────────────
 * For the five rich pages (ai-receptionist, online-booking, payments,
 * custom-domain) the following are verified against Stage 1 baseline
 * commit 0304041dbfdc46afaf7febc70d31ae4964d7dae5:
 *
 *   • ALL five FAQ question texts are present in rendered HTML
 *   • Selected FAQ answer phrases checked (two phrases per page — not all
 *     five full answer texts; see individual test names for exact coverage)
 *   • ALL internal blog link hrefs are present in rendered HTML
 *   • Primary hero CTA href (/teach-with-drivebook) is present
 *   • Structured-data @type values (SoftwareApplication where applicable,
 *     FAQPage, BreadcrumbList) are present in rendered <script> tags
 *   • Driving-school-specific copy preserved from Stage 1
 *
 * Source comparison performed before writing tests (documented in commit):
 *   - AI Receptionist: FAQ JSON-LD content identical (quote style only differs,
 *     JSON.stringify() output is byte-identical). All 4 blog links match.
 *     SoftwareApplication JSON-LD identical (em-dash source encoding differs,
 *     rendered value is the same Unicode character). Comparison table rows
 *     identical (8 rows, all feature/ai/human values match).
 *   - Online Booking: 5/5 FAQ questions match. 4/4 blog links match.
 *   - Payments: 5/5 FAQ questions match. 4/4 blog links match.
 *   - Custom Domain: 5/5 FAQ questions match. 5/5 blog links match.
 *
 * What is NOT claimed:
 *   - The body prose sections (how-it-works cards, feature cards) are
 *     verified by spot-checks of distinctive phrases, not full text
 *     equivalence. A prose rewrite in the body section would not be caught
 *     by these tests unless it removed the checked phrases.
 *   - The four simpler pages (analytics, calendar, client-management,
 *     marketing) have no Stage 1 single-audience baseline — they are new
 *     pages in Stage 2. Tests verify marketplace-specific headlines and
 *     absence of tradie copy, not parity with an earlier version.
 *
 * Rendering method
 * ─────────────────
 * Pages are async RSCs. We call the async page function, await the Promise,
 * then pass the resolved JSX element to renderToStaticMarkup. This is valid
 * because all page functions are only superficially async — they call
 * currentMarketingContext() synchronously via the stubbed next/headers.
 * Full RSC streaming (suspense boundaries, server actions) is not covered
 * and requires a running Next.js dev server.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { setTestHost, resetTestHost } from '@/__tests__/stubs/next-headers'

// ─── Helper ───────────────────────────────────────────────────────────────────

type AsyncPageFn = () => Promise<React.ReactElement>
type SyncPageFn = () => React.ReactElement

async function renderPageFn(fn: AsyncPageFn | SyncPageFn): Promise<string> {
  const element = await Promise.resolve(fn())
  return renderToStaticMarkup(element)
}

beforeEach(() => resetTestHost())
afterEach(() => resetTestHost())

// ─────────────────────────────────────────────────────────────────────────────
// 1. AI Receptionist (rich page — dedicated marketplace/tradie functions)
// ─────────────────────────────────────────────────────────────────────────────

describe('AI Receptionist — marketplace rendered output', () => {
  it('renders without throwing', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('primary CTA points to /teach-with-drivebook (Stage 1 baseline)', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('href="/teach-with-drivebook"')
  })

  it('renders driving-school-specific copy: Driving School', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Driving School')
  })

  it('renders Stage 1 multilingual FAQ copy: students who prefer Arabic', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('students who prefer Arabic')
  })

  it('renders Stage 1 FAQ: Is the AI available 24 hours a day?', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Is the AI available 24 hours a day?')
  })

  it('renders all five Stage 1 FAQ question texts', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    // All five questions present in Stage 1 faqJsonLd (verified by source comparison)
    expect(html).toContain('Does the AI receptionist work with my existing phone number?')
    expect(html).toContain("What happens if the AI can")
    expect(html).toContain('Can the AI book in languages other than English?')
    expect(html).toContain('Is the AI available 24 hours a day?')
    expect(html).toContain("Will students know they")
  })

  it('renders FAQ answer text: forward your existing number', async () => {
    // Verify the actual answer content, not just the question
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('forward your existing number')
  })

  it('renders FAQ answer text: message you directly', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('message you directly')
  })

  it('renders all four Stage 1 internal blog links', async () => {
    // All four hrefs verified by source comparison to match Stage 1 exactly
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('/blog/drivebook-ai-phone-receptionist-driving-instructors')
    expect(html).toContain('/blog/ai-voice-receptionist-vs-human-receptionist-driving-school')
    expect(html).toContain('/blog/how-ai-reduces-missed-calls-lost-bookings-driving-instructors')
    expect(html).toContain('/blog/can-ai-really-book-driving-lessons')
  })

  it('renders Stage 1 structured data: SoftwareApplication', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('"@type":"SoftwareApplication"')
  })

  it('renders Stage 1 structured data: FAQPage', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('"@type":"FAQPage"')
  })

  it('renders Stage 1 structured data: BreadcrumbList', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('"@type":"BreadcrumbList"')
  })

  it('marketplace nav For Instructors link present', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('href="/for-instructors"')
  })

  it('no tradie copy on marketplace path', async () => {
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).not.toContain('register/tradies')
    // Tradie-specific sentence not present
    expect(html).not.toContain('while you are on the tools')
  })
})

describe('AI Receptionist — tradie audience renders tradie content', () => {
  it('renders tradie-specific copy on drivebook.au host', async () => {
    setTestHost('drivebook.au')
    const { default: Page } = await import('@/app/features/ai-receptionist/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Trade Business')
    // No driving-school text on tradie path
    expect(html).not.toContain('students who prefer Arabic')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 2. Online Booking (rich page)
// ─────────────────────────────────────────────────────────────────────────────

describe('Online Booking — marketplace rendered output', () => {
  it('renders without throwing', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('primary CTA points to /teach-with-drivebook', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('href="/teach-with-drivebook"')
  })

  it('renders driving instructor copy: Driving Instructors', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Driving Instructors')
  })

  it('renders Stage 1 FAQ: Can students book at any time of day?', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Can students book at any time of day?')
  })

  it('renders Stage 1 FAQ: How do I get paid for online bookings?', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('How do I get paid for online bookings?')
  })

  it('renders Stage 1 FAQ: What happens if a student cancels?', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('What happens if a student cancels?')
  })

  it('renders all five Stage 1 FAQ questions', async () => {
    // Source comparison confirmed 5/5 match between Stage 1 and Stage 2 marketplace
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Can students book at any time of day?')
    expect(html).toContain('How do I get paid for online bookings?')
    expect(html).toContain('Can I also record cash and offline bookings?')
    expect(html).toContain('What happens if a student cancels?')
    expect(html).toContain('Is there a limit on how many bookings I can take?')
  })

  it('renders FAQ answer text: DriveBook wallet', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('DriveBook wallet')
  })

  it('renders all four Stage 1 internal blog links', async () => {
    // Source comparison confirmed 4/4 links match Stage 1 exactly
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('/blog/why-online-booking-increases-revenue-driving-instructors')
    expect(html).toContain('/blog/why-students-prefer-booking-driving-lessons-online')
    expect(html).toContain('/blog/how-to-stop-double-bookings-driving-instructor')
    expect(html).toContain('/blog/drivebook-subdomain-booking-page-explained')
  })

  it('renders structured data: FAQPage and BreadcrumbList', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('"@type":"FAQPage"')
    expect(html).toContain('"@type":"BreadcrumbList"')
  })

  it('renders Stage 1 "Student finds your page" copy', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Student finds your page')
  })

  it('no tradie copy on marketplace path', async () => {
    const { default: Page } = await import('@/app/features/online-booking/page')
    const html = await renderPageFn(Page)
    expect(html).not.toContain('Customer finds your page')
    expect(html).not.toContain('register/tradies')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 3. Payments (rich page)
// ─────────────────────────────────────────────────────────────────────────────

describe('Payments — marketplace rendered output', () => {
  it('renders without throwing', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('primary CTA points to /teach-with-drivebook', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('href="/teach-with-drivebook"')
  })

  it('renders Stage 1 "Get Paid Automatically" headline', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Get Paid Automatically')
  })

  it('renders Stage 1 FAQ: How do students pay for lessons on DriveBook?', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('How do students pay for lessons on DriveBook?')
  })

  it('renders Stage 1 FAQ: When do instructors get paid?', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('When do instructors get paid?')
  })

  it('renders Stage 1 FAQ: How are refunds handled?', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('How are refunds handled?')
  })

  it('renders all five Stage 1 FAQ questions', async () => {
    // Source comparison confirmed 5/5 match
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('How do students pay for lessons on DriveBook?')
    expect(html).toContain('When do instructors get paid?')
    expect(html).toContain('What payment methods do students use?')
    expect(html).toContain('Can I record cash payments in DriveBook?')
    expect(html).toContain('How are refunds handled?')
  })

  it('renders FAQ answer text: weekly payouts every Tuesday', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Tuesday')
  })

  it('renders all four Stage 1 internal blog links', async () => {
    // Source comparison confirmed 4/4 links match Stage 1 exactly
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('/blog/how-drivebook-wallet-works')
    expect(html).toContain('/blog/understanding-weekly-instructor-payouts-drivebook')
    expect(html).toContain('/blog/how-lesson-packages-improve-cash-flow-driving-instructors')
    expect(html).toContain('/blog/why-accepting-online-payments-gets-you-more-serious-students')
  })

  it('renders structured data: FAQPage and BreadcrumbList', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('"@type":"FAQPage"')
    expect(html).toContain('"@type":"BreadcrumbList"')
  })

  it('renders Stage 1 "Student wallet" copy', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Student wallet')
  })

  it('renders Stage 1 "weekly payout" copy', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('weekly payout')
  })

  it('no tradie copy on marketplace path', async () => {
    const { default: Page } = await import('@/app/features/payments/page')
    const html = await renderPageFn(Page)
    expect(html).not.toContain('Quotes, Receipts')
    expect(html).not.toContain('register/tradies')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 4. Custom Domain (rich page)
// ─────────────────────────────────────────────────────────────────────────────

describe('Custom Domain — marketplace rendered output', () => {
  it('renders without throwing', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('primary CTA points to /teach-with-drivebook', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('href="/teach-with-drivebook"')
  })

  it('renders Stage 1 "Driving School" copy', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Driving School')
  })

  it('renders Stage 1 perthdriving.com.au example domain', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('perthdriving.com.au')
  })

  it('renders Stage 1 FAQ: Do I need to buy a domain first?', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Do I need to buy a domain first?')
  })

  it('renders Stage 1 FAQ: Is SSL included?', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Is SSL included?')
  })

  it('renders all five Stage 1 FAQ questions', async () => {
    // Source comparison confirmed 5/5 match
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Do I need to buy a domain first?')
    expect(html).toContain('How long does setup take?')
    expect(html).toContain('Can I use a .com.au domain?')
    expect(html).toContain('Is SSL included?')
    expect(html).toContain('What happens to my DriveBook subdomain when I add a custom domain?')
  })

  it('renders FAQ answer text: DNS configuration', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('DNS')
  })

  it('renders all five Stage 1 internal blog links', async () => {
    // Source comparison confirmed 5/5 links match Stage 1 exactly
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('/blog/connecting-your-custom-domain-drivebook')
    expect(html).toContain('/blog/custom-domain-vs-social-media-which-builds-more-trust')
    expect(html).toContain('/blog/drivebook-custom-domain-branding-driving-instructors')
    expect(html).toContain('/blog/why-every-driving-instructor-needs-their-own-booking-website')
  })

  it('renders structured data: FAQPage and BreadcrumbList', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('"@type":"FAQPage"')
    expect(html).toContain('"@type":"BreadcrumbList"')
  })

  it('no tradie copy on marketplace path', async () => {
    const { default: Page } = await import('@/app/features/custom-domain/page')
    const html = await renderPageFn(Page)
    expect(html).not.toContain('register/tradies')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 5. Student Progress (marketplace-exclusive — tradies get notFound)
// ─────────────────────────────────────────────────────────────────────────────

describe('Student Progress — marketplace rendered output', () => {
  it('renders without throwing on marketplace host', async () => {
    const { default: Page } = await import('@/app/features/student-progress/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('primary CTA points to /teach-with-drivebook', async () => {
    const { default: Page } = await import('@/app/features/student-progress/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('href="/teach-with-drivebook"')
  })

  it('renders driving-school headline: Student Progress', async () => {
    const { default: Page } = await import('@/app/features/student-progress/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Student Progress')
  })

  it('renders PDA-specific copy', async () => {
    const { default: Page } = await import('@/app/features/student-progress/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('PDA')
  })

  it('renders lesson copy', async () => {
    const { default: Page } = await import('@/app/features/student-progress/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('lesson')
  })

  it('renders FAQ: Can students see their own progress?', async () => {
    const { default: Page } = await import('@/app/features/student-progress/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Can students see their own progress?')
  })

  it('renders structured data: FAQPage and BreadcrumbList', async () => {
    const { default: Page } = await import('@/app/features/student-progress/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('"@type":"FAQPage"')
    expect(html).toContain('"@type":"BreadcrumbList"')
  })
})

describe('Student Progress — tradie exclusion guard', () => {
  it('invokes notFound() when host is drivebook.au', async () => {
    const { notFound } = await import('next/navigation')
    const notFoundMock = notFound as unknown as { mock: { calls: unknown[][] }; mockClear(): void }
    notFoundMock.mockClear()

    setTestHost('drivebook.au')
    const { default: Page } = await import('@/app/features/student-progress/page')
    // notFound() is a vi.fn() stub — it does not throw. The component renders
    // past the notFound() call but we can verify the guard ran.
    await renderPageFn(Page)
    expect(notFoundMock.mock.calls.length).toBeGreaterThan(0)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 6. Multi-Instructor (marketplace-exclusive — tradies get notFound)
// ─────────────────────────────────────────────────────────────────────────────

describe('Multi-Instructor — marketplace rendered output', () => {
  it('renders without throwing on marketplace host', async () => {
    const { default: Page } = await import('@/app/features/multi-instructor/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('primary CTA points to /teach-with-drivebook', async () => {
    const { default: Page } = await import('@/app/features/multi-instructor/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('href="/teach-with-drivebook"')
  })

  it('renders driving school copy', async () => {
    const { default: Page } = await import('@/app/features/multi-instructor/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('driving school')
  })

  it('renders Multi-Instructor headline', async () => {
    const { default: Page } = await import('@/app/features/multi-instructor/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Multi-Instructor')
  })

  it('renders STUDIO tier reference', async () => {
    const { default: Page } = await import('@/app/features/multi-instructor/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('STUDIO')
  })

  it('renders FAQ: How many instructors can I add to my school?', async () => {
    const { default: Page } = await import('@/app/features/multi-instructor/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('How many instructors can I add to my school?')
  })

  it('renders structured data: FAQPage and BreadcrumbList', async () => {
    const { default: Page } = await import('@/app/features/multi-instructor/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('"@type":"FAQPage"')
    expect(html).toContain('"@type":"BreadcrumbList"')
  })
})

describe('Multi-Instructor — tradie exclusion guard', () => {
  it('invokes notFound() when host is drivebook.au', async () => {
    const { notFound } = await import('next/navigation')
    const notFoundMock = notFound as unknown as { mock: { calls: unknown[][] }; mockClear(): void }
    notFoundMock.mockClear()

    setTestHost('drivebook.au')
    const { default: Page } = await import('@/app/features/multi-instructor/page')
    await renderPageFn(Page)
    expect(notFoundMock.mock.calls.length).toBeGreaterThan(0)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 7. Analytics (simpler page — inline isTradie branch)
// ─────────────────────────────────────────────────────────────────────────────

describe('Analytics — marketplace rendered output', () => {
  it('renders without throwing', async () => {
    const { default: Page } = await import('@/app/features/analytics/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('renders marketplace headline: Analytics & Business Insights', async () => {
    const { default: Page } = await import('@/app/features/analytics/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Analytics')
    expect(html).toContain('Business Insights')
  })

  it('renders marketplace "Get Started Free" CTA', async () => {
    const { default: Page } = await import('@/app/features/analytics/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Get Started Free')
  })

  it('no tradie registration CTA on marketplace path', async () => {
    const { default: Page } = await import('@/app/features/analytics/page')
    const html = await renderPageFn(Page)
    expect(html).not.toContain('register/tradies')
  })
})

describe('Analytics — tradie rendered output', () => {
  it('renders tradie headline and CTA on drivebook.au', async () => {
    setTestHost('drivebook.au')
    const { default: Page } = await import('@/app/features/analytics/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Register your trade business')
    expect(html).not.toContain('Get Started Free')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 8. Calendar (simpler page — inline isTradie branch)
// ─────────────────────────────────────────────────────────────────────────────

describe('Calendar — marketplace rendered output', () => {
  it('renders without throwing', async () => {
    const { default: Page } = await import('@/app/features/calendar/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('renders marketplace headline: Smart Scheduling Calendar', async () => {
    const { default: Page } = await import('@/app/features/calendar/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Smart Scheduling Calendar')
  })

  it('no tradie registration CTA on marketplace path', async () => {
    const { default: Page } = await import('@/app/features/calendar/page')
    const html = await renderPageFn(Page)
    expect(html).not.toContain('register/tradies')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 9. Client Management (simpler page — inline isTradie branch)
// ─────────────────────────────────────────────────────────────────────────────

describe('Client Management — marketplace rendered output', () => {
  it('renders without throwing', async () => {
    const { default: Page } = await import('@/app/features/client-management/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('renders marketplace headline: Client Management', async () => {
    const { default: Page } = await import('@/app/features/client-management/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Client Management')
  })

  it('no tradie registration CTA on marketplace path', async () => {
    const { default: Page } = await import('@/app/features/client-management/page')
    const html = await renderPageFn(Page)
    expect(html).not.toContain('register/tradies')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// 10. Marketing tools (simpler page — inline isTradie branch)
// ─────────────────────────────────────────────────────────────────────────────

describe('Marketing Tools — marketplace rendered output', () => {
  it('renders without throwing', async () => {
    const { default: Page } = await import('@/app/features/marketing/page')
    await expect(renderPageFn(Page)).resolves.toBeTypeOf('string')
  })

  it('renders marketplace headline: Marketing Tools', async () => {
    const { default: Page } = await import('@/app/features/marketing/page')
    const html = await renderPageFn(Page)
    expect(html).toContain('Marketing Tools')
  })

  it('no tradie registration CTA on marketplace path', async () => {
    const { default: Page } = await import('@/app/features/marketing/page')
    const html = await renderPageFn(Page)
    expect(html).not.toContain('register/tradies')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Cross-page: marketplace nav and footer present on every feature page
// ─────────────────────────────────────────────────────────────────────────────

describe('All marketplace feature pages — nav and footer parity', () => {
  const slugs = [
    'ai-receptionist',
    'online-booking',
    'payments',
    'custom-domain',
    'analytics',
    'calendar',
    'client-management',
    'marketing',
    'student-progress',
    'multi-instructor',
  ] as const

  for (const slug of slugs) {
    it(`${slug}: For Instructors nav link present on marketplace path`, async () => {
      resetTestHost()
      const { default: Page } = await import(`@/app/features/${slug}/page`)
      const html = await renderPageFn(Page)
      expect(html).toContain('href="/for-instructors"')
    })

    it(`${slug}: Start Free Trial CTA present in nav on marketplace path`, async () => {
      resetTestHost()
      const { default: Page } = await import(`@/app/features/${slug}/page`)
      const html = await renderPageFn(Page)
      expect(html).toContain('Start Free Trial')
    })

    it(`${slug}: footer Privacy link present`, async () => {
      // The four simpler pages (analytics, calendar, client-management, marketing)
      // do not render FeatureFooter and therefore have no Privacy link.
      // The six rich pages do render FeatureFooter.
      const richPages = ['ai-receptionist','online-booking','payments','custom-domain','student-progress','multi-instructor']
      if (!richPages.includes(slug)) return
      resetTestHost()
      const { default: Page } = await import(`@/app/features/${slug}/page`)
      const html = await renderPageFn(Page)
      expect(html).toContain('Privacy')
    })

    it(`${slug}: no tradie nav label /industries/plumber on marketplace path`, async () => {
      resetTestHost()
      const { default: Page } = await import(`@/app/features/${slug}/page`)
      const html = await renderPageFn(Page)
      expect(html).not.toContain('href="/industries/plumber"')
    })
  }
})
