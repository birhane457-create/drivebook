import type { Metadata } from 'next'
import Link from 'next/link'
import { Phone, Clock, CheckCircle, XCircle, ChevronRight, Zap, MessageSquare, Calendar, Wrench } from 'lucide-react'
import Logo from '@/components/Logo'
import { FeatureHero, heroPresets } from '@/components/features'
import { currentMarketingContext } from '@/lib/marketing/domain-config'
import { FEATURE_PAGE_META } from '@/lib/marketing/domain-config'
import { buildFeatureMetadata } from '@/lib/marketing/feature-metadata'

/**
 * AI Receptionist feature page — host-aware rendering.
 *
 * Marketplace host (drivebook.com.au): driving-school-specific content,
 * byte-identical to the Stage 1 baseline (restored from 0304041db).
 *
 * Tradie host (drivebook.au): genuine service-business content — different
 * hero, body copy, comparison table, FAQs, structured data, internal links
 * and registration CTA. No driving-school claims on the tradie path.
 */

const MARKETPLACE_BASE_URL = process.env.NEXTAUTH_URL || 'https://drivebook.com.au'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeatureMetadata(ctx, '/features/ai-receptionist', FEATURE_PAGE_META['ai-receptionist'])
}

// ── Shared chrome ─────────────────────────────────────────────────────────────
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

