import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { tradieRegistrationSchema } from '@/lib/registration/schema'
import { enforceRegistrationRateLimit } from '@/lib/registration/rate-limit'
import { performRegistration } from '@/lib/registration/perform-registration'

export const dynamic = 'force-dynamic'

/**
 * Tradie (SaaS) registration endpoint — canonical marketplace-domain route
 * backing /register/tradies.
 *
 * Security contract:
 *  - Shares ONE pre-parse rate-limit bucket ('register') with /api/register;
 *    alternating endpoints cannot multiply attempts and malformed bodies still
 *    consume admitted attempts.
 *  - businessModel is ABSENT from the tradie schema pick: a payload containing
 *    "businessModel":"MARKETPLACE" parses successfully and the field is never
 *    read — a deliberate discard, not a strict-mode rejection.
 *  - performRegistration is invoked with forceBusinessModel:'SAAS', so the
 *    persisted Provider row is SAAS/PLATFORM regardless of client hints, with
 *    SaaS-terms enforcement applied server-side by the shared derivation.
 *  - businessType accepts ONLY the four template-backed tradie industries;
 *    driving and unknown values are rejected pre-write with no partial records.
 *  - src/referer/origin fields are ignored entirely — attribution never
 *    influences model selection.
 */
export async function POST(req: NextRequest) {
  try {
    const limited = await enforceRegistrationRateLimit(req)
    if (limited) return limited

    const body = await req.json().catch(() => null)
    const data = tradieRegistrationSchema.parse(body)

    const outcome = await performRegistration(data, { forceBusinessModel: 'SAAS' })
    return NextResponse.json(outcome.body, { status: outcome.status })
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 })
    }
    console.error('Tradie registration error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
