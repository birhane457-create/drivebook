import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import FeatureNav, { FeatureFooter } from '@/components/marketing/FeatureNav'
import { Users, FileText, Star, Search } from 'lucide-react'
import { currentMarketingContext } from '@/lib/marketing/domain-config'
import { FEATURE_PAGE_META } from '@/lib/marketing/domain-config'
import { buildFeatureMetadata } from '@/lib/marketing/feature-metadata'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeatureMetadata(ctx, '/features/client-management', FEATURE_PAGE_META['client-management'])
}

export default async function ClientManagementPage() {
  const ctx = currentMarketingContext()
  const isTradie = ctx.audience === 'tradies'
  const registerUrl = isTradie ? ctx.registerUrl : '/register/business-type'
  const title = isTradie ? 'Customer Management' : 'Client Management'
  const subtitle = isTradie
    ? 'Every customer record, job history and note in one place. Searchable, always current, ready when you need it.'
    : 'Every client record, lesson history, and note in one searchable place. Always current, always accessible.'
  const cards = isTradie ? [
    { icon: Users, h: 'Customer Records', p: 'Full profile for every customer: contact details, job history, notes and payment records. All in one place and always up to date.' },
    { icon: FileText, h: 'Job History', p: 'Every job completed, every quote sent, every callback lodged. The full history at a glance when a returning customer calls.' },
    { icon: Star, h: 'Notes and Labels', p: 'Add private notes to any customer record. Flag preferred contact times, special requirements or repeat business potential.' },
    { icon: Search, h: 'Fast Search', p: 'Find any customer instantly by name, phone or email. No spreadsheets, no manual records to maintain.' },
  ] : [
    { icon: Users, h: 'Client Profiles', p: 'Full profile for every student: contact details, lesson history, notes, and progress. All in one place and always up to date.' },
    { icon: FileText, h: 'Lesson History', p: 'Every lesson, every note, every payment in one place. See a student\'s complete journey at a glance.' },
    { icon: Star, h: 'Notes and Feedback', p: 'Add private notes after lessons. Track what to work on next. Keep your teaching consistent across sessions.' },
    { icon: Search, h: 'Fast Search', p: 'Find any client instantly by name, phone, or email. No spreadsheets, no manual records to maintain.' },
  ]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <FeatureNav />
      <div className="max-w-6xl mx-auto px-4 py-16">
        <div className="text-center mb-16">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-emerald-100 dark:bg-emerald-900/30 rounded-xl mb-6">
            <Users className="h-8 w-8 text-emerald-600" />
          </div>
          <h1 className="text-4xl md:text-5xl font-bold mb-4">{title}</h1>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">{subtitle}</p>
        </div>
        <div className="grid md:grid-cols-2 gap-8 mb-16">
          {cards.map(({ icon: Icon, h, p }) => (
            <div key={h} className="border border-border rounded-xl p-6 bg-card">
              <Icon className="h-10 w-10 text-emerald-600 mb-4" />
              <h3 className="text-xl font-bold mb-2">{h}</h3>
              <p className="text-muted-foreground">{p}</p>
            </div>
          ))}
        </div>
        <div className="bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-xl p-8 text-center">
          <h2 className="text-3xl font-bold mb-4">{isTradie ? 'Know Your Customers' : 'Know Your Students'}</h2>
          <p className="text-lg mb-6 opacity-90">{isTradie ? 'Every customer detail, every job record, always at your fingertips.' : 'Every client detail, every lesson record, always at your fingertips.'}</p>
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
