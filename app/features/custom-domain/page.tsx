import type { Metadata } from 'next'
import Link from 'next/link'
import { Globe, CheckCircle, XCircle, ChevronRight, Zap, Star, Shield } from 'lucide-react'
import Logo from '@/components/Logo'
import { FeatureHero, heroPresets } from '@/components/features'
import { currentMarketingContext } from '@/lib/marketing/domain-config'
import { FEATURE_PAGE_META } from '@/lib/marketing/domain-config'
import { buildFeatureMetadata } from '@/lib/marketing/feature-metadata'

const MARKETPLACE_BASE_URL = process.env.NEXTAUTH_URL || 'https://drivebook.com.au'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeatureMetadata(ctx, '/features/custom-domain', FEATURE_PAGE_META['custom-domain'])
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

function TradieCustomDomainPage({ registerUrl, base }: { registerUrl: string; base: string }) {
  const breadcrumbLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${base}/features` }, { '@type': 'ListItem', position: 3, name: 'Custom Domain', item: `${base}/features/custom-domain` }] }
  const faqLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Do I need to buy a domain first?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Purchase your domain from any registrar (GoDaddy, Namecheap, Google Domains), then configure it in DriveBook using a CNAME record. DriveBook provides step-by-step instructions.' } }, { '@type': 'Question', name: 'Can I use a .com.au domain for my trade business?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Any domain works \u2014 .com.au, .com, .net, .au. A .com.au domain provides the strongest Australian trust signal for local service businesses.' } }, { '@type': 'Question', name: 'Is SSL included?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. HTTPS is automatically provisioned for your custom domain at no extra cost. Customers always see a secure padlock in their browser.' } }, { '@type': 'Question', name: 'How long does setup take?', acceptedAnswer: { '@type': 'Answer', text: 'DNS configuration takes under 10 minutes. DNS propagation typically completes within 1\u201324 hours depending on your registrar. Most trade businesses are live the same day.' } }] }
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqLd) }} />
      <SiteHeader ctaHref={registerUrl} ctaLabel="Register your trade business" ctaGrad="from-violet-600 to-purple-600" />
      <main>
        <FeatureHero gradientClasses={heroPresets.blue.gradient} badgeIcon={Zap} badgeText="Available on PRO and above" badgeColors={heroPresets.blue.badgeColors} title={<>Your Trade Business Website<br /><span className="bg-gradient-to-r from-indigo-300 to-cyan-300 bg-clip-text text-transparent">Without Building One</span></>} description="Connect your own domain to DriveBook and give your trade business a professional booking website at your own address. No website builder, no developer, no maintenance." ctaHref={registerUrl} ctaText="Register your trade business \u2192" ctaGradient={heroPresets.blue.ctaGradient} ctaShadow={heroPresets.blue.ctaShadow} breadcrumb={{ parent: 'Features', parentHref: `${base}/features`, current: 'Custom Domain' }} blobColor={heroPresets.blue.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <div className="grid md:grid-cols-2 gap-10 items-center">
            <div>
              <h2 className="text-3xl font-bold text-foreground mb-4">Your brand. Your domain. DriveBook&apos;s engine.</h2>
              <p className="text-foreground/60 leading-relaxed mb-4">Every DriveBook trade business already has a booking page. With a custom domain, the same professional page \u2014 your services, your availability, your brand colours \u2014 lives at <span className="text-foreground">yourbusiness.com.au</span>.</p>
              <p className="text-foreground/60 leading-relaxed">Customers who find your van, see your business card, or click your Google ad land on a website that looks like yours \u2014 not a third-party platform. That trust wins more jobs.</p>
            </div>
            <div className="space-y-3">
              {[{ before: 'yourname.drivebook.au', after: 'perthplumbing.com.au', label: 'Plumbing business' }, { before: 'sarah-electrical.drivebook.au', after: 'sarahelectrical.com.au', label: 'Electrician' }, { before: 'cityclean.drivebook.au', after: 'citycleaningperth.com.au', label: 'Service business' }].map(({ before, after, label }) => (
                <div key={before} className="bg-white/[0.04] border border-border rounded-2xl p-5">
                  <p className="text-foreground/40 text-xs mb-2">{label}</p>
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-0"><p className="text-foreground/40 text-xs line-through truncate">{before}</p><p className="text-emerald-400 font-semibold text-sm truncate">{after}</p></div>
                    <ChevronRight className="h-4 w-4 text-foreground/20 shrink-0" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-16 px-4">
          <div className="max-w-4xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground text-center mb-3">Setup in 3 Steps</h2>
            <p className="text-foreground/50 text-center mb-10 text-sm">Takes under 30 minutes. No technical knowledge required.</p>
            <div className="grid md:grid-cols-3 gap-6">
              {[{ n: '1', title: 'Buy a domain', desc: 'Purchase from any registrar \u2014 GoDaddy, Namecheap, Google Domains or any Australian provider. A .com.au domain costs around $20 per year.', icon: Globe, colour: 'from-indigo-600 to-blue-600' }, { n: '2', title: 'Add a CNAME record', desc: 'In your domain registrar\u2019s DNS settings, add a CNAME record pointing to DriveBook. The dashboard provides the exact record to copy \u2014 no guesswork.', icon: Zap, colour: 'from-violet-600 to-indigo-600' }, { n: '3', title: 'Enter your domain in DriveBook', desc: 'Go to Dashboard \u2192 Branding \u2192 Custom Domain. Enter your domain. DriveBook verifies it automatically. DNS propagates within 1\u201324 hours. Done.', icon: CheckCircle, colour: 'from-emerald-600 to-teal-600' }].map(({ n, title, desc, icon: Icon, colour }) => (
                <div key={n} className="relative bg-white/[0.04] border border-border rounded-2xl p-6 hover:border-white/20 transition-all">
                  <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${colour} flex items-center justify-center mb-4 shadow-lg`}><Icon className="h-5 w-5 text-foreground" /></div>
                  <div className="absolute top-4 right-4 text-4xl font-black text-foreground/[0.06]">{n}</div>
                  <h3 className="font-bold text-foreground mb-2">{title}</h3>
                  <p className="text-foreground/60 text-sm leading-relaxed">{desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <h2 className="text-3xl font-bold text-foreground text-center mb-12">Why It Matters for Trade Businesses</h2>
          <div className="grid md:grid-cols-2 gap-5">
            {[{ icon: Star, title: 'Trust and credibility', desc: 'Customers searching Google and seeing \u201cperthplumbing.com.au\u201d trust that result more than a generic platform subdomain. Your own domain signals an established local business.' }, { icon: Shield, title: 'Google indexes your brand', desc: 'When DriveBook\u2019s content sits at your own domain, the SEO value accumulates to your business brand \u2014 not to a third-party platform.' }, { icon: Globe, title: 'Works on your van and business cards', desc: 'Your domain on a van sticker, a flyer, or a quote sheet looks professional. A subdomain does not.' }, { icon: Zap, title: 'SSL included automatically', desc: 'HTTPS is provisioned automatically. Customers always see a secure padlock. No SSL purchase needed.' }].map(({ icon: Icon, title, desc }) => (
              <div key={title} className="flex gap-4 p-5 rounded-xl bg-white/[0.04] border border-border hover:border-white/20 transition-all">
                <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-indigo-600 to-blue-600 flex items-center justify-center shrink-0"><Icon className="h-4 w-4 text-foreground" /></div>
                <div><p className="font-semibold text-foreground text-sm mb-1">{title}</p><p className="text-foreground/55 text-xs leading-relaxed">{desc}</p></div>
              </div>
            ))}
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: `${base}/features/online-booking`, label: 'Online job booking for trade businesses' }, { href: `${base}/features/ai-receptionist`, label: 'AI phone receptionist for tradies' }, { href: `${base}/industries/plumber`, label: 'Custom domain for plumbing businesses' }].map(({ href, label }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-indigo-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-indigo-900/60 to-blue-900/60 border border-indigo-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Own Your Online Presence</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">Custom domain is included in DriveBook PRO. Register your trade business and connect your domain in under 30 minutes.</p>
            <Link href={registerUrl} className="inline-block bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-indigo-500/20">Register your trade business &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required &middot; Full PRO features during trial</p>
          </div>
        </section>
      </main>
      <SiteFooter base={base} />
    </div>
  )
}

