import { prisma } from '@/lib/prisma'
import {
  SAAS_TERMS_PUBLISHED,
  SAAS_TERMS_VERSION,
} from '@/lib/config/registration-constants'

/**
 * Post-registration SaaS acceptance primitive.
 *
 * The user-accessible acceptance flow is POST /api/instructor/saas-terms,
 * backed by the dashboard acceptance action for PENDING SaaS providers
 * (components/dashboard/SaasTermsAcceptance.tsx renders the published terms
 * link and version, and posts the affirmative { accepted: true } signal this
 * route requires). This helper is the server-side writer that route calls.
 *
 * Semantics (fail-closed everywhere):
 *  - Provider/model gates run FIRST: only the session-owned SAAS provider's
 *    agreement may be completed; Marketplace providers deterministically see
 *    NOT_SAAS regardless of publication state.
 *  - Refuses when SaaS terms are unpublished or the published version is
 *    absent — an ACCEPTED record without a server version never persists.
 *  - Version is ALWAYS the server constant; callers cannot supply one.
 *  - Idempotent for providers who already ACCEPTED the same version.
 *  - Updates only the agreement columns — activation, subscription and access
 *    controls are untouched, so PENDING can never be mistaken for acceptance
 *    by any other path.
 */
export type SaasAcceptanceResult =
  | { ok: true; status: 'ACCEPTED'; version: string }
  | { ok: false; reason: 'TERMS_NOT_PUBLISHED' | 'VERSION_UNAVAILABLE' | 'PROVIDER_NOT_FOUND' | 'NOT_SAAS' }

export async function recordSaasTermsAcceptance(providerId: string): Promise<SaasAcceptanceResult> {
  const provider = await prisma.provider.findUnique({
    where: { id: providerId },
    select: { businessModel: true, commercialAgreementStatus: true, commercialAgreementVersion: true },
  })
  if (!provider) {
    return { ok: false, reason: 'PROVIDER_NOT_FOUND' }
  }
  if (provider.businessModel !== 'SAAS') {
    return { ok: false, reason: 'NOT_SAAS' }
  }
  if (!SAAS_TERMS_PUBLISHED) {
    return { ok: false, reason: 'TERMS_NOT_PUBLISHED' }
  }
  if (!SAAS_TERMS_VERSION) {
    return { ok: false, reason: 'VERSION_UNAVAILABLE' }
  }
  if (
    provider.commercialAgreementStatus === 'ACCEPTED' &&
    provider.commercialAgreementVersion === SAAS_TERMS_VERSION
  ) {
    return { ok: true, status: 'ACCEPTED', version: SAAS_TERMS_VERSION }
  }
  await prisma.provider.update({
    where: { id: providerId },
    data: {
      commercialAgreementType: 'SAAS_TERMS',
      commercialAgreementStatus: 'ACCEPTED',
      commercialAgreementVersion: SAAS_TERMS_VERSION,
      commercialAgreementAcceptedAt: new Date(),
    },
  })
  return { ok: true, status: 'ACCEPTED', version: SAAS_TERMS_VERSION }
}
