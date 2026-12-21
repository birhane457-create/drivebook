import { Clock, ShieldCheck, MessageSquare } from 'lucide-react'

export default function TradieTrustBand() {
  return (
    <section className="px-4 py-10 bg-gradient-to-r from-violet-600 to-purple-600 text-white">
      <div className="max-w-4xl mx-auto grid gap-6 sm:grid-cols-3 text-center">
        {[
          { icon: Clock, title: 'Never miss a job', copy: 'Calls answered and booked 24/7, even mid-job or after hours.' },
          { icon: ShieldCheck, title: 'Australian-based', copy: 'Built and supported in Australia, priced in AUD with GST.' },
          { icon: MessageSquare, title: 'SMS that lands', copy: 'Confirmations and reminders customers actually receive.' },
        ].map(({ icon: Icon, title, copy }) => (
          <div key={title}>
            <Icon className="w-6 h-6 mx-auto mb-2 opacity-90" />
            <h2 className="font-semibold">{title}</h2>
            <p className="text-sm text-white/85 mt-1">{copy}</p>
          </div>
        ))}
      </div>
    </section>
  )
}
