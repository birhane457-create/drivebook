'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Wrench, Zap, Sparkles, Calculator } from 'lucide-react'
import {
  resolveInitialIndustry,
  buildTradieSubmission,
} from '@/lib/registration/tradies-form'

const INDUSTRIES = [
  { id: 'plumber', name: 'Plumbing', icon: Wrench },
  { id: 'electrician', name: 'Electrical', icon: Zap },
  { id: 'beauty', name: 'Beauty & personal care', icon: Sparkles },
  { id: 'tax', name: 'Tax & accounting', icon: Calculator },
] as const

const STRUCTURES = [
  { id: 'SOLE_TRADER', label: 'Sole trader' },
  { id: 'REGISTERED_BUSINESS', label: 'Registered business (ABN/ACN)' },
] as const

export default function TradieRegisterForm({ saasTermsPublished }: { saasTermsPublished: boolean }) {
  const router = useRouter()
  // Industry state initialises from the validated ?industry= parameter (landing
  // CTAs), and every subsequent card click updates the SAME state used at
  // submission — the preselection bug where beauty/tax CTAs submitted plumber
  // is structurally impossible now.
  const [industry, setIndustry] = useState<string>(() =>
    resolveInitialIndustry(
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('industry')
        : null
    )
  )
  const [structure, setStructure] = useState<string>('SOLE_TRADER')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [privacyAccepted, setPrivacyAccepted] = useState(false)
  const [saasTermsAccepted, setSaasTermsAccepted] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError('')
    if (!privacyAccepted) {
      setError('Please accept the Privacy Policy to continue.')
      return
    }
    if (saasTermsPublished && !saasTermsAccepted) {
      setError('Please accept the DriveBook SaaS Terms to continue.')
      return
    }
    setLoading(true)
    try {
      const response = await fetch('/api/register/tradies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildTradieSubmission({
          industry,
          structure,
          name,
          email,
          phone,
          password,
          privacyAccepted,
          saasTermsAccepted,
          saasTermsPublished,
        })),
      })
      if (response.ok) {
        router.push('/login?registered=1')
      } else {
        const data = await response.json().catch(() => null)
        setError(data?.error?.[0]?.message || data?.error || 'Registration failed — please try again.')
      }
    } catch {
      setError('Something went wrong — please check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  const activeIndustry = INDUSTRIES.find(i => i.id === industry) ?? INDUSTRIES[0]

  return (
    <form onSubmit={handleSubmit} className="rounded-2xl border border-gray-200 bg-white p-6 space-y-5 shadow-sm">
      <fieldset>
        <legend className="text-sm font-semibold text-gray-900 mb-2">Your industry</legend>
        <div className="grid grid-cols-2 gap-2">
          {INDUSTRIES.map(i => {
            const selected = industry === i.id
            return (
              <button
                type="button"
                key={i.id}
                onClick={() => setIndustry(i.id)}
                className={`flex items-center gap-2 rounded-xl border-2 px-3 py-2 text-left text-sm font-medium transition ${
                  selected ? 'border-violet-500 bg-violet-50 text-gray-900' : 'border-gray-200 text-gray-700 hover:border-violet-300'
                }`}
                aria-pressed={selected}
              >
                <i.icon className="w-4 h-4 shrink-0" />
                {i.name}
              </button>
            )
          })}
        </div>
        <p className="text-xs text-gray-500 mt-2">
          Builder, handyman and cleaning are coming soon — <a className="text-violet-600" href="/contact">join the waitlist</a>.
        </p>
      </fieldset>

      <fieldset>
        <legend className="text-sm font-semibold text-gray-900 mb-2">Business structure</legend>
        <div className="grid grid-cols-2 gap-2">
          {STRUCTURES.map(s => (
            <button
              type="button"
              key={s.id}
              onClick={() => setStructure(s.id)}
              className={`rounded-xl border-2 px-3 py-2 text-sm font-medium transition ${
                structure === s.id ? 'border-violet-500 bg-violet-50 text-gray-900' : 'border-gray-200 text-gray-700 hover:border-violet-300'
              }`}
              aria-pressed={structure === s.id}
            >
              {s.label}
            </button>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4">
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Your name</span>
          <input required minLength={2} value={name} onChange={e => setName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 placeholder-gray-400" placeholder="Alex Tradie" />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Email</span>
          <input required type="email" value={email} onChange={e => setEmail(e.target.value)}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 placeholder-gray-400" placeholder="you@business.com.au" />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Mobile</span>
          <input required value={phone} onChange={e => setPhone(e.target.value)}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 placeholder-gray-400" placeholder="0412345678" />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Password</span>
          <input required type="password" minLength={8} value={password} onChange={e => setPassword(e.target.value)}
            className="mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 placeholder-gray-400" placeholder="At least 8 characters" />
        </label>
      </div>

      <label className="flex items-start gap-2 text-xs text-gray-600">
        <input type="checkbox" checked={privacyAccepted} onChange={e => setPrivacyAccepted(e.target.checked)} className="mt-0.5" />
        <span>I accept the <a className="text-violet-600" href="/privacy">Privacy Policy</a>.</span>
      </label>

      {saasTermsPublished && (
        <label className="flex items-start gap-2 text-xs text-gray-600">
          <input type="checkbox" checked={saasTermsAccepted} onChange={e => setSaasTermsAccepted(e.target.checked)} className="mt-0.5" />
          <span>I accept the <a className="text-violet-600" href="/saas-terms">DriveBook SaaS Terms</a>.</span>
        </label>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}

      <button
        type="submit"
        disabled={loading}
        className="w-full inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 px-6 py-3 text-white font-semibold disabled:opacity-60"
      >
        {loading ? 'Creating your account…' : `Register as a ${activeIndustry.name.toLowerCase()} business`}
      </button>

      <p className="text-xs text-gray-500 text-center">
        Already have an account? <a className="text-violet-600" href="/login">Sign in</a>.
      </p>
    </form>
  )
}
