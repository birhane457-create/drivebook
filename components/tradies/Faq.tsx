export default function TradieFaq() {
  const items = [
    {
      q: 'Do I need to change my phone number?',
      a: 'No. DriveBook gives your business a dedicated receptionist line that answers, quotes and books for you, and you keep your existing number for personal calls.',
    },
    {
      q: 'Can my customers still pay me directly?',
      a: 'Plan and payment features are billed transparently in AUD. Job quoting, receipts and records are included from day one; direct-payment arrangements are activated separately when you choose them.',
    },
    {
      q: 'Which trades can register today?',
      a: 'Plumbing, electrical, beauty and personal care, and tax and accounting businesses can register right now. Building, handyman and cleaning are coming soon — join their waitlists and you will hear first.',
    },
    {
      q: 'What happens after I register?',
      a: 'You verify your email, complete your business profile, and your dashboard, calendar and receptionist line are provisioned on a free trial. Our team reviews and approves new businesses within one to two business days.',
    },
  ]
  return (
    <section className="px-4 py-14 bg-white">
      <div className="max-w-3xl mx-auto">
        <h2 className="text-2xl sm:text-3xl font-bold text-center text-gray-900 mb-8">Questions, answered</h2>
        <dl className="space-y-6">
          {items.map(({ q, a }) => (
            <div key={q}>
              <dt className="font-semibold text-gray-900">{q}</dt>
              <dd className="text-sm text-gray-600 mt-1">{a}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}
