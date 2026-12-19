import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { BarChart3, CheckCircle, ChevronRight, Zap, BookOpen, MessageSquare, TrendingUp } from 'lucide-react'
import Logo from '@/components/Logo'
import { FeatureHero, heroPresets } from '@/components/features'
import { currentMarketingContext } from '@/lib/marketing/domain-config'

/**
 * Student Progress feature page.
 *
 * This page is EXCLUSIVE to the driving marketplace audience (drivebook.com.au).
 * It represents a driving-school-specific feature (learner progress tracking toward
 * PDA readiness) with no equivalent in the tradie service-business context.
 *
 * On the tradie host the middleware already 308-redirects this path to the canonical
 * marketplace origin. This notFound() guard is a defence-in-depth layer: if the
 * middleware decision were ever bypassed, the page still never serves driving-school
 * content to a tradie-audience request.
 */

const BASE_URL = process.env.NEXTAUTH_URL || 'https://drivebook.com.au'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  if (ctx.audience === 'tradies') return { robots: { index: false } }
  return {
    title: 'Student Progress Tracking for Driving Instructors | DriveBook',
    description: 'Log lesson notes after every session. Track student skill development toward PDA readiness. Students see their own progress dashboard. All included in DriveBook.',
    openGraph: {
      title: 'Student Progress Tracking for Driving Instructors | DriveBook',
      description: 'Track student skill development, log lesson notes, and prepare students for their PDA \u2014 all from one dashboard.',
      url: `${BASE_URL}/features/student-progress`,
    },
    alternates: { canonical: `${BASE_URL}/features/student-progress` },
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

export default async function StudentProgressPage() {
  const ctx = currentMarketingContext()
  if (ctx.audience === 'tradies') notFound()

  const breadcrumbJsonLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${BASE_URL}/features` }, { '@type': 'ListItem', position: 3, name: 'Student Progress Tracking', item: `${BASE_URL}/features/student-progress` }] }
  const faqJsonLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Can students see their own progress?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Students have their own dashboard where they can view lesson notes and progress after each session. Instructors control what feedback is visible.' } }, { '@type': 'Question', name: 'Is progress tracking connected to the PDA test framework?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. The progress tracking system is mapped to the PDA competency framework. Instructors can mark skills as developing, competent, or mastered \u2014 helping students and instructors prepare for the final test.' } }, { '@type': 'Question', name: 'Can I add private notes that students cannot see?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Each lesson record has private instructor notes and shared feedback. You control what is visible to the student.' } }, { '@type': 'Question', name: 'Is progress tracking available on all plans?', acceptedAnswer: { '@type': 'Answer', text: 'Student progress tracking is included on DriveBook PRO and above.' } }] }
  const comparisonRows = [{ feature: 'Structured lesson notes', db: true, manual: false }, { feature: 'PDA competency mapping', db: true, manual: false }, { feature: 'Student-visible dashboard', db: true, manual: false }, { feature: 'Progress over time view', db: true, manual: false }, { feature: 'Private instructor notes', db: true, manual: 'partial' as const }, { feature: 'Shareable with students', db: true, manual: false }, { feature: 'Linked to bookings and payments', db: true, manual: false }]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <SiteHeader />
      <main>
        <FeatureHero gradientClasses={heroPresets.violet.gradient} badgeIcon={Zap} badgeText="Available on PRO and above" badgeColors={heroPresets.violet.badgeColors} title={<>Track Every Student&apos;s<br /><span className="bg-gradient-to-r from-violet-300 to-cyan-300 bg-clip-text text-transparent">Progress Toward Their Licence</span></>} description="Log lesson notes after every session. Map skill development to the PDA framework. Give students a dashboard to follow their own journey \u2014 all without leaving DriveBook." ctaHref="/teach-with-drivebook" ctaText="Start Free Trial \u2192" ctaGradient={heroPresets.violet.ctaGradient} ctaShadow={heroPresets.violet.ctaShadow} breadcrumb={{ parent: 'For Instructors', parentHref: '/for-instructors', current: 'Student Progress' }} blobColor={heroPresets.violet.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <div className="grid md:grid-cols-2 gap-8 items-center">
            <div>
              <h2 className="text-3xl font-bold text-foreground mb-4">Progress that means something.</h2>
              <p className="text-foreground/60 leading-relaxed mb-4">Most driving instructors track progress in their head or on a notepad. When a student asks &ldquo;how close am I to being ready?&rdquo; the answer is a guess.</p>
              <p className="text-foreground/60 leading-relaxed">DriveBook maps every lesson note to the PDA competency framework. You can see at a glance which skills are developing and which are ready for assessment \u2014 and so can the student.</p>
            </div>
            <div className="space-y-3">
              {[{ icon: BookOpen, colour: 'from-violet-600 to-indigo-600', title: 'PDA-mapped competencies', desc: 'Mark skills as developing, competent, or mastered \u2014 mapped directly to the PDA framework. No separate tracking sheets.' }, { icon: MessageSquare, colour: 'from-cyan-600 to-blue-600', title: 'Post-lesson notes', desc: 'Add a note after every lesson. Private notes for yourself, shared feedback for the student. All linked to that lesson record.' }, { icon: TrendingUp, colour: 'from-emerald-600 to-teal-600', title: 'Progress over time', desc: "See a student's development across multiple lessons. Spot patterns, adjust teaching, and prepare them for assessment with confidence." }, { icon: BarChart3, colour: 'from-pink-600 to-rose-600', title: 'Student dashboard', desc: "Students log in to see their own progress view. They see what's developing, what's ready, and your shared lesson notes." }].map(({ icon: Icon, colour, title, desc }) => (
                <div key={title} className="flex gap-3 p-4 rounded-xl bg-white/[0.04] border border-border">
                  <div className={`w-8 h-8 rounded-lg bg-gradient-to-br ${colour} flex items-center justify-center shrink-0 mt-0.5`}><Icon className="h-4 w-4 text-foreground" /></div>
                  <div><p className="font-semibold text-foreground text-sm mb-0.5">{title}</p><p className="text-foreground/55 text-xs leading-relaxed">{desc}</p></div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-16 px-4">
          <div className="max-w-4xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground mb-3 text-center">Progress Tracking vs No System</h2>
            <div className="overflow-x-auto rounded-2xl border border-border mt-10">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-border bg-white/[0.04]"><th className="text-left p-4 text-foreground/60 font-semibold">Capability</th><th className="text-center p-4 text-violet-400 font-bold">DriveBook</th><th className="text-center p-4 text-foreground/50 font-semibold">Manual / Notepad</th></tr></thead>
                <tbody>{comparisonRows.map(({ feature: f, db, manual }) => (<tr key={f} className="border-b border-border/60"><td className="p-4 text-foreground/80">{f}</td><td className="p-4 text-center">{db ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : <span className="text-foreground/40 text-xs">No</span>}</td><td className="p-4 text-center">{manual === true ? <CheckCircle className="h-5 w-5 text-emerald-400 mx-auto" /> : manual === false ? <span className="text-foreground/40 text-xs">No</span> : <span className="text-yellow-400 text-xs font-semibold">Partial</span>}</td></tr>))}</tbody>
              </table>
            </div>
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 py-12">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqJsonLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: '/features/multi-instructor', label: 'Multi-instructor school management' }, { href: '/features/online-booking', label: 'Online booking for driving instructors' }, { href: '/features/payments', label: 'Payment and payout system' }].map(({ href, label }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-violet-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-violet-900/60 to-indigo-900/60 border border-violet-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Give Students the Progress Visibility They Need</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">Progress tracking is included in DriveBook PRO. Start your free trial today.</p>
            <Link href="/teach-with-drivebook" className="inline-block bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-violet-500/20">Start Free Trial &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required</p>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
