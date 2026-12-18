export default function TradiePricingTiers({
  tiers,
  registerUrl,
}: {
  tiers: { tier: string; monthlyPrice: number; blurb: string }[]
  registerUrl: string
}) {
  return (
    <section id="pricing" className="px-4 py-14 bg-slate-50">
      <div className="max-w-5xl mx-auto">
        <h2 className="text-2xl sm:text-3xl font-bold text-center text-gray-900 mb-2">
          Simple monthly plans
        </h2>
        <p className="text-center text-gray-600 mb-10">
          Every plan includes your job calendar, booking pages and the AI receptionist line.
          Prices include GST.
        </p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {tiers.map(t => (
            <article key={t.tier} className="rounded-2xl border border-gray-200 bg-white p-6 flex flex-col">
              <h3 className="text-xs font-semibold uppercase tracking-widest text-violet-600">{t.tier}</h3>
              <p className="mt-2 text-3xl font-bold text-gray-900">
                ${t.monthlyPrice}
                <span className="text-sm font-medium text-gray-500"> /month</span>
              </p>
              <p className="text-sm text-gray-600 mt-2 mb-5 flex-1">{t.blurb}</p>
              <a
                href={registerUrl}
                className="inline-flex items-center justify-center px-4 py-2 rounded-lg border border-violet-300 text-violet-700 text-sm font-semibold hover:bg-violet-50 transition"
              >
                Start free trial
              </a>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}
