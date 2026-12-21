import { Wrench, Zap, Sparkles, Calculator, Hammer, Paintbrush, SprayCan } from 'lucide-react'

type Vertical =
  | { kind: 'register'; id: string; name: string; icon: typeof Wrench; copy: string; registerUrl: string }
  | { kind: 'waitlist'; id: string; name: string; icon: typeof Wrench; copy: string; contactUrl: string }

/**
 * Two card classes ONLY:
 *  - register: the four template-backed industries lead to /register/tradies.
 *  - waitlist: Builder, Handyman and Cleaner are clearly labelled Coming soon
 *    with waitlist links to the contact page — NEVER industry substitution. The
 *    /contact page does not read query parameters, so waitlist context lives in
 *    the visible link text rather than a topic parameter.
 */
export default function TradieVerticals({ registerUrl }: { registerUrl: string }) {
  const marketplaceContact = registerUrl.replace('/register/tradies', '/contact')
  const verticals: Vertical[] = [
    { kind: 'register', id: 'plumber', name: 'Plumbing', icon: Wrench, copy: 'Job booking, quoting and an AI receptionist for callouts and installs.', registerUrl: `${registerUrl}?industry=plumber` },
    { kind: 'register', id: 'electrician', name: 'Electrical', icon: Zap, copy: 'Capture every enquiry and book electrical work around your jobs.', registerUrl: `${registerUrl}?industry=electrician` },
    { kind: 'register', id: 'beauty', name: 'Beauty & personal care', icon: Sparkles, copy: 'Appointment scheduling, reminders and rebooking made simple.', registerUrl: `${registerUrl}?industry=beauty` },
    { kind: 'register', id: 'tax', name: 'Tax & accounting', icon: Calculator, copy: 'Consultation bookings and client intake handled for you.', registerUrl: `${registerUrl}?industry=tax` },
    { kind: 'waitlist', id: 'builder', name: 'Building & construction', icon: Hammer, copy: 'Coming soon — join the waitlist and we will tell you the moment it opens.', contactUrl: `${marketplaceContact}` },
    { kind: 'waitlist', id: 'handyman', name: 'Handyman services', icon: Paintbrush, copy: 'Coming soon — join the waitlist for early access.', contactUrl: `${marketplaceContact}` },
    { kind: 'waitlist', id: 'cleaner', name: 'Cleaning services', icon: SprayCan, copy: 'Coming soon — join the waitlist for early access.', contactUrl: `${marketplaceContact}` },
  ]

  return (
    <section className="px-4 py-12 bg-white border-y border-gray-200">
      <div className="max-w-5xl mx-auto">
        <h2 className="text-2xl sm:text-3xl font-bold text-center text-gray-900 mb-2">
          Built for service businesses
        </h2>
        <p className="text-center text-gray-600 mb-8 max-w-xl mx-auto">
          Four industries are live today. Three more are on the way.
        </p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {verticals.map(v => (
            <article
              key={v.id}
              className={`rounded-2xl border p-5 flex flex-col ${v.kind === 'register' ? 'border-gray-200 bg-slate-50' : 'border-dashed border-gray-300 bg-white'}`}
              data-vertical-kind={v.kind}
              data-vertical-id={v.id}
            >
              <v.icon className={`w-6 h-6 mb-3 ${v.kind === 'register' ? 'text-violet-600' : 'text-gray-400'}`} />
              <h3 className="font-semibold text-gray-900">{v.name}</h3>
              <p className="text-sm text-gray-600 mt-1 mb-4 flex-1">{v.copy}</p>
              {v.kind === 'register' ? (
                <a href={v.registerUrl} data-cta="register" className="text-sm font-semibold text-violet-600 hover:text-violet-700">
                  Register as a {v.name.toLowerCase()} business →
                </a>
              ) : (
                <a href={v.contactUrl} data-cta="waitlist" className="text-sm font-semibold text-gray-500 hover:text-gray-700">
                  Coming soon — join the {v.name.toLowerCase()} waitlist →
                </a>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}