function MarketplaceCustomDomainPage() {
  const BASE_URL = MARKETPLACE_BASE_URL
  const breadcrumbJsonLd = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL }, { '@type': 'ListItem', position: 2, name: 'Features', item: `${BASE_URL}/features` }, { '@type': 'ListItem', position: 3, name: 'Custom Domain', item: `${BASE_URL}/features/custom-domain` }] }
  const faqJsonLd = { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Do I need to buy a domain first?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. You purchase the domain from any registrar (GoDaddy, Namecheap, Google Domains, etc.), then configure it to point to DriveBook using a CNAME record. DriveBook provides step-by-step instructions.' } }, { '@type': 'Question', name: 'How long does setup take?', acceptedAnswer: { '@type': 'Answer', text: 'DNS configuration takes under 10 minutes. DNS propagation typically completes within 1\u201324 hours depending on your registrar. Most users are live within a few hours.' } }, { '@type': 'Question', name: 'Can I use a .com.au domain?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. Any domain works \u2014 .com.au, .com, .net, .au, or any other TLD. A .com.au domain provides the strongest local trust signal for Australian students.' } }, { '@type': 'Question', name: 'Is SSL included?', acceptedAnswer: { '@type': 'Answer', text: 'Yes. HTTPS is automatically provisioned for your custom domain. Students see a secure padlock in their browser at no extra cost to you.' } }, { '@type': 'Question', name: 'What happens to my DriveBook subdomain when I add a custom domain?', acceptedAnswer: { '@type': 'Answer', text: 'Both work simultaneously. Your DriveBook subdomain (yourname.drivebook.com.au) continues to function. The custom domain is an additional access point to your booking page.' } }] }
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <SiteHeader ctaHref="/teach-with-drivebook" ctaLabel="Start Free Trial" ctaGrad="from-indigo-600 to-blue-600" />
      <main>
        <FeatureHero gradientClasses={heroPresets.blue.gradient} badgeIcon={Zap} badgeText="Available on PRO and above" badgeColors={heroPresets.blue.badgeColors} title={<>Your Own Driving School<br /><span className="bg-gradient-to-r from-indigo-300 to-cyan-300 bg-clip-text text-transparent">Website \u2014 Without Building One</span></>} description="Connect your own domain to DriveBook and give your driving school a professional web presence at your own address \u2014 like perthdriving.com.au. No website builder. No developer. No maintenance." ctaHref="/teach-with-drivebook" ctaText="Start Free Trial \u2192" ctaGradient={heroPresets.blue.ctaGradient} ctaShadow={heroPresets.blue.ctaShadow} secondaryLink={{ href: '/blog/connecting-your-custom-domain-drivebook', text: 'Setup Guide' }} breadcrumb={{ parent: 'For Instructors', parentHref: '/for-instructors', current: 'Custom Domain' }} blobColor={heroPresets.blue.blobColor} />
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <div className="grid md:grid-cols-2 gap-10 items-center">
            <div>
              <h2 className="text-3xl font-bold text-foreground mb-4">Your brand. Your domain. DriveBook&apos;s engine.</h2>
              <p className="text-foreground/60 leading-relaxed mb-4">Every DriveBook instructor already has a booking page at <span className="text-foreground">yourname.drivebook.com.au</span>. That&apos;s a good start.</p>
              <p className="text-foreground/60 leading-relaxed mb-4">With a custom domain, the same professional booking page \u2014 with your logo, brand colours, real-time availability, and online booking \u2014 lives at <span className="text-foreground">yourownname.com.au</span>.</p>
              <p className="text-foreground/60 leading-relaxed">Students who see your card, your car, or your Google ad land on a website that looks like yours \u2014 not a third-party platform. That trust matters.</p>
            </div>
            <div className="space-y-3">
              {[{ before: 'yourname.drivebook.com.au', after: 'perthdriving.com.au', label: 'Driving school' }, { before: 'sarah-jones.drivebook.com.au', after: 'sarahjonesdriving.com.au', label: 'Solo instructor' }, { before: 'northsidedriving.drivebook.com.au', after: 'northsidedriving.com.au', label: 'Named school' }].map(({ before, after, label }) => (
                <div key={before} className="bg-white/[0.04] border border-border rounded-2xl p-5">
                  <p className="text-foreground/40 text-xs mb-2">{label}</p>
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-0"><p className="text-foreground/40 text-xs line-through truncate">{before}</p><p className="text-emerald-400 font-semibold text-sm truncate">{after}</p></div>
                    <ChevronRight className="h-4 w-4 text-foreground/20 shrink-0" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="bg-white/[0.02] border-y border-border py-16 px-4">
          <div className="max-w-4xl mx-auto">
            <h2 className="text-3xl font-bold text-foreground text-center mb-3">Setup in 3 Steps</h2>
            <p className="text-foreground/50 text-center mb-10 text-sm">Takes under 30 minutes. No technical knowledge required.</p>
            <div className="grid md:grid-cols-3 gap-6">
              {[{ n: '1', title: 'Buy a domain', desc: 'Purchase your domain from any registrar \u2014 GoDaddy, Namecheap, Google Domains, or any Australian domain provider. A .com.au domain costs around $20/year.', icon: Globe, colour: 'from-indigo-600 to-blue-600' }, { n: '2', title: 'Add a CNAME record', desc: "In your domain registrar's DNS settings, add a CNAME record pointing to DriveBook. DriveBook's dashboard provides the exact record to copy \u2014 no guesswork.", icon: Zap, colour: 'from-violet-600 to-indigo-600' }, { n: '3', title: 'Enter your domain in DriveBook', desc: 'Go to Dashboard \u2192 Branding \u2192 Custom Domain. Enter your domain. DriveBook verifies it automatically. DNS propagates within 1\u201324 hours. Done.', icon: CheckCircle, colour: 'from-emerald-600 to-teal-600' }].map(({ n, title, desc, icon: Icon, colour }) => (
                <div key={n} className="relative bg-white/[0.04] border border-border rounded-2xl p-6 hover:border-white/20 transition-all">
                  <div className={`w-10 h-10 rounded-xl bg-gradient-to-br ${colour} flex items-center justify-center mb-4 shadow-lg`}><Icon className="h-5 w-5 text-foreground" /></div>
                  <div className="absolute top-4 right-4 text-4xl font-black text-foreground/[0.06]">{n}</div>
                  <h3 className="font-bold text-foreground mb-2">{title}</h3>
                  <p className="text-foreground/60 text-sm leading-relaxed">{desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="max-w-4xl mx-auto px-4 py-16 md:py-20">
          <h2 className="text-3xl font-bold text-foreground text-center mb-12">Why It Matters</h2>
          <div className="grid md:grid-cols-2 gap-5">
            {[{ icon: Star, title: 'Trust and credibility', desc: 'Students searching Google and seeing \u201cperthdriving.com.au\u201d trust that result more than a generic subdomain. Your own domain signals an established, professional business.' }, { icon: Shield, title: 'Google indexes your domain', desc: "When DriveBook's structured data and content sit at your own domain, the SEO value accumulates to your brand \u2014 not to drivebook.com.au." }, { icon: Globe, title: 'Works on your business cards', desc: "Your domain on a car magnet, a flyer, or a business card looks professional. A subdomain doesn't." }, { icon: Zap, title: 'SSL included automatically', desc: 'HTTPS is provisioned automatically. Students always see a secure padlock. No SSL certificate purchase needed.' }].map(({ icon: Icon, title, desc }) => (
              <div key={title} className="flex gap-4 p-5 rounded-xl bg-white/[0.04] border border-border hover:border-white/20 transition-all">
                <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-indigo-600 to-blue-600 flex items-center justify-center shrink-0"><Icon className="h-4 w-4 text-foreground" /></div>
                <div><p className="font-semibold text-foreground text-sm mb-1">{title}</p><p className="text-foreground/55 text-xs leading-relaxed">{desc}</p></div>
              </div>
            ))}
          </div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-2xl font-bold text-foreground mb-8 text-center">Common Questions</h2>
          <div className="space-y-3">{faqJsonLd.mainEntity.map(({ name: q, acceptedAnswer: { text: a } }) => (<div key={q} className="bg-white/[0.04] border border-border rounded-xl p-5"><p className="font-semibold text-foreground mb-2 text-sm">{q}</p><p className="text-foreground/60 text-sm leading-relaxed">{a}</p></div>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-12">
          <h2 className="text-lg font-bold text-foreground mb-4">Related Reading</h2>
          <div className="space-y-2">{[{ href: '/blog/connecting-your-custom-domain-drivebook', label: 'How to connect your custom domain to DriveBook' }, { href: '/blog/custom-domain-vs-social-media-which-builds-more-trust', label: 'Custom domain vs social media \u2014 which builds more trust?' }, { href: '/blog/drivebook-custom-domain-branding-driving-instructors', label: 'Your own driving school website \u2014 without building one' }, { href: '/blog/why-every-driving-instructor-needs-their-own-booking-website', label: 'Why every driving instructor needs their own booking website' }].map(({ href, label }) => (<Link key={href} href={href} className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-card/40 hover:bg-white/[0.07] hover:border-white/20 transition-all no-underline group"><span className="text-sm text-foreground/70 group-hover:text-foreground transition-colors">{label}</span><ChevronRight className="h-4 w-4 text-foreground/30 group-hover:text-indigo-400 shrink-0 ml-3" /></Link>))}</div>
        </section>
        <section className="max-w-3xl mx-auto px-4 pb-16">
          <div className="rounded-2xl bg-gradient-to-br from-indigo-900/60 to-blue-900/60 border border-indigo-500/30 p-10 text-center">
            <h2 className="text-2xl font-bold text-foreground mb-3">Own Your Online Presence</h2>
            <p className="text-foreground/60 mb-6 text-sm max-w-md mx-auto">Custom domain is included in DriveBook PRO. Start your free trial, then connect your domain in under 30 minutes.</p>
            <Link href="/teach-with-drivebook" className="inline-block bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white px-10 py-3.5 rounded-xl font-bold no-underline transition-all hover:scale-105 shadow-lg shadow-indigo-500/20">Start Free Trial &rarr;</Link>
            <p className="text-foreground/30 text-xs mt-4">No credit card required &middot; Full PRO features during trial</p>
          </div>
        </section>
      </main>
      <SiteFooter base={MARKETPLACE_BASE_URL} />
    </div>
  )
}

export default async function CustomDomainPage() {
  const ctx = currentMarketingContext()
  if (ctx.audience === 'tradies') return <TradieCustomDomainPage registerUrl={ctx.registerUrl} base={ctx.canonicalOrigin} />
  return <MarketplaceCustomDomainPage />
}
