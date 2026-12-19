import type { Metadata } from 'next'
import Link from 'next/link'
import { CreditCard, CheckCircle, ChevronRight, Zap, Shield, Clock, BarChart3, Package, FileText } from 'lucide-react'
import Logo from '@/components/Logo'
import { FeatureHero, heroPresets } from '@/components/features'
import { currentMarketingContext } from '@/lib/marketing/domain-config'
import { FEATURE_PAGE_META } from '@/lib/marketing/domain-config'
import { buildFeatureMetadata } from '@/lib/marketing/feature-metadata'

const MARKETPLACE_BASE_URL = process.env.NEXTAUTH_URL || 'https://drivebook.com.au'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeatureMetadata(ctx, '/features/payments', FEATURE_PAGE_META['payments'])
}

function SiteHeader({ ctaHref, ctaLabel, ctaGrad }: { ctaHref: string; ctaLabel: string; ctaGrad: string }) {
  return (
    <header className="border-b border-border bg-background/80 backdrop-blur-xl sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
        <Link href="/" className="no-underline"><Logo size={34} dark /></Link>
        <nav className="hidden md:flex items-center gap-1 text-sm">
          <Link href="/for-instructors" className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline">For Instructors</Link>
          <Link href="/platform" className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline">Platform</Link>
          <Link href="/blog" className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline">Blog</Link>
          <Link href={ctaHref} className={`ml-2 bg-gradient-to-r ${ctaGrad} text-white px-5 py-2 rounded-xl font-bold text-sm no-underline transition-all`}>{ctaLabel}</Link>
        </nav>
      </div>
    </header>
  )
}
function SiteFooter({ base }: { base: string }) {
  return (
    <footer className="border-t border-border py-10 mt-16 text-center text-foreground/40 text-sm">
      <p>&copy; {new Date().getFullYear()} DriveBook &middot; <Link href={`${base}/privacy`} className="hover:text-foreground/60 no-underline">Privacy</Link> &middot; <Link href={`${base}/terms`} className="hover:text-foreground/60 no-underline">Terms</Link></p>
    </footer>
  )
}

