import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Users, BarChart3, CheckCircle, XCircle, ChevronRight, Zap, Calendar, CreditCard, Building } from 'lucide-react'
import Logo from '@/components/Logo'
import { FeatureHero, heroPresets } from '@/components/features'
import { currentMarketingContext } from '@/lib/marketing/domain-config'

/**
 * Multi-Instructor feature page.
 *
 * EXCLUSIVE to drivebook.com.au driving-school audience.
 * The middleware 308-redirects this path on the tradie host.
 * This notFound() guard is defence-in-depth.
 */

const BASE_URL = process.env.NEXTAUTH_URL || 'https://drivebook.com.au'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  if (ctx.audience === 'tradies') return { robots: { index: false } }
  return {
    title: 'Driving School Management Software \u2014 Multi-Instructor Dashboard | DriveBook',
    description: 'Manage multiple driving instructors from one dashboard. Individual calendars, per-instructor reporting, centralised payouts, and school-level branding. DriveBook STUDIO and BUSINESS plans.',
    openGraph: {
      title: 'Multi-Instructor Driving School Management | DriveBook',
      description: 'One dashboard for your whole driving school. Individual instructor calendars, performance reports, centralised payouts.',
      url: `${BASE_URL}/features/multi-instructor`,
    },
    alternates: { canonical: `${BASE_URL}/features/multi-instructor` },
  }
}

function SiteHeader() {
  return (
    <header className="border-b border-border bg-background/80 backdrop-blur-xl sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
        <Link href="/" className="no-underline"><Logo size={34} dark /></Link>
        <nav className="hidden md:flex items-center gap-1 text-sm">
          <Link href="/for-instructors" className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline">For Instructors</Link>
          <Link href="/platform" className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline">Platform</Link>
          <Link href="/blog" className="text-foreground/70 hover:text-foreground px-3 py-2 rounded-lg hover:bg-secondary transition-colors no-underline">Blog</Link>
          <Link href="/teach-with-drivebook" className="ml-2 bg-gradient-to-r from-violet-600 to-indigo-600 text-white px-5 py-2 rounded-xl font-bold text-sm no-underline hover:from-violet-500 hover:to-indigo-500 transition-all">Start Free Trial</Link>
        </nav>
      </div>
    </header>
  )
}
function SiteFooter() {
  return (
    <footer className="border-t border-border py-10 mt-16 text-center text-foreground/40 text-sm">
      <p>&copy; {new Date().getFullYear()} DriveBook &middot; <Link href="/privacy" className="hover:text-foreground/60 no-underline">Privacy</Link> &middot; <Link href="/terms" className="hover:text-foreground/60 no-underline">Terms</Link></p>
    </footer>
  )
}

