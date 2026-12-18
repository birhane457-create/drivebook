import { CalendarCheck, PhoneCall, Receipt } from 'lucide-react'

export default function TradieHero({ registerUrl }: { registerUrl: string }) {
  return (
    <header className="px-4 pt-14 pb-12 sm:pt-20">
      <div className="max-w-5xl mx-auto text-center">
        <p className="text-xs font-semibold tracking-widest text-violet-600 uppercase mb-3">
          DriveBook for Tradies
        </p>
        <h1 className="text-3xl sm:text-5xl font-bold bg-gradient-to-r from-violet-600 via-purple-600 to-pink-600 bg-clip-text text-transparent mb-4">
          Run your trade business while DriveBook answers the phone
        </h1>
        <p className="text-base sm:text-lg text-gray-600 max-w-2xl mx-auto mb-8">
          Online job booking, quotes, reminders and receipts — plus an AI receptionist that answers
          every call 24/7 and books work straight into your calendar. Built for Australian trade
          and service businesses.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <a
            href={registerUrl}
            className="inline-flex items-center justify-center px-6 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 text-white font-semibold shadow-lg shadow-violet-500/25 hover:from-violet-500 hover:to-purple-500 transition"
          >
            Start your free trial
          </a>
          <a
            href="#pricing"
            className="inline-flex items-center justify-center px-6 py-3 rounded-xl border border-gray-300 bg-white text-gray-800 font-semibold hover:border-violet-400 transition"
          >
            See plans
          </a>
        </div>
        <ul className="mt-10 grid gap-4 sm:grid-cols-3 max-w-3xl mx-auto text-left">
          {[
            { icon: PhoneCall, title: 'AI phone receptionist', copy: 'Every call answered, quotes captured, jobs booked while you are on the tools.' },
            { icon: CalendarCheck, title: 'Live job calendar', copy: 'Real availability, reminders and rescheduling handled automatically.' },
            { icon: Receipt, title: 'Quotes and receipts', copy: 'Professional quotes, payments records and receipts without paperwork.' },
          ].map(({ icon: Icon, title, copy }) => (
            <li key={title} className="rounded-2xl border border-gray-200 bg-white p-5">
              <Icon className="w-6 h-6 text-violet-600 mb-2" />
              <h2 className="font-semibold text-gray-900">{title}</h2>
              <p className="text-sm text-gray-600 mt-1">{copy}</p>
            </li>
          ))}
        </ul>
      </div>
    </header>
  )
}
