import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import FeatureNav, { FeatureFooter } from '@/components/marketing/FeatureNav'
import { BarChart3, TrendingUp, PieChart, DollarSign } from 'lucide-react'
import { currentMarketingContext } from '@/lib/marketing/domain-config'
import { FEATURE_PAGE_META } from '@/lib/marketing/domain-config'
import { buildFeatureMetadata } from '@/lib/marketing/feature-metadata'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeatureMetadata(ctx, '/features/analytics', FEATURE_PAGE_META['analytics'])
}

export default async function AnalyticsFeaturePage() {
  const ctx = currentMarketingContext()
  const isTradie = ctx.audience === 'tradies'
  const registerUrl = isTradie ? ctx.registerUrl : '/register/business-type'
  const title = isTradie ? 'Business Analytics & Insights' : 'Analytics & Business Insights'
  const subtitle = isTradie
    ? 'Make data-driven decisions with real-time analytics and insights into your trade or service business.'
    : 'Make data-driven decisions with real-time analytics and insights into your service business.'
  const cards = isTradie ? [
    { icon: DollarSign, h: 'Revenue Tracking', p: 'Monitor job revenue, track completed work, and see revenue trends over time. Know exactly where your trade business stands financially.' },
    { icon: TrendingUp, h: 'Job Performance Metrics', p: 'Track booking rates, job completion, quote conversion and return customer rates. Improve what matters most to your trade business.' },
    { icon: PieChart, h: 'Customer Insights', p: 'Understand customer behaviour, booking patterns and satisfaction. Provide better service with data-backed decisions.' },
    { icon: BarChart3, h: 'Custom Reports', p: 'Generate detailed reports for your business, tax or accountant. Export data anytime you need it.' },
  ] : [
    { icon: DollarSign, h: 'Revenue Tracking', p: 'Monitor your income, track bookings, and see revenue trends over time. Know exactly where your business stands.' },
    { icon: TrendingUp, h: 'Performance Metrics', p: 'Track booking rates, client retention, service completion, and conversion rates. Improve what matters most.' },
    { icon: PieChart, h: 'Client Insights', p: 'Understand client behavior, booking patterns, and satisfaction. Provide better service with data-backed decisions.' },
    { icon: BarChart3, h: 'Custom Reports', p: 'Generate detailed reports for your business, taxes, or management. Export data anytime you need it.' },
  ]
  const ctaTitle = isTradie ? 'Turn Data Into Growth' : 'Turn Data Into Growth'
  const ctaBody = isTradie
    ? 'Get the insights you need to grow your trade business smarter, not harder.'
    : 'Get the insights you need to grow your business smarter, not harder.'
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <FeatureNav />
      <div className="max-w-6xl mx-auto px-4 py-16">
        <div className="text-center mb-16">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-violet-100 dark:bg-violet-900/30 rounded-xl mb-6">
            <BarChart3 className="h-8 w-8 text-violet-600" />
          </div>
          <h1 className="text-4xl md:text-5xl font-bold mb-4">{title}</h1>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">{subtitle}</p>
        </div>
        <div className="grid md:grid-cols-2 gap-8 mb-16">
          {cards.map(({ icon: Icon, h, p }) => (
            <div key={h} className="border border-border rounded-xl p-6 bg-card">
              <Icon className="h-10 w-10 text-violet-600 mb-4" />
              <h3 className="text-xl font-bold mb-2">{h}</h3>
              <p className="text-muted-foreground">{p}</p>
            </div>
          ))}
        </div>
        <div className="bg-gradient-to-r from-violet-600 to-purple-600 text-white rounded-xl p-8 text-center">
          <h2 className="text-3xl font-bold mb-4">{ctaTitle}</h2>
          <p className="text-lg mb-6 opacity-90">{ctaBody}</p>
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
