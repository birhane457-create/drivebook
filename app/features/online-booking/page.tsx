import type { Metadata } from 'next'
import Link from 'next/link'
import { Calendar, CreditCard, Bell, CheckCircle, XCircle, ChevronRight, Zap, Clock, Users } from 'lucide-react'
import Logo from '@/components/Logo'
import { FeatureHero, heroPresets } from '@/components/features'
import { currentMarketingContext } from '@/lib/marketing/domain-config'
import { FEATURE_PAGE_META } from '@/lib/marketing/domain-config'
import { buildFeatureMetadata } from '@/lib/marketing/feature-metadata'

const MARKETPLACE_BASE_URL = process.env.NEXTAUTH_URL || 'https://drivebook.com.au'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeatureMetadata(ctx, '/features/online-booking', FEATURE_PAGE_META['online-booking'])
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

function TradieOnlineBookingPage({ registerUrl, base }: { registerUrl: string; base: string }) {
  const breadcrumbLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${base}/features` }, { '@type': 'ListItem', position: 3, name: 'Online Job Booking', item: `${base}/features/online-booking` }] }
  const faqLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Can customers book jobs at any time of day?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Your booking page is live 24/7. Customers can request a job or appointment at midnight, on weekends, or on public holidays \u2014 within the availability windows you set.' } }, { '@type': 'Question', name: 'How does payment work for online bookings?', acceptedAnswer: { '@type': 'Answer', text: 'Payment depends on your business type. For appointment-based trades, customers pay at booking time via card. For quote-based jobs, the AI captures the job request and you follow up with a quote. Payment is collected separately.' } }, { '@type': 'Question', name: 'Can I also record phone and offline bookings?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Phone, cash or in-person bookings can be recorded manually in your DriveBook dashboard. They appear alongside online bookings so your schedule is always complete.' } }, { '@type': 'Question', name: 'What happens if a customer cancels?', acceptedAnswer: { '@type': 'Answer', text: 'Your cancellation policy is applied automatically. Cancellations within your policy window trigger a charge or forfeit the deposit, depending on your settings.' } }] }
  const rows = [{ f: 'Customers can book anytime', online: true, manual: false }, { f: 'Real-time availability shown', online: true, manual: false }, { f: 'Automatic confirmation sent', online: true, manual: false }, { f: 'Payment or deposit collected', online: true, manual: false }, { f: 'No-show risk reduced', online: true, manual: false }, { f: 'Reminders sent automatically', online: true, manual: false }, { f: 'Calendar updated instantly', online: true, manual: false }, { f: 'Admin time required', online: false, manual: true }]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqLd) }} />
      <SiteHeader ctaHref={registerUrl} ctaLabel="Register your trade business" ctaGrad="from-violet-600 to-purple-600" />
      <main>
        <FeatureHero gradientClasses={heroPresets.violet.gradient} badgeIcon={Zap} badgeText="Available on all plans" badgeColors={heroPresets.violet.badgeColors} title={<>Online Job Booking for<br /><span className="bg-gradient-to-r from-violet-300 to-cyan-300 bg-clip-text text-transparent">Trade Businesses</span></>} description="Replace the phone tag, the missed calls and the manual calendar. Give customers a professional booking page where they can see your real availability, book instantly and lodge job requests while you are on-site." ctaHref={registerUrl} ctaText="Register your trade business \u2192" ctaGradient={heroPresets.violet.ctaGradient} ctaShadow={heroPresets.violet.ctaShadow} breadcrumb={{ parent: 'Features', parentHref: `${base}/features`, current: 'Online Job Booking' }} blobColor={heroPresets.violet.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <div className="text-center mb-12"><h2 className="text-3xl font-bold text-foreground mb-3">How It Works for Tradies</h2><p className="text-foreground/50">Three steps from search to confirmed job.</p></div>
          <div className="grid md:grid-cols-3 gap-6">
            {[{ n: '1', icon: Users, colour: 'from-cyan-600 to-blue-600', title: 'Customer finds your page', desc: 'Your DriveBook profile is indexed by Google. Customers searching for a plumber, electrician or beauty service in their area find you, see your availability, and can book or lodge a job request immediately.' }, { n: '2', icon: Calendar, colour: 'from-violet-600 to-purple-600', title: 'Customer books or lodges a request', desc: 'For appointment-based services, they pick a date and time from your real availability. For quote-based jobs, they submit their job details. No calls. No back-and-forth.' }, { n: '3', icon: CreditCard, colour: 'from-emerald-600 to-teal-600', title: 'Confirmation and payment', desc: 'The job or appointment confirms instantly. Deposit or payment is collected if applicable. The booking appears in your calendar and dashboard.' }].map(({ n, icon: Icon, colour, title, desc }) => (
              <div key={n} className="relative bg-white/[0.04] border border-border rounded-2xl p-6 hover:border-white/20 transition-all">
                <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${colour} flex items-center justify-center mb-4 shadow-lg`}><Icon className="h-5 w-5 text-foreground" /></div>
                <div className="absolute top-4 right-4 text-4xl font-black text-foreground/[0.06]">{n}</div>
                <h3 className="font-bold text-foreground mb-2">{title}</h3>
                <p className="text-foreground/60 text-sm leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-16 px-4">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground text-center mb-12">Everything Included for Service Businesses</h2>
            <div className="grid md:grid-cols-2 gap-4">
              {[{ icon: Clock, title: 'Real-time availability', desc: 'Customers only see slots that are genuinely open. Working hours, travel buffers and existing jobs are all respected automatically.' }, { icon: CreditCard, title: 'Deposit and payment collection', desc: 'Customers pay a deposit or full amount at booking time for appointment-based services. No chasing payments before the job.' }, { icon: Bell, title: 'Automatic reminders', desc: 'SMS and email reminders sent before the appointment. No-show rates drop without you doing anything.' }, { icon: Calendar, title: 'Phone and offline recording', desc: 'Cash or phone bookings can be recorded manually in your dashboard. Your complete schedule is always in one place.' }, { icon: CheckCircle, title: 'Cancellation policy enforcement', desc: 'Set your cancellation policy once. DriveBook charges the appropriate fee or forfeits the deposit automatically.' }, { icon: Zap, title: 'No double bookings', desc: 'Atomic slot reservation prevents two customers booking the same time simultaneously. First confirmation wins.' }].map(({ icon: Icon, title, desc }) => (
                <div key={title} className="flex gap-4 p-5 rounded-xl bg-white/[0.04] border border-border hover:border-white/20 transition-all">
                  <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-violet-600 to-indigo-600 flex items-center justify-center shrink-0"><Icon className="h-4 w-4 text-foreground" /></div>
                  <div><p className="font-semibold text-foreground text-sm mb-1">{title}</p><p className="text-foreground/55 text-xs leading-relaxed">{desc}</p></div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <h2 className="text-3xl font-bold text-foreground mb-3 text-center">Online Booking vs Phone and Text</h2>
          <p className="text-foreground/50 text-center mb-10 text-sm">Manual booking costs more time and customers than it appears.</p>
          <div className="overflow-x-auto rounded-2xl border border-border">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border bg-white/[0.04]"><th className="text-left p-4 text-foreground/60 font-semibold">Capability</th><th className="text-center p-4 text-violet-400 font-bold">Online (DriveBook)</th><th className="text-center p-4 text-foreground/50 font-semibold">Phone / Text</th></tr></thead>
              <tbody>{rows.map(({ f, online, manual }) => (<tr key={f} className="border-b border-border/60 hover:bg-white/[0.02]"><td className="p-4 text-foreground/80">{f}</td><td className="p-4 text-center">{online ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : <XCircle className="h-5 w-5 text-destructive/60 mx-auto" />}</td><td className="p-4 text-center">{manual ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : <XCircle className="h-5 w-5 text-destructive/60 mx-auto" />}</td></tr>))}</tbody>
            </table>
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: `${base}/features/ai-receptionist`, label: 'AI phone receptionist for trade businesses' }, { href: `${base}/features/payments`, label: 'Quotes, receipts and automatic payouts for tradies' }, { href: `${base}/features/calendar`, label: 'Job calendar and availability for service businesses' }, { href: `${base}/industries/plumber`, label: 'Online booking for plumbing businesses' }].map(({ href, label }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-violet-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-violet-900/60 to-indigo-900/60 border border-violet-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Your Booking Page is Ready in Minutes</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">Register your trade business, add your availability, and start taking online bookings today.</p>
            <Link href={registerUrl} className="inline-block bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-violet-500/20">Register your trade business &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required &middot; Live in under 10 minutes</p>
          </div>
        </section>
      </main>
      <SiteFooter base={base} />
    </div>
  )
}

function MarketplaceOnlineBookingPage() {
  const BASE_URL = MARKETPLACE_BASE_URL
  const breadcrumbJsonLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${BASE_URL}/features` }, { '@type': 'ListItem', position: 3, name: 'Online Booking', item: `${BASE_URL}/features/online-booking` }] }
  const faqJsonLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Can students book at any time of day?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Your booking page is live 24/7. Students can book at midnight, on weekends, or on public holidays \u2014 within the availability windows you set.' } }, { '@type': 'Question', name: 'How do I get paid for online bookings?', acceptedAnswer: { '@type': 'Answer', text: 'Students pay into their DriveBook wallet at booking time using a credit or debit card. The lesson cost is deducted from their wallet. You receive a weekly payout covering all completed lessons from the prior week.' } }, { '@type': 'Question', name: 'Can I also record cash and offline bookings?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. DriveBook lets you manually record cash, bank transfer, or phone bookings. They appear in your calendar alongside online bookings so your schedule is always complete.' } }, { '@type': 'Question', name: 'What happens if a student cancels?', acceptedAnswer: { '@type': 'Answer', text: 'Your cancellation policy is applied automatically. Cancellations within your policy window trigger a charge deducted from the student\u2019s wallet. You set the policy \u2014 DriveBook enforces it.' } }, { '@type': 'Question', name: 'Is there a limit on how many bookings I can take?', acceptedAnswer: { '@type': 'Answer', text: 'Booking limits depend on your subscription tier. BASIC has a monthly cap; PRO and above have no booking limits.' } }] }
  const comparisonRows = [{ feature: 'Students can book anytime', online: true, manual: false }, { feature: 'Real-time availability shown', online: true, manual: false }, { feature: 'Automatic confirmation sent', online: true, manual: false }, { feature: 'Payment collected at booking', online: true, manual: false }, { feature: 'No-show risk reduced', online: true, manual: false }, { feature: 'Cancellation policy enforced', online: true, manual: false }, { feature: 'Calendar updated instantly', online: true, manual: false }, { feature: 'Admin time required', online: false, manual: true }, { feature: "Works while you're teaching", online: true, manual: false }]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <SiteHeader ctaHref="/teach-with-drivebook" ctaLabel="Start Free Trial" ctaGrad="from-violet-600 to-indigo-600" />
      <main>
        <FeatureHero gradientClasses={heroPresets.violet.gradient} badgeIcon={Zap} badgeText="Available on all plans" badgeColors={heroPresets.violet.badgeColors} title={<>Online Booking for<br /><span className="bg-gradient-to-r from-violet-300 to-cyan-300 bg-clip-text text-transparent">Driving Instructors</span></>} description="Replace the phone tag, the text messages, and the manual calendar. Give students a professional booking page where they can see your real availability, book instantly, and pay upfront." ctaHref="/teach-with-drivebook" ctaText="Start Free Trial \u2192" ctaGradient={heroPresets.violet.ctaGradient} ctaShadow={heroPresets.violet.ctaShadow} secondaryLink={{ href: '/blog/why-online-booking-increases-revenue-driving-instructors', text: 'Why Online Booking Works' }} breadcrumb={{ parent: 'For Instructors', parentHref: '/for-instructors', current: 'Online Booking' }} blobColor={heroPresets.violet.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <div className="text-center mb-12"><h2 className="text-3xl font-bold text-foreground mb-3">How It Works</h2><p className="text-foreground/50">Three steps from search to confirmed lesson.</p></div>
          <div className="grid md:grid-cols-3 gap-6">
            {[{ n: '1', icon: Users, colour: 'from-cyan-600 to-blue-600', title: 'Student finds your page', desc: 'Your DriveBook profile is indexed by Google. Students searching \u201cdriving instructor [suburb]\u201d find you, see your availability, rates, vehicle type, and reviews.' }, { n: '2', icon: Calendar, colour: 'from-violet-600 to-purple-600', title: 'Student books online', desc: 'They pick a date and time from your real-time availability, enter their pickup address, and confirm. No calls. No back-and-forth. The whole process takes under two minutes.' }, { n: '3', icon: CreditCard, colour: 'from-emerald-600 to-teal-600', title: 'Payment collected, lesson confirmed', desc: 'The lesson cost is deducted from the student\u2019s wallet at booking time. Both of you receive confirmation instantly. The booking appears in your dashboard.' }].map(({ n, icon: Icon, colour, title, desc }) => (
              <div key={n} className="relative bg-white/[0.04] border border-border rounded-2xl p-6 hover:border-white/20 transition-all">
                <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${colour} flex items-center justify-center mb-4 shadow-lg`}><Icon className="h-5 w-5 text-foreground" /></div>
                <div className="absolute top-4 right-4 text-4xl font-black text-foreground/[0.06]">{n}</div>
                <h3 className="font-bold text-foreground mb-2">{title}</h3>
                <p className="text-foreground/60 text-sm leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-16 px-4">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground text-center mb-12">Everything Included</h2>
            <div className="grid md:grid-cols-2 gap-4">
              {[{ icon: Clock, title: 'Real-time availability', desc: 'Students only see slots that are genuinely open. Booking buffers, working hours, and existing appointments are all respected automatically.' }, { icon: CreditCard, title: 'Upfront payment', desc: 'Students pay via card into their wallet before the lesson happens. No chasing payments. No cash on the day.' }, { icon: Bell, title: 'Automatic reminders', desc: 'SMS and email reminders sent 24 hours before and on the day. No-show rates drop significantly without you doing anything.' }, { icon: Calendar, title: 'Offline booking recording', desc: 'Cash or phone bookings can be recorded manually in your dashboard. Your complete schedule is always in one place.' }, { icon: CheckCircle, title: 'Cancellation policy enforcement', desc: 'Set your cancellation policy once. DriveBook charges the appropriate fee automatically when a student cancels inside the window.' }, { icon: Zap, title: 'No double bookings', desc: 'Slot reservation prevents two students from booking the same time simultaneously. Atomic checkout \u2014 the first confirmation wins.' }].map(({ icon: Icon, title, desc }) => (
                <div key={title} className="flex gap-4 p-5 rounded-xl bg-white/[0.04] border border-border hover:border-white/20 transition-all">
                  <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-violet-600 to-indigo-600 flex items-center justify-center shrink-0"><Icon className="h-4 w-4 text-foreground" /></div>
                  <div><p className="font-semibold text-foreground text-sm mb-1">{title}</p><p className="text-foreground/55 text-xs leading-relaxed">{desc}</p></div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <h2 className="text-3xl font-bold text-foreground mb-3 text-center">Online Booking vs Manual Booking</h2>
          <p className="text-foreground/50 text-center mb-10 text-sm">Manual booking costs you more time and money than it looks.</p>
          <div className="overflow-x-auto rounded-2xl border border-border">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border bg-white/[0.04]"><th className="text-left p-4 text-foreground/60 font-semibold">Capability</th><th className="text-center p-4 text-violet-400 font-bold">Online (DriveBook)</th><th className="text-center p-4 text-foreground/50 font-semibold">Phone / Text</th></tr></thead>
              <tbody>{comparisonRows.map(({ feature, online, manual }) => (<tr key={feature} className="border-b border-border/60 hover:bg-white/[0.02]"><td className="p-4 text-foreground/80">{feature}</td><td className="p-4 text-center">{online ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : <XCircle className="h-5 w-5 text-destructive/60 mx-auto" />}</td><td className="p-4 text-center">{manual ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : <XCircle className="h-5 w-5 text-destructive/60 mx-auto" />}</td></tr>))}</tbody>
            </table>
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqJsonLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: '/blog/why-online-booking-increases-revenue-driving-instructors', label: 'Why online booking increases revenue for driving instructors' }, { href: '/blog/why-students-prefer-booking-driving-lessons-online', label: 'Why students prefer booking driving lessons online' }, { href: '/blog/how-to-stop-double-bookings-driving-instructor', label: 'How to stop double bookings forever' }, { href: '/blog/drivebook-subdomain-booking-page-explained', label: 'Your DriveBook booking page explained' }].map(({ href, label }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-violet-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-violet-900/60 to-indigo-900/60 border border-violet-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Your Booking Page is Ready in Minutes</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">Set up your DriveBook profile, add your availability, and start taking online bookings today.</p>
            <Link href="/teach-with-drivebook" className="inline-block bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-violet-500/20">Start Free Trial &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required &middot; Live in under 10 minutes</p>
          </div>
        </section>
      </main>
      <SiteFooter base={MARKETPLACE_BASE_URL} />
    </div>
  )
}

export default async function OnlineBookingPage() {
  const ctx = currentMarketingContext()
  if (ctx.audience === 'tradies') return <TradieOnlineBookingPage registerUrl={ctx.registerUrl} base={ctx.canonicalOrigin} />
  return <MarketplaceOnlineBookingPage />
}
