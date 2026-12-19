import type { Metadata } from 'next'
import TradieRegisterForm from '@/components/tradies/RegisterForm'
import {
  SAAS_TERMS_PUBLISHED,
  SAAS_TERMS_VERSION,
} from '@/lib/config/registration-constants'
import { resolveInitialIndustry } from '@/lib/registration/tradies-form'

/**
 * Canonical tradie registration page on the marketplace domain.
 *
 * The form posts ONLY to /api/register/tradies, where businessModel is
 * server-forced to SAAS; this page never submits a model field, and its
 * industry chooser offers only the four template-backed industries.
 *
 * Hydration safety: the preselected industry is resolved SERVER-SIDE from the
 * page's searchParams and passed into the client form as a plain prop, so the
 * server render and the first client render use the identical validated value
 * — no window.location read inside the client component, no mismatch.
 *
 * SaaS terms acceptance is rendered exactly while the terms are published,
 * matching the server-side derivation contract (unpublished terms ⇒ no
 * acceptance demanded, Provider.commercialAgreementStatus remains PENDING).
 */
export const metadata: Metadata = {
  title: 'Register your trade business — DriveBook for Tradies',
  description:
    'Create your DriveBook SaaS account for plumbing, electrical, beauty or tax businesses. Free trial, no marketplace commission, AI receptionist included.',
  robots: { index: false, follow: true },
}

export default async function TradieRegisterPage({
  searchParams,
}: {
  searchParams?: { industry?: string | string[] }
}) {
  const rawIndustry = Array.isArray(searchParams?.industry)
    ? searchParams?.industry[0]
    : searchParams?.industry
  const initialIndustry = resolveInitialIndustry(rawIndustry ?? null)

  return (
    <div className="light min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50 py-12 px-4">
      <div className="max-w-xl mx-auto">
        <div className="text-center mb-8">
          <h1 className="text-2xl sm:text-3xl font-bold bg-gradient-to-r from-violet-600 to-purple-600 bg-clip-text text-transparent">
            Register your trade business
          </h1>
          <p className="text-sm text-gray-600 mt-2">
            DriveBook SaaS — your booking, quoting and AI receptionist platform. Free trial starts immediately.
          </p>
        </div>
        <TradieRegisterForm
          saasTermsPublished={SAAS_TERMS_PUBLISHED}
          initialIndustry={initialIndustry}
        />
      </div>
    </div>
  )
}
