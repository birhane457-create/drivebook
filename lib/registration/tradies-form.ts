import { TRADIE_REGISTRATION_INDUSTRIES } from '@/lib/registration/schema'

/**
 * Pure helpers backing the tradie registration client form.
 *
 * resolveInitialIndustry validates a landing-page ?industry= parameter
 * against the server allow-list BEFORE it may influence form state, so a
 * tampered or unknown parameter can never preselect an unsupported industry —
 * it falls back to the first supported industry.
 *
 * buildTradieSubmission is the single payload builder used on submit. It never
 * emits businessModel, src, or any attribution field: model authority lives
 * exclusively in /api/register/tradies server-side forcing, and these helpers
 * exist so unit tests can prove all four landing choices submit the correct
 * businessType with no model/attribution leakage.
 */
export type TradieFormState = {
  industry: string
  structure: string
  name: string
  email: string
  phone: string
  password: string
  privacyAccepted: boolean
  saasTermsAccepted: boolean
  saasTermsPublished: boolean
}

const SUPPORTED = TRADIE_REGISTRATION_INDUSTRIES as readonly string[]

export function resolveInitialIndustry(param: string | null | undefined): string {
  if (param && (SUPPORTED as readonly string[]).includes(param)) return param
  return SUPPORTED[0]
}

export function buildTradieSubmission(state: TradieFormState): Record<string, unknown> {
  const industry = resolveInitialIndustry(state.industry)
  const structure = state.structure === 'REGISTERED_BUSINESS' ? 'REGISTERED_BUSINESS' : 'SOLE_TRADER'
  const payload: Record<string, unknown> = {
    name: state.name,
    email: state.email,
    password: state.password,
    phone: state.phone,
    businessType: industry,
    organisationType: structure,
    privacyAccepted: state.privacyAccepted === true,
  }
  if (state.saasTermsPublished && state.saasTermsAccepted) {
    payload.saasTermsAccepted = true
  }
  return payload
}
