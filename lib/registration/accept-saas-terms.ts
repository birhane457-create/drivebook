import { prisma } from '@/lib/prisma'
import {
  SAAS_TERMS_PUBLISHED,
  SAAS_TERMS_VERSION,
} from '@/lib/config/registration-constants'

/**
 * Post-registration SaaS acceptance primitive.
 *
 * Today no public endpoint performs later SaaS acceptance: registration is the
 * only writer of commercialAgreementStatus, and the provider dashboard renders
 * an informational PENDING banner (app/dashboard/page.tsx). This server-side
 * primitive closes that gap for existing PENDING providers without adding a
 * public route in this phase. Callers must hold an authenticated provider
 * session when wiring it to the dashboard acceptance UI (deliberate future
 * work, documented in DUAL_DOMAIN_LANDING.md).
 *
 * Semantics (fail-closed everywhere):
 *  - Refuses when SaaS terms are not published or the published version is
 *    absent — an ACCEPTED record without a server version must never persist.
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
  // Ownership/model gates run FIRST so their outcomes are deterministic
  // regardless of publication state: a Marketplace provider must always see
  // NOT_SAAS, never a publication-dependent 409.
  const provider = await prisma.provider.findUnique({
    where: { id: providerId },
    select: { businessModel: true, commercialAgreementStatus: true, commercialAgreementVersion: true },
  })
  if (!provider) {
    return { ok: false, reason: 'PROVIDER_NOT_FOUND' }
  }
  // Only a SaaS provider's own agreement may be completed here. Marketplace
  // providers hold Instructor-Terms acceptance and must never be mutated
  // through this path.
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
