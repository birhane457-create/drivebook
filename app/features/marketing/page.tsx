import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import FeatureNav, { FeatureFooter } from '@/components/marketing/FeatureNav'
import { Megaphone, CreditCard, Image, Share2 } from 'lucide-react'
import { currentMarketingContext } from '@/lib/marketing/domain-config'
import { FEATURE_PAGE_META } from '@/lib/marketing/domain-config'
import { buildFeatureMetadata } from '@/lib/marketing/feature-metadata'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeatureMetadata(ctx, '/features/marketing', FEATURE_PAGE_META['marketing'])
}

export default async function MarketingFeaturePage() {
  const ctx = currentMarketingContext()
  const isTradie = ctx.audience === 'tradies'
  const registerUrl = isTradie ? ctx.registerUrl : '/register/business-type'
  const title = isTradie ? 'Marketing Tools for Trade Businesses' : 'Marketing Tools'
  const subtitle = isTradie
    ? 'Generate branded flyers and business cards from your DriveBook profile and booking link. Print them, share them, and get more jobs.'
    : 'Generate branded flyers and business cards from your DriveBook profile and booking link. Print them, share them, and get more students.'
  const cards = isTradie ? [
    { icon: Megaphone, h: 'Job Flyers', p: 'Generate professional flyers with your business name, services, phone number and booking link. Ready to print or share digitally.' },
    { icon: CreditCard, h: 'Business Cards', p: 'Create business cards with your brand, contact details and QR code linking to your booking page. Order prints directly from DriveBook.' },
    { icon: Image, h: 'Your Booking Link', p: 'Every DriveBook business has a shareable booking page link. Add it to your flyers, business cards, social media bio and email signature.' },
    { icon: Share2, h: 'Share Everywhere', p: 'Share your booking link on Facebook, Instagram, Nextdoor or any platform. Customers click directly to book without calling.' },
  ] : [
    { icon: Megaphone, h: 'Instructor Flyers', p: 'Generate professional flyers with your name, vehicle type, areas covered, and booking link. Ready to print or share digitally.' },
    { icon: CreditCard, h: 'Business Cards', p: 'Create business cards with your instructor details and QR code linking to your booking page. Order prints directly from DriveBook.' },
    { icon: Image, h: 'Your Booking Link', p: 'Every DriveBook instructor has a shareable booking page. Add it to your flyers, cards, social media, and email signature.' },
    { icon: Share2, h: 'Share Everywhere', p: 'Share your booking link on Facebook, Instagram, or any platform. Students click directly to book without calling you first.' },
  ]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <FeatureNav />
      <div className="max-w-6xl mx-auto px-4 py-16">
        <div className="text-center mb-16">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-pink-100 dark:bg-pink-900/30 rounded-xl mb-6">
            <Megaphone className="h-8 w-8 text-pink-600" />
          </div>
          <h1 className="text-4xl md:text-5xl font-bold mb-4">{title}</h1>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">{subtitle}</p>
        </div>
        <div className="grid md:grid-cols-2 gap-8 mb-16">
          {cards.map(({ icon: Icon, h, p }) => (
            <div key={h} className="border border-border rounded-xl p-6 bg-card">
              <Icon className="h-10 w-10 text-pink-600 mb-4" />
              <h3 className="text-xl font-bold mb-2">{h}</h3>
              <p className="text-muted-foreground">{p}</p>
            </div>
          ))}
        </div>
        <div className="bg-gradient-to-r from-pink-600 to-rose-600 text-white rounded-xl p-8 text-center">
          <h2 className="text-3xl font-bold mb-4">{isTradie ? 'Get Your Name Out There' : 'Get More Students'}</h2>
          <p className="text-lg mb-6 opacity-90">{isTradie ? 'Professional marketing materials ready in minutes, backed by an AI receptionist to capture every enquiry.' : 'Professional marketing materials backed by an online booking system that converts interest into booked lessons.'}</p>
          <div className="flex gap-4 justify-center flex-wrap">
            <Button asChild size="lg" variant="secondary">
              <Link href={registerUrl}>{isTradie ? 'Register your trade business' : 'Get Started Free'}</Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="bg-white/10 hover:bg-white/20 border-white/20">
              <Link href={isTradie ? `${ctx.canonicalOrigin}/features` : '/platform'}>See All Features</Link>
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
