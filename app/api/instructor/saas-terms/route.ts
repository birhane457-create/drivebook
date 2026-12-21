import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { recordSaasTermsAcceptance } from '@/lib/registration/accept-saas-terms'

export const dynamic = 'force-dynamic'

/**
 * Authenticated, provider-owned, EXPLICIT-CONSENT SaaS terms acceptance —
 * the later-acceptance flow for providers whose registration preceded terms
 * publication (commercialAgreementStatus = PENDING).
 *
 * Contract:
 *  - Ownership: the acting provider derives solely from the authenticated
 *    session; no provider identifier is accepted from the request, so a
 *    caller can only ever accept for their own account.
 *  - Affirmative consent: an authenticated POST alone is NOT consent. The
 *    request body must carry { accepted: true } — the affirmative signal the
 *    dashboard acceptance checkbox emits. Anything else (missing body,
 *    accepted absent/false, malformed JSON) is rejected 400
 *    ACCEPTANCE_REQUIRED with zero writes.
 *  - Model guard: Marketplace providers are refused 403 NOT_SAAS;
 *    Instructor-Terms acceptance is a separate flow and can never be mutated
 *    here.
 *  - Version authority: entirely server-side. Callers cannot supply a
 *    version; the published server constant is what gets recorded.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const providerId = session?.user?.providerId
  if (!providerId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = await req.json().catch(() => null) as { accepted?: unknown } | null
  if (!body || body.accepted !== true) {
    return NextResponse.json(
      { error: 'Explicit acceptance is required to record the SaaS Terms.', code: 'ACCEPTANCE_REQUIRED' },
      { status: 400 }
    )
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
