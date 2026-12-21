import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import FeatureNav, { FeatureFooter } from '@/components/marketing/FeatureNav'
import { Calendar, Clock, Bell, RefreshCw } from 'lucide-react'
import { currentMarketingContext } from '@/lib/marketing/domain-config'
import { FEATURE_PAGE_META } from '@/lib/marketing/domain-config'
import { buildFeatureMetadata } from '@/lib/marketing/feature-metadata'

export async function generateMetadata(): Promise<Metadata> {
  const ctx = currentMarketingContext()
  return buildFeatureMetadata(ctx, '/features/calendar', FEATURE_PAGE_META['calendar'])
}

export default async function CalendarFeaturePage() {
  const ctx = currentMarketingContext()
  const isTradie = ctx.audience === 'tradies'
  const registerUrl = isTradie ? ctx.registerUrl : '/register/business-type'
  const title = isTradie ? 'Job Calendar & Availability' : 'Smart Scheduling Calendar'
  const subtitle = isTradie
    ? 'Manage your jobs, availability and travel buffers from one calendar. Bookings, reminders and reschedules update automatically.'
    : 'Manage your lessons, availability, and time off from one intelligent calendar. Bookings, reminders, and reschedules handled automatically.'
  const cards = isTradie ? [
    { icon: Calendar, h: 'Live Job Calendar', p: 'See all your upcoming jobs, callbacks and appointments in one view. Syncs with every online booking in real time.' },
    { icon: Clock, h: 'Availability Windows', p: 'Set your working hours and travel buffers once. DriveBook only offers slots that are genuinely available to customers.' },
    { icon: Bell, h: 'Automatic Reminders', p: 'SMS and email reminders sent to customers before their appointment. Reduce no-shows without any manual work.' },
    { icon: RefreshCw, h: 'Easy Rescheduling', p: 'Customers can reschedule within your policy. The calendar updates instantly. No phone calls required.' },
  ] : [
    { icon: Calendar, h: 'Live Availability', p: 'Your calendar always reflects current lesson availability. Students only see genuine open slots when booking online.' },
    { icon: Clock, h: 'Flexible Working Hours', p: 'Set different availability for different days. Add buffer time between lessons. Block time off easily from the dashboard.' },
    { icon: Bell, h: 'Automatic Reminders', p: 'SMS and email reminders sent 24 hours before and on the day. No-show rates drop without manual effort.' },
    { icon: RefreshCw, h: 'Easy Rescheduling', p: 'Students can reschedule within your policy. The calendar updates automatically. No manual management required.' },
  ]
  return (
    <div className="light min-h-screen bg-background text-foreground">
      <FeatureNav />
      <div className="max-w-6xl mx-auto px-4 py-16">
        <div className="text-center mb-16">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-blue-100 dark:bg-blue-900/30 rounded-xl mb-6">
            <Calendar className="h-8 w-8 text-blue-600" />
          </div>
          <h1 className="text-4xl md:text-5xl font-bold mb-4">{title}</h1>
          <p className="text-xl text-muted-foreground max-w-2xl mx-auto">{subtitle}</p>
        </div>
        <div className="grid md:grid-cols-2 gap-8 mb-16">
          {cards.map(({ icon: Icon, h, p }) => (
            <div key={h} className="border border-border rounded-xl p-6 bg-card">
              <Icon className="h-10 w-10 text-blue-600 mb-4" />
              <h3 className="text-xl font-bold mb-2">{h}</h3>
              <p className="text-muted-foreground">{p}</p>
            </div>
          ))}
        </div>
        <div className="bg-gradient-to-r from-blue-600 to-cyan-600 text-white rounded-xl p-8 text-center">
          <h2 className="text-3xl font-bold mb-4">{isTradie ? 'Spend Time on Jobs, Not Admin' : 'Spend Time Teaching, Not Scheduling'}</h2>
          <p className="text-lg mb-6 opacity-90">{isTradie ? 'Let DriveBook handle your calendar so you can focus on the work.' : 'Let DriveBook handle the scheduling so you can focus on teaching.'}</p>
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