function TradiePaymentsPage({ registerUrl, base }: { registerUrl: string; base: string }) {
  const breadcrumbLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${base}/features` }, { '@type': 'ListItem', position: 3, name: 'Payments', item: `${base}/features/payments` }] }
  const faqLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'How does payment work for trade jobs?', acceptedAnswer: { '@type': 'Answer', text: 'For appointment-based services, customers pay at booking time via card. For quote-based jobs, DriveBook records the quote and allows you to issue an invoice and collect payment when the job is complete.' } }, { '@type': 'Question', name: 'When do tradies get paid?', acceptedAnswer: { '@type': 'Answer', text: 'Platform payments are transferred weekly on Tuesdays, covering all completed jobs from the prior week. The payout is calculated after deducting the platform commission.' } }, { '@type': 'Question', name: 'Can I issue professional receipts and invoices?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. DriveBook generates professional receipts for every payment and invoices for quote-based jobs. These can be shared with customers directly from the dashboard.' } }, { '@type': 'Question', name: 'Can I record cash or bank transfer payments?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Cash and bank transfer payments can be recorded manually in your DriveBook dashboard. They appear in your records alongside online payments.' } }] }
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqLd) }} />
      <SiteHeader ctaHref={registerUrl} ctaLabel="Register your trade business" ctaGrad="from-violet-600 to-purple-600" />
      <main>
        <FeatureHero gradientClasses={heroPresets.emerald.gradient} badgeIcon={Shield} badgeText="Powered by Stripe \u00b7 PCI compliant" badgeColors={heroPresets.emerald.badgeColors} title={<>Quotes, Receipts and Payouts.<br /><span className="bg-gradient-to-r from-emerald-300 to-cyan-300 bg-clip-text text-transparent">No Paperwork.</span></>} description="Capture job quotes, issue professional receipts, collect deposits and receive automatic weekly payouts. DriveBook keeps your trade business&apos;s finances clean without admin." ctaHref={registerUrl} ctaText="Register your trade business \u2192" ctaGradient={heroPresets.emerald.ctaGradient} ctaShadow={heroPresets.emerald.ctaShadow} breadcrumb={{ parent: 'Features', parentHref: `${base}/features`, current: 'Payments' }} blobColor={heroPresets.emerald.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <h2 className="text-3xl font-bold text-foreground text-center mb-3">How Money Flows for Tradies</h2>
          <p className="text-foreground/50 text-center text-sm mb-12">From quote to customer payment to your bank account.</p>
          <div className="space-y-3 max-w-2xl mx-auto">
            {[{ n: '1', label: 'Customer requests a job or books an appointment', detail: 'The booking is confirmed and a deposit or full payment is collected if applicable. For quote jobs, the request is logged for your follow-up.' }, { n: '2', label: 'You issue a quote (quote-based jobs)', detail: 'Generate and send a professional quote directly from DriveBook. Customer accepts and pays the deposit via card.' }, { n: '3', label: 'Job is completed', detail: 'Mark the job as complete in your dashboard. A professional receipt is generated automatically and sent to the customer.' }, { n: '4', label: 'Weekly payout runs', detail: 'Every Tuesday, DriveBook calculates all completed jobs from the prior week, deducts the platform commission, and initiates the payout to you.' }, { n: '5', label: 'Funds arrive in your bank account', detail: 'Funds arrive in your nominated bank account. Full payout breakdown visible in your DriveBook dashboard.' }].map(({ n, label, detail }) => (
              <div key={n} className="flex gap-4 p-4 rounded-xl bg-white/[0.04] border border-border hover:border-emerald-500/30 transition-all">
                <div className="w-8 h-8 rounded-full bg-gradient-to-br from-emerald-600 to-teal-600 flex items-center justify-center text-sm font-bold text-white shrink-0">{n}</div>
                <div><p className="font-semibold text-foreground text-sm mb-0.5">{label}</p><p className="text-foreground/55 text-xs leading-relaxed">{detail}</p></div>
              </div>
            ))}
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-14 px-4">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground text-center mb-12">Everything in the Payment System</h2>
            <div className="grid md:grid-cols-2 gap-5">
              {[{ icon: FileText, title: 'Quote generation', desc: 'Create and send professional quotes to customers. They accept and pay the deposit via card. All tracked in your dashboard.' }, { icon: Package, title: 'Deposit and full payment collection', desc: 'Collect a deposit at booking time or the full amount at job completion. Flexible for different trade business models.' }, { icon: Clock, title: 'Weekly automatic payouts', desc: 'Every Tuesday for the prior week\u2019s completed jobs. Consistent, predictable, no manual action.' }, { icon: BarChart3, title: 'Revenue dashboard', desc: 'Total revenue, completed jobs, payout history, and pending quotes. Export for your accountant.' }, { icon: Shield, title: 'Stripe-powered security', desc: 'PCI DSS Level 1 compliant. No card data on DriveBook servers. Industry-standard fraud protection.' }, { icon: CheckCircle, title: 'Professional receipts', desc: 'Receipts generated automatically for every payment. Sent directly to the customer and stored in your records.' }].map(({ icon: Icon, title, desc }) => (
                <div key={title} className="flex gap-4 p-5 rounded-xl bg-white/[0.04] border border-border hover:border-emerald-500/30 transition-all">
                  <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-emerald-600 to-teal-600 flex items-center justify-center shrink-0"><Icon className="h-4 w-4 text-foreground" /></div>
                  <div><p className="font-semibold text-foreground text-sm mb-1">{title}</p><p className="text-foreground/55 text-xs leading-relaxed">{desc}</p></div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 py-12 pb-8">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: `${base}/features/online-booking`, label: 'Online job booking for trade businesses' }, { href: `${base}/features/ai-receptionist`, label: 'AI phone receptionist for tradies' }, { href: `${base}/features/analytics`, label: 'Revenue and job analytics for service businesses' }, { href: `${base}/industries/plumber`, label: 'Payments and receipts for plumbing businesses' }].map(({ href, label }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-emerald-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-emerald-900/60 to-teal-900/60 border border-emerald-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Stop Chasing Invoices</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">DriveBook&apos;s payment system is included on all plans. Collect deposits, issue receipts and get paid weekly automatically.</p>
            <Link href={registerUrl} className="inline-block bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-emerald-500/20">Register your trade business &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required</p>
          </div>
        </section>
      </main>
      <SiteFooter base={base} />
    </div>
  )
}

function MarketplacePaymentsPage() {
  const BASE_URL = MARKETPLACE_BASE_URL
  const breadcrumbJsonLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${BASE_URL}/features` }, { '@type': 'ListItem', position: 3, name: 'Payments', item: `${BASE_URL}/features/payments` }] }
  const faqJsonLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'How do students pay for lessons on DriveBook?', acceptedAnswer: { '@type': 'Answer', text: 'Students load credit into their DriveBook wallet using a card payment. When they book a lesson, the cost is deducted from their wallet automatically. They never need to pay again for each individual lesson once the wallet is loaded.' } }, { '@type': 'Question', name: 'When do instructors get paid?', acceptedAnswer: { '@type': 'Answer', text: 'Instructors receive a weekly payout every Tuesday covering all completed lessons from the prior week. The payout is automatically calculated after deducting the platform commission.' } }, { '@type': 'Question', name: 'What payment methods do students use?', acceptedAnswer: { '@type': 'Answer', text: 'Students pay via credit or debit card through Stripe. All major Australian cards are accepted. DriveBook never stores card details \u2014 all payment processing is handled by Stripe.' } }, { '@type': 'Question', name: 'Can I record cash payments in DriveBook?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Cash and bank transfer payments can be recorded manually in your DriveBook dashboard. They appear in your revenue records alongside online payments.' } }, { '@type': 'Question', name: 'How are refunds handled?', acceptedAnswer: { '@type': 'Answer', text: 'Cancellation refunds are returned to the student\u2019s wallet automatically. Refunds to the original payment card are available on request through DriveBook support.' } }] }
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <SiteHeader ctaHref="/teach-with-drivebook" ctaLabel="Start Free Trial" ctaGrad="from-emerald-600 to-teal-600" />
      <main>
        <FeatureHero gradientClasses={heroPresets.emerald.gradient} badgeIcon={Shield} badgeText="Powered by Stripe \u00b7 PCI compliant" badgeColors={heroPresets.emerald.badgeColors} title={<>Get Paid Automatically.<br /><span className="bg-gradient-to-r from-emerald-300 to-cyan-300 bg-clip-text text-transparent">Chase Nothing.</span></>} description="Students pay upfront when booking. Lesson costs are deducted automatically. You receive a weekly payout without lifting a finger." ctaHref="/teach-with-drivebook" ctaText="Start Free Trial \u2192" ctaGradient={heroPresets.emerald.ctaGradient} ctaShadow={heroPresets.emerald.ctaShadow} breadcrumb={{ parent: 'For Instructors', parentHref: '/for-instructors', current: 'Payments' }} blobColor={heroPresets.emerald.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <h2 className="text-3xl font-bold text-foreground text-center mb-3">How Money Flows</h2>
          <p className="text-foreground/50 text-center text-sm mb-12">From student card to instructor bank account \u2014 fully automated.</p>
          <div className="space-y-3 max-w-2xl mx-auto">
            {[{ n: '1', label: 'Student loads wallet', detail: 'Student pays via card into their DriveBook wallet. Stripe processes the payment. Card details never touch DriveBook servers.' }, { n: '2', label: 'Student books a lesson', detail: 'Lesson cost is deducted from wallet at booking time. Booking is confirmed. Student receives SMS confirmation.' }, { n: '3', label: 'Lesson takes place', detail: 'Instructor marks the lesson as complete in their dashboard. The booking status updates to Completed.' }, { n: '4', label: 'Weekly payout runs', detail: 'Every Tuesday, DriveBook calculates all completed lessons from the prior week, deducts platform commission, and initiates the payout to the instructor.' }, { n: '5', label: 'Instructor receives payment', detail: 'Funds arrive in the instructor\u2019s bank account. Detailed payout breakdown visible in the DriveBook dashboard.' }].map(({ n, label, detail }) => (
              <div key={n} className="flex gap-4 p-4 rounded-xl bg-white/[0.04] border border-border hover:border-emerald-500/30 transition-all">
                <div className="w-8 h-8 rounded-full bg-gradient-to-br from-emerald-600 to-teal-600 flex items-center justify-center text-sm font-bold text-white shrink-0">{n}</div>
                <div><p className="font-semibold text-foreground text-sm mb-0.5">{label}</p><p className="text-foreground/55 text-xs leading-relaxed">{detail}</p></div>
              </div>
            ))}
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-14 px-4">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground text-center mb-12">Everything in the Payment System</h2>
            <div className="grid md:grid-cols-2 gap-5">
              {[{ icon: CreditCard, title: 'Student wallet', desc: 'Pre-loaded credit model. Students top up and lessons are automatically deducted. No individual payments per lesson.' }, { icon: Package, title: 'Lesson packages', desc: 'Offer 5, 10, or 20-hour packages at a discount. Students buy upfront; hours are deducted per lesson. Improves your cash flow and their commitment.' }, { icon: Clock, title: 'Weekly automatic payouts', desc: 'Every Tuesday for the prior week\u2019s completed lessons. Consistent, predictable, no manual action.' }, { icon: BarChart3, title: 'Revenue dashboard', desc: 'Total revenue, completed lessons, payout history, and per-instructor breakdown (school plans). Export for your accountant.' }, { icon: Shield, title: 'Stripe-powered security', desc: 'PCI DSS Level 1 compliant. No card data on DriveBook servers. Industry-standard fraud protection.' }, { icon: CheckCircle, title: 'Automatic refund handling', desc: 'Cancellation fees are charged per your policy. Refunds returned to student wallet immediately, or to card on request.' }].map(({ icon: Icon, title, desc }) => (
                <div key={title} className="flex gap-4 p-5 rounded-xl bg-white/[0.04] border border-border hover:border-emerald-500/30 transition-all">
                  <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-emerald-600 to-teal-600 flex items-center justify-center shrink-0"><Icon className="h-4 w-4 text-foreground" /></div>
                  <div><p className="font-semibold text-foreground text-sm mb-1">{title}</p><p className="text-foreground/55 text-xs leading-relaxed">{desc}</p></div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 py-12 pb-8">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqJsonLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: '/blog/how-drivebook-wallet-works', title: 'How the DriveBook student wallet works' }, { href: '/blog/understanding-weekly-instructor-payouts-drivebook', title: 'Understanding weekly instructor payouts' }, { href: '/blog/how-lesson-packages-improve-cash-flow-driving-instructors', title: 'How lesson packages improve cash flow' }, { href: '/blog/why-accepting-online-payments-gets-you-more-serious-students', title: 'Why online payments get you more serious students' }].map(({ href, title: lbl }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{lbl}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-emerald-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-emerald-900/60 to-teal-900/60 border border-emerald-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Stop Chasing Payments</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">DriveBook&apos;s payment system is included on all plans. Students pay upfront, you get paid weekly.</p>
            <Link href="/teach-with-drivebook" className="inline-block bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-emerald-500/20">Start Free Trial &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required</p>
          </div>
        </section>
      </main>
      <SiteFooter base={MARKETPLACE_BASE_URL} />
    </div>
  )
}

export default async function PaymentsPage() {
  const ctx = currentMarketingContext()
  if (ctx.audience === 'tradies') return <TradiePaymentsPage registerUrl={ctx.registerUrl} base={ctx.canonicalOrigin} />
  return <MarketplacePaymentsPage />
}