export default async function MultiInstructorPage() {
  const ctx = currentMarketingContext()
  if (ctx.audience === 'tradies') notFound()

  const breadcrumbJsonLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${BASE_URL}/features` }, { '@type': 'ListItem', position: 3, name: 'Multi-Instructor', item: `${BASE_URL}/features/multi-instructor` }] }
  const faqJsonLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'How many instructors can I add to my school?', acceptedAnswer: { '@type': 'Answer', text: 'DriveBook STUDIO supports up to 5 instructors. DriveBook BUSINESS supports unlimited instructors. Each instructor has their own calendar, booking page, and revenue tracking.' } }, { '@type': 'Question', name: 'Can each instructor have their own booking page?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Each instructor on a school plan has their own DriveBook profile and booking page. The school also has a central landing page that shows all instructors.' } }, { '@type': 'Question', name: 'How does payout work for multi-instructor schools?', acceptedAnswer: { '@type': 'Answer', text: 'Payouts can be configured per instructor. The school administrator sees a consolidated revenue view across all instructors. Each instructor\u2019s earnings are tracked separately.' } }, { '@type': 'Question', name: 'Can I add school-level branding?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. STUDIO and BUSINESS plans include custom domain and branding options. All instructor booking pages can carry your school\u2019s brand.' } }] }
  const comparisonRows = [{ feature: 'Individual instructor calendars', solo: false, multi: true }, { feature: 'Per-instructor revenue reporting', solo: false, multi: true }, { feature: 'School-level booking page', solo: false, multi: true }, { feature: 'Centralised payout management', solo: false, multi: true }, { feature: 'School branding across all instructors', solo: false, multi: true }, { feature: 'Admin dashboard access', solo: false, multi: true }, { feature: 'Individual instructor booking pages', solo: true, multi: true }]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <SiteHeader />
      <main>
        <FeatureHero gradientClasses={heroPresets.violet.gradient} badgeIcon={Zap} badgeText="Available on STUDIO and above" badgeColors={heroPresets.violet.badgeColors} title={<>Run Your Driving School<br /><span className="bg-gradient-to-r from-violet-300 to-cyan-300 bg-clip-text text-transparent">From One Dashboard</span></>} description="Manage every instructor, every calendar, and every payout from one admin view. Each instructor keeps their own booking page and profile \u2014 you keep visibility of everything." ctaHref="/teach-with-drivebook" ctaText="Start Free Trial \u2192" ctaGradient={heroPresets.violet.ctaGradient} ctaShadow={heroPresets.violet.ctaShadow} breadcrumb={{ parent: 'For Instructors', parentHref: '/for-instructors', current: 'Multi-Instructor' }} blobColor={heroPresets.violet.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <div className="grid md:grid-cols-2 gap-8 items-center">
            <div>
              <h2 className="text-3xl font-bold text-foreground mb-4">The jump from one instructor to a school.</h2>
              <p className="text-foreground/60 leading-relaxed mb-4">Running a multi-instructor driving school on spreadsheets and separate phone numbers is unsustainable. Bookings get missed. Revenue is hard to track. Payouts require manual calculation.</p>
              <p className="text-foreground/60 leading-relaxed">DriveBook consolidates all of it. Each instructor has their own calendar and profile. You have a school-level admin view over every booking, every payment, and every payout.</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {[{ icon: Users, colour: 'from-violet-600 to-indigo-600', title: 'Per-instructor profiles', desc: 'Each instructor has their own public booking page, availability settings and vehicle details.' }, { icon: Calendar, colour: 'from-cyan-600 to-blue-600', title: 'Individual calendars', desc: 'Every instructor manages their own availability. Bookings go to the right person automatically.' }, { icon: BarChart3, colour: 'from-emerald-600 to-teal-600', title: 'School-level reporting', desc: 'Revenue, lessons, and performance across all instructors in one consolidated view.' }, { icon: CreditCard, colour: 'from-pink-600 to-rose-600', title: 'Centralised payouts', desc: 'Configure payout splits or fixed rates per instructor. Automatic weekly payouts to each.' }].map(({ icon: Icon, colour, title, desc }) => (
                <div key={title} className="bg-white/[0.04] border border-border rounded-2xl p-4">
                  <div className={`w-8 h-8 rounded-lg bg-gradient-to-br ${colour} flex items-center justify-center mb-3`}><Icon className="h-4 w-4 text-foreground" /></div>
                  <p className="font-semibold text-foreground text-xs mb-1">{title}</p>
                  <p className="text-foreground/55 text-xs leading-relaxed">{desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-16 px-4">
          <div className="max-w-4xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground mb-3 text-center">Solo Instructor vs School Plan</h2>
            <div className="overflow-x-auto rounded-2xl border border-border mt-10">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-border bg-white/[0.04]"><th className="text-left p-4 text-foreground/60 font-semibold">Capability</th><th className="text-center p-4 text-foreground/50 font-semibold">Solo Plan</th><th className="text-center p-4 text-violet-400 font-bold">School Plan</th></tr></thead>
                <tbody>{comparisonRows.map(({ feature: f, solo, multi }) => (<tr key={f} className="border-b border-border/60"><td className="p-4 text-foreground/80">{f}</td><td className="p-4 text-center">{solo ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : <XCircle className="h-5 w-5 text-destructive/60 mx-auto" />}</td><td className="p-4 text-center"><CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /></td></tr>))}</tbody>
              </table>
            </div>
          </div>
        </section>
        <section className="max-w-4xl mx-auto px-4 py-16">
          <div className="grid md:grid-cols-2 gap-8 items-center">
            <div>
              <h2 className="text-3xl font-bold text-foreground mb-4">School branding across every instructor.</h2>
              <p className="text-foreground/60 leading-relaxed mb-4">With a custom domain on STUDIO or BUSINESS, every instructor on your school has a booking page that carries your school&apos;s identity \u2014 not a generic DriveBook subdomain.</p>
              <div className="mt-6 space-y-2">
                {[{ before: 'john.drivebook.com.au', after: 'john.northsidedriving.com.au' }, { before: 'sarah.drivebook.com.au', after: 'sarah.northsidedriving.com.au' }].map(({ before, after }) => (
                  <div key={before} className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.04] border border-border">
                    <Building className="h-4 w-4 text-violet-400 shrink-0" />
                    <div className="flex-1 min-w-0"><p className="text-foreground/40 text-xs line-through truncate">{before}</p><p className="text-emerald-400 text-sm font-mono truncate">{after}</p></div>
                  </div>
                ))}
              </div>
            </div>
            <div className="space-y-3">
              {faqJsonLd.mainEntity.slice(0, 2).map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-4"><p className="font-semibold text-foreground mb-1 text-sm">{q}</p><p className="text-foreground/55 text-xs leading-relaxed">{a}</p></div>))}
            </div>
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqJsonLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: '/features/student-progress', label: 'Student progress tracking' }, { href: '/features/payments', label: 'Payment and payout system for schools' }, { href: '/features/custom-domain', label: 'Custom domain for driving schools' }].map(({ href, label }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-violet-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-violet-900/60 to-indigo-900/60 border border-violet-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Scale Your Driving School</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">Multi-instructor is included in DriveBook STUDIO and above. Start with a free trial today.</p>
            <Link href="/teach-with-drivebook" className="inline-block bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-violet-500/20">Start Free Trial &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required</p>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
