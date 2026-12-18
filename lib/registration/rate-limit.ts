import { NextRequest, NextResponse } from 'next/server'
import { checkRateLimitStrict, getRateLimitIdentifier, authRateLimit } from '@/lib/ratelimit'

/**
 * Shared registration rate-limit guard.
 *
 * ONE namespace ('register'), ONE bucket per IP, consumed by BOTH
 * /api/register and /api/register/tradies BEFORE request-body parsing.
 * Alternating between the two endpoints cannot multiply the permitted
 * attempts, and malformed bodies still consume an admitted attempt because
 * this guard runs prior to req.json().
 *
 * IP sourcing: x-forwarded-for with 'unknown' fallback — identical to the
 * pre-existing marketplace behaviour. Deployed proxy verification and the
 * shared-'unknown' bucket limitation are documented in
 * docs/DOCROLEBASE/01-public/DUAL_DOMAIN_LANDING.md; changing the trust model
 * is deliberately out of scope for this phase.
 */
export async function enforceRegistrationRateLimit(req: NextRequest): Promise<NextResponse | null> {
  const ip = req.headers.get('x-forwarded-for') || 'unknown'
  const rateLimitId = getRateLimitIdentifier(undefined, ip, 'register')
  return checkRateLimitStrict(authRateLimit, rateLimitId).then(rateLimitResult => {
    if (!rateLimitResult.success) {
      return NextResponse.json(
        { error: 'Too many registration attempts. Please try again later.' },
        { status: 429, headers: rateLimitResult.headers }
      )
    }
    return null
  })
}
