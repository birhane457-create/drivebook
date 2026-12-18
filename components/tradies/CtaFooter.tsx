export default function TradieCtaFooter({ registerUrl }: { registerUrl: string }) {
  const marketplace = registerUrl.replace('/register/tradies', '')
  return (
    <footer className="px-4 py-12 bg-slate-950 text-slate-200">
      <div className="max-w-4xl mx-auto text-center">
        <h2 className="text-xl sm:text-2xl font-bold text-white mb-3">
          Stop losing jobs to voicemail
        </h2>
        <p className="text-sm text-slate-400 mb-6">
          Set up your DriveBook business in minutes and let the receptionist take it from there.
        </p>
        <a
          href={registerUrl}
          className="inline-flex items-center justify-center px-6 py-3 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 text-white font-semibold hover:from-violet-500 hover:to-purple-500 transition"
        >
          Register your trade business
        </a>
        <nav className="mt-8 text-xs text-slate-500 flex flex-wrap gap-4 justify-center">
          <a className="hover:text-slate-300" href={`${marketplace}/privacy`}>Privacy Policy</a>
          <a className="hover:text-slate-300" href={`${marketplace}/terms`}>Terms</a>
          <a className="hover:text-slate-300" href={`${marketplace}/contact`}>Contact</a>
          <a className="hover:text-slate-300" href={marketplace}>DriveBook Marketplace</a>
        </nav>
      </div>
    </footer>
  )
}