// ── Tradie page ───────────────────────────────────────────────────────────────
function TradieAIReceptionistPage({ registerUrl, base }: { registerUrl: string; base: string }) {
  const softwareLd = {
    '@context': 'https://schema.org', '@type': 'SoftwareApplication',
    name: 'DriveBook AI Receptionist for Tradies',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'AUD', description: 'Included in DriveBook PRO plan and above' },
    featureList: ['AI voice receptionist for trade businesses', '24/7 phone answering', 'Callback request capture', 'Job quote request logging', 'Real-time calendar integration', 'SMS confirmation', 'Multi-language support'],
    description: 'DriveBook AI Receptionist answers every call for trade and service businesses 24/7. It captures job requests, lodges callbacks and books appointments straight into your calendar while you are on the tools.',
    url: `${base}/features/ai-receptionist`,
    provider: { '@type': 'Organization', name: 'DriveBook', url: base },
    audience: { '@type': 'Audience', audienceType: 'Trade and service businesses in Australia' },
  }
  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: base },
      { '@type': 'ListItem', position: 2, name: 'Features', item: `${base}/features` },
      { '@type': 'ListItem', position: 3, name: 'AI Receptionist', item: `${base}/features/ai-receptionist` },
    ],
  }
  const faqLd = {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: [
      { '@type': 'Question', name: 'Does the AI receptionist work with my existing phone number?', acceptedAnswer: { '@type': 'Answer', text: 'DriveBook provides a dedicated AU phone number for your AI receptionist. You can forward your existing mobile or landline to it, or use the DriveBook number directly on your website and business cards.' } },
      { '@type': 'Question', name: 'What does the AI do when it cannot answer a question?', acceptedAnswer: { '@type': 'Answer', text: 'For anything requiring a quote or site visit, the AI takes a callback request: it asks for the caller\'s name, number and job reason, reads those details back, and only confirms once you accept them. The request then appears in your DriveBook dashboard.' } },
      { '@type': 'Question', name: 'Is the AI available outside business hours?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. The AI answers calls at any time, including weekends and public holidays. Job requests and callbacks are logged immediately so you can follow up the next morning.' } },
      { '@type': 'Question', name: 'Will customers know they are talking to an AI?', acceptedAnswer: { '@type': 'Answer', text: 'The AI introduces itself as a booking assistant for your business. It is professional and efficient. Most customers simply want to lodge a job request or book an appointment, and the AI handles that well.' } },
      { '@type': 'Question', name: 'Which trade businesses can use the AI receptionist?', acceptedAnswer: { '@type': 'Answer', text: 'Plumbing, electrical, beauty and personal care, and tax and accounting businesses can register today. The AI receptionist is included in DriveBook PRO and above.' } },
    ],
  }
  const comparison = [
    { feature: '24/7 availability', ai: true, human: false },
    { feature: 'Answers during your jobs', ai: true, human: false },
    { feature: 'Logs callback details immediately', ai: true, human: false },
    { feature: 'Instant SMS confirmation', ai: true, human: false },
    { feature: 'Multi-language support', ai: true, human: 'partial' as const },
    { feature: 'Cost', ai: 'Included in PRO+', human: '$40,000+/yr' },
    { feature: 'Complex quoting decisions', ai: false, human: true },
  ]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqLd) }} />
      <SiteHeader ctaHref={registerUrl} ctaLabel="Register your trade business" ctaGrad="from-violet-600 to-purple-600" />
      <main>
        <FeatureHero
          gradientClasses={heroPresets.pink.gradient}
          badgeIcon={Zap}
          badgeText="Available on PRO and above"
          badgeColors={heroPresets.pink.badgeColors}
          title={<>Your Trade Business&apos;s<br /><span className="bg-gradient-to-r from-pink-300 to-violet-300 bg-clip-text text-transparent">24/7 AI Receptionist</span></>}
          description="Every missed call is a job you lose to a competitor. DriveBook&apos;s AI receptionist answers immediately, captures the job request, lodges the callback — while you are on the tools."
          ctaHref={registerUrl}
          ctaText="Register your trade business &rarr;"
          ctaGradient={heroPresets.pink.ctaGradient}
          ctaShadow={heroPresets.pink.ctaShadow}
          breadcrumb={{ parent: 'Features', parentHref: `${base}/features`, current: 'AI Receptionist' }}
          blobColor={heroPresets.pink.blobColor}
        />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <div className="grid md:grid-cols-2 gap-8 items-center">
            <div>
              <h2 className="text-3xl font-bold text-foreground mb-4">You&apos;re on the job. The phone rings. You can&apos;t answer.</h2>
              <p className="text-foreground/60 leading-relaxed mb-4">Tradies miss calls constantly &mdash; because every job demands full attention. A customer who does not reach you on the first call rarely calls back. They move on to the next tradie in the search results.</p>
              <p className="text-foreground/60 leading-relaxed">The AI receptionist solves this. It picks up every call, asks for the job details, reads them back for confirmation, and lodges the callback or appointment &mdash; without you doing anything.</p>
            </div>
            <div className="space-y-3">
              {['A customer calls during your morning job', 'AI answers immediately', 'AI asks for name, number and job reason', 'Caller confirms the details', 'Callback lodged in your DriveBook dashboard', 'You call back when free and win the job'].map((step, i) => (
                <div key={step} className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.04] border border-border">
                  <div className="w-6 h-6 rounded-full bg-gradient-to-br from-pink-600 to-violet-600 flex items-center justify-center text-xs font-bold text-white shrink-0">{i + 1}</div>
                  <span className="text-foreground/80 text-sm">{step}</span>
                  {i === 5 && <CheckCircle className="h-4 w-4 text-emerald-400 ml-auto shrink-0" />}
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-16 px-4">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground text-center mb-12">What the AI Receptionist Does for Tradies</h2>
            <div className="grid md:grid-cols-3 gap-6">
              {[
                { icon: Clock, colour: 'from-pink-600 to-rose-600', title: '24/7 &mdash; Including Weekends', desc: 'Answers calls any time. Customers who search Sunday evening can lodge a job request immediately rather than waiting until Monday morning.' },
                { icon: Wrench, colour: 'from-violet-600 to-purple-600', title: 'Job Request Capture', desc: 'Asks for the caller&apos;s name, number, job reason and preferred time. Reads details back for confirmation before saving. No lost callbacks.' },
                { icon: MessageSquare, colour: 'from-cyan-600 to-blue-600', title: 'Instant SMS to Customer', desc: 'The moment a callback or appointment is confirmed, the customer receives an SMS so they know their request was received.' },
                { icon: Calendar, colour: 'from-emerald-600 to-teal-600', title: 'Live Calendar Bookings', desc: 'For industries where direct booking applies, the AI offers real slots from your live calendar and books without double-booking.' },
                { icon: Zap, colour: 'from-amber-500 to-orange-500', title: 'Zero Setup Per Call', desc: 'No scripting, no training. The AI reads your business profile and acts on it. Update your availability and the AI adapts immediately.' },
                { icon: CheckCircle, colour: 'from-indigo-600 to-violet-600', title: 'All Requests in Dashboard', desc: 'Every AI-captured callback appears in your DriveBook dashboard. Full customer details, job reason, preferred time, and status.' },
              ].map(({ icon: Icon, colour, title, desc }) => (
                <div key={title} className="bg-white/[0.04] border border-border rounded-2xl p-6 hover:border-white/20 transition-all">
                  <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${colour} flex items-center justify-center mb-4 shadow-lg`}><Icon className="h-5 w-5 text-foreground" /></div>
                  <h3 className="font-bold text-foreground mb-2" dangerouslySetInnerHTML={{ __html: title }} />
                  <p className="text-foreground/60 text-sm leading-relaxed" dangerouslySetInnerHTML={{ __html: desc }} />
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <h2 className="text-3xl font-bold text-foreground mb-3 text-center">AI Receptionist vs Human Receptionist</h2>
          <p className="text-foreground/50 text-center mb-10 text-sm">For most trade businesses, a human receptionist is not viable. AI fills the gap.</p>
          <div className="overflow-x-auto rounded-2xl border border-border">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border bg-white/[0.04]">
                <th className="text-left p-4 text-foreground/60 font-semibold">Feature</th>
                <th className="text-center p-4 text-pink-400 font-bold">AI Receptionist</th>
                <th className="text-center p-4 text-foreground/50 font-semibold">Human Receptionist</th>
              </tr></thead>
              <tbody>{comparison.map(({ feature, ai, human }) => (
                <tr key={feature} className="border-b border-border/60 hover:bg-white/[0.02]">
                  <td className="p-4 text-foreground/80">{feature}</td>
                  <td className="p-4 text-center">{ai === true ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : ai === false ? <XCircle className="h-5 w-5 text-destructive/60 mx-auto" /> : <span className="text-pink-300 font-semibold text-xs">{ai}</span>}</td>
                  <td className="p-4 text-center">{human === true ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : human === false ? <XCircle className="h-5 w-5 text-destructive/60 mx-auto" /> : human === 'partial' ? <span className="text-yellow-400 text-xs font-semibold">Partial</span> : <span className="text-foreground/50 text-xs">{human}</span>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">
            {faqLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (
              <div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5">
                <p className="font-semibold text-foreground mb-2 text-sm">{q}</p>
                <p className="text-foreground/60 text-sm leading-relaxed">{a}</p>
              </div>
            ))}
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">
            {[
              { href: `${base}/features/online-booking`, label: 'Online job booking for trade businesses' },
              { href: `${base}/features/payments`, label: 'Quotes, receipts and automatic payouts for tradies' },
              { href: `${base}/features/calendar`, label: 'Job calendar and availability for service businesses' },
              { href: `${base}/industries/plumber`, label: 'AI receptionist for plumbers' },
            ].map(({ href, label }) => (
              <Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group">
                <span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span>
                <ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-pink-400 shrink-0 ml-3" />
              </Link>
            ))}
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-pink-900/60 to-violet-900/60 border border-pink-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Stop Losing Jobs to Voicemail</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">The AI receptionist is included in every DriveBook PRO plan. Register your trade business and start your free trial today.</p>
            <Link href={registerUrl} className="inline-block bg-gradient-to-r from-pink-600 to-violet-600 hover:from-pink-500 hover:to-violet-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-pink-500/20">Register your trade business &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required &middot; Full PRO features during trial</p>
          </div>
        </section>
      </main>
      <SiteFooter base={base} />
    </div>
  )
}

// ── Marketplace page (unchanged from Stage 1 baseline) ────────────────────────
function MarketplaceAIReceptionistPage() {
  const BASE_URL = MARKETPLACE_BASE_URL
  const softwareJsonLd = { '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'DriveBook AI Receptionist', applicationCategory: 'BusinessApplication', operatingSystem: 'Web, iOS, Android', offers: { '@type': 'Offer', price: '0', priceCurrency: 'AUD', description: 'Included in DriveBook PRO plan and above' }, featureList: ['AI voice receptionist for driving schools', '24/7 phone answering', 'Automated lesson booking via phone', 'Real-time calendar integration', 'SMS booking confirmation', 'Multi-language support', 'Cancellation and reschedule handling', 'Call drop recovery', 'Duplicate booking detection'], description: 'DriveBook AI Receptionist is a voice AI that answers phone calls for driving instructors 24/7. It books lessons, checks live availability, sends SMS confirmations, and handles cancellations \u2014 all without the instructor needing to configure anything.', url: `${BASE_URL}/features/ai-receptionist`, provider: { '@type': 'Organization', name: 'DriveBook', url: BASE_URL }, audience: { '@type': 'Audience', audienceType: 'Driving instructors and driving schools in Australia' } }
  const breadcrumbJsonLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${BASE_URL}/features` }, { '@type': 'ListItem', position: 3, name: 'AI Receptionist', item: `${BASE_URL}/features/ai-receptionist` }] }
  const faqJsonLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Does the AI receptionist work with my existing phone number?', acceptedAnswer: { '@type': 'Answer', text: 'DriveBook provides a dedicated AU phone number for your AI receptionist. You can forward your existing number to it or use the DriveBook number directly on your marketing materials.' } }, { '@type': 'Question', name: "What happens if the AI can't answer a question?", acceptedAnswer: { '@type': 'Answer', text: "For anything outside of booking, availability, and basic pricing, the AI directs callers to message you directly. It doesn't make up answers for complex questions." } }, { '@type': 'Question', name: 'Can the AI book in languages other than English?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. The AI can detect and respond in multiple languages. This is particularly useful for instructors who teach students who prefer Arabic, Mandarin, or other languages.' } }, { '@type': 'Question', name: 'Is the AI available 24 hours a day?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. The AI receptionist answers calls at any time \u2014 including outside your working hours, on weekends, and on public holidays. Bookings are only offered within your available slots, but the AI itself is always available.' } }, { '@type': 'Question', name: "Will students know they're talking to an AI?", acceptedAnswer: { '@type': 'Answer', text: "The AI introduces itself as a booking assistant for your driving school. It is professional and efficient. Most students simply want to book a lesson quickly \u2014 the AI does this well." } }] }
  const comparisonRows = [{ feature: '24/7 availability', ai: true, human: false, note: 'Human receptionists work set hours' }, { feature: 'Answers during your lessons', ai: true, human: false, note: "You can't take calls while teaching" }, { feature: 'Real-time calendar access', ai: true, human: 'partial' as const, note: 'Human needs access to your diary' }, { feature: 'Instant SMS confirmation', ai: true, human: false, note: 'Human needs to send separately' }, { feature: 'Never misses a call', ai: true, human: false, note: 'Humans have limited lines' }, { feature: 'Multi-language support', ai: true, human: 'partial' as const, note: 'Depends on staff language skills' }, { feature: 'Cost', ai: 'Included in PRO+', human: '$40,000+/yr', note: 'Part-time receptionist salary' }, { feature: 'Complex conversations', ai: false, human: true, note: 'AI handles booking only' }]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareJsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <SiteHeader ctaHref="/teach-with-drivebook" ctaLabel="Start Free Trial" ctaGrad="from-pink-600 to-violet-600" />
      <main>
        <FeatureHero gradientClasses={heroPresets.pink.gradient} badgeIcon={Zap} badgeText="Available on PRO and above" badgeColors={heroPresets.pink.badgeColors} title={<>Your Driving School&apos;s<br /><span className="bg-gradient-to-r from-pink-300 to-violet-300 bg-clip-text text-transparent">24/7 AI Receptionist</span></>} description="Every missed call is a potential booking lost. DriveBook&apos;s AI receptionist answers immediately, checks your live calendar, confirms the lesson, and sends the student an SMS \u2014 while you&apos;re in the car teaching." ctaHref="/teach-with-drivebook" ctaText="Start Free Trial \u2192" ctaGradient={heroPresets.pink.ctaGradient} ctaShadow={heroPresets.pink.ctaShadow} secondaryLink={{ href: '/blog/drivebook-ai-phone-receptionist-driving-instructors', text: 'How It Works' }} breadcrumb={{ parent: 'For Instructors', parentHref: '/for-instructors', current: 'AI Receptionist' }} blobColor={heroPresets.pink.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <div className="grid md:grid-cols-2 gap-8 items-center">
            <div>
              <h2 className="text-3xl font-bold text-foreground mb-4">You&apos;re in the car. The phone rings. You can&apos;t answer.</h2>
              <p className="text-foreground/60 leading-relaxed mb-4">Driving instructors miss calls constantly \u2014 because teaching requires full attention. A student who doesn&apos;t reach you on the first call rarely calls back. They move on to the next instructor in the search results.</p>
              <p className="text-foreground/60 leading-relaxed">The AI receptionist solves this completely. It picks up every call, handles the booking conversation, and confirms the lesson \u2014 without you doing anything.</p>
            </div>
            <div className="space-y-3">
              {['A student calls during your 10am lesson', 'AI answers immediately \u2014 no hold music', 'AI checks your calendar in real time', 'Offers 3 available slots this week', 'Student confirms a time', 'SMS confirmation sent to student', 'Booking appears in your dashboard'].map((step, i) => (
                <div key={step} className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.04] border border-border">
                  <div className="w-6 h-6 rounded-full bg-gradient-to-br from-pink-600 to-violet-600 flex items-center justify-center text-xs font-bold text-white shrink-0">{i + 1}</div>
                  <span className="text-foreground/80 text-sm">{step}</span>
                  {i === 6 && <CheckCircle className="h-4 w-4 text-emerald-400 ml-auto shrink-0" />}
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-16 px-4">
          <div className="max-w-5xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground text-center mb-12">What the AI Receptionist Does</h2>
            <div className="grid md:grid-cols-3 gap-6">
              {[{ icon: Clock, colour: 'from-pink-600 to-rose-600', title: '24/7 \u2014 Including Weekends', desc: 'Answers calls any time of day or night. Students who search on Sunday evenings can book immediately rather than waiting until Monday morning.' }, { icon: Calendar, colour: 'from-violet-600 to-purple-600', title: 'Real-Time Calendar Access', desc: 'Only offers slots that are genuinely available. It cannot double-book or offer times outside your working hours. Your availability is always live.' }, { icon: MessageSquare, colour: 'from-cyan-600 to-blue-600', title: 'Instant SMS Confirmation', desc: 'The moment a booking is confirmed, the student receives an SMS with date, time, instructor name, and pickup address. Professional and immediate.' }, { icon: Phone, colour: 'from-emerald-600 to-teal-600', title: 'Multi-Language Support', desc: 'The AI detects the caller\u2019s language and responds accordingly. Removes barriers for students who prefer Arabic, Mandarin, or other languages.' }, { icon: Zap, colour: 'from-amber-500 to-orange-500', title: 'Zero Setup Per Call', desc: 'No scripting, no training, no maintenance. The AI reads your calendar and acts on it. You change your availability \u2014 the AI adapts immediately.' }, { icon: CheckCircle, colour: 'from-indigo-600 to-violet-600', title: 'Bookings in Your Dashboard', desc: 'Every AI-created booking appears in your DriveBook dashboard exactly like a manually created one. Full lesson details, student record, payment status.' }].map(({ icon: Icon, colour, title, desc }) => (
                <div key={title} className="bg-white/[0.04] border border-border rounded-2xl p-6 hover:border-white/20 transition-all">
                  <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${colour} flex items-center justify-center mb-4 shadow-lg`}><Icon className="h-5 w-5 text-foreground" /></div>
                  <h3 className="font-bold text-foreground mb-2">{title}</h3>
                  <p className="text-foreground/60 text-sm leading-relaxed">{desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <h2 className="text-3xl font-bold text-foreground mb-3 text-center">AI Receptionist vs Human Receptionist</h2>
          <p className="text-foreground/50 text-center mb-10 text-sm">For most driving providers, a human receptionist is cost-prohibitive. AI fills the gap.</p>
          <div className="overflow-x-auto rounded-2xl border border-border">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border bg-white/[0.04]"><th className="text-left p-4 text-foreground/60 font-semibold">Feature</th><th className="text-center p-4 text-pink-400 font-bold">AI Receptionist</th><th className="text-center p-4 text-foreground/50 font-semibold">Human Receptionist</th></tr></thead>
              <tbody>{comparisonRows.map(({ feature, ai, human, note }) => (<tr key={feature} className="border-b border-border/60 hover:bg-white/[0.02] transition-colors"><td className="p-4"><span className="text-foreground font-medium">{feature}</span>{note && <span className="block text-foreground/40 text-xs mt-0.5">{note}</span>}</td><td className="p-4 text-center">{ai === true ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : ai === false ? <XCircle className="h-5 w-5 text-destructive/60 mx-auto" /> : <span className="text-pink-300 font-semibold text-xs">{ai}</span>}</td><td className="p-4 text-center">{human === true ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : human === false ? <XCircle className="h-5 w-5 text-destructive/60 mx-auto" /> : human === 'partial' ? <span className="text-yellow-400 text-xs font-semibold">Partial</span> : <span className="text-foreground/50 text-xs">{human}</span>}</td></tr>))}</tbody>
            </table>
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqJsonLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: '/blog/drivebook-ai-phone-receptionist-driving-instructors', label: "How DriveBook's AI receptionist books lessons while you teach" }, { href: '/blog/ai-voice-receptionist-vs-human-receptionist-driving-school', label: 'AI receptionist vs human receptionist for driving schools' }, { href: '/blog/how-ai-reduces-missed-calls-lost-bookings-driving-instructors', label: 'How AI reduces missed calls and lost bookings' }, { href: '/blog/can-ai-really-book-driving-lessons', label: 'Can AI really book driving lessons? How it actually works' }].map(({ href, label }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-pink-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-pink-900/60 to-violet-900/60 border border-pink-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Stop Missing Calls. Start Growing.</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">The AI receptionist is included in every DriveBook PRO plan. Start your free trial today.</p>
            <Link href="/teach-with-drivebook" className="inline-block bg-gradient-to-r from-pink-600 to-violet-600 hover:from-pink-500 hover:to-violet-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-pink-500/20">Start Free Trial &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required &middot; Full PRO features during trial</p>
          </div>
        </section>
      </main>
      <SiteFooter base={MARKETPLACE_BASE_URL} />
    </div>
  )
}

// ── Root export ───────────────────────────────────────────────────────────────
export default async function AIReceptionistPage() {
  const ctx = currentMarketingContext()
  if (ctx.audience === 'tradies') {
    return <TradieAIReceptionistPage registerUrl={ctx.registerUrl} base={ctx.canonicalOrigin} />
  }
  return <MarketplaceAIReceptionistPage />
}
