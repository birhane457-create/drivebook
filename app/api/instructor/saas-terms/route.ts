import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { recordSaasTermsAcceptance } from '@/lib/registration/accept-saas-terms'

export const dynamic = 'force-dynamic'

/**
 * Authenticated, provider-owned SaaS terms acceptance — the later-acceptance
 * flow for providers whose registration preceded terms publication
 * (commercialAgreementStatus = PENDING).
 *
 * Ownership is structural: the route takes NO provider identifier from the
 * request. The acting provider is derived solely from the authenticated
 * session, so a caller can only ever accept terms for their own account.
 * Marketplace providers are refused (403 NOT_SAAS) — Instructor-Terms
 * acceptance is a separate flow and can never be mutated through this path.
 * Version authority remains server-side; clients submit nothing.
 */
export async function POST(_req: NextRequest) {
  const session = await getServerSession(authOptions)
  const providerId = session?.user?.providerId
  if (!providerId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const outcome = await recordSaasTermsAcceptance(providerId)
  if (outcome.ok) {
    return NextResponse.json({ status: outcome.status, version: outcome.version })
  }

  switch (outcome.reason) {
    case 'PROVIDER_NOT_FOUND':
      return NextResponse.json({ error: 'Provider not found', code: outcome.reason }, { status: 404 })
    case 'NOT_SAAS':
      return NextResponse.json(
        { error: 'Only DriveBook SaaS providers can accept the SaaS Terms.', code: outcome.reason },
        { status: 403 }
      )
    case 'TERMS_NOT_PUBLISHED':
      return NextResponse.json(
        { error: 'SaaS Terms are not published yet.', code: outcome.reason },
        { status: 409 }
      )
    case 'VERSION_UNAVAILABLE':
    default:
      return NextResponse.json(
        { error: 'SaaS Terms version is unavailable; acceptance is refused.', code: outcome.reason },
        { status: 503 }
      )
  }
}
