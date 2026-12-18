import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { marketplaceRegistrationSchema } from '@/lib/registration/schema'
import { enforceRegistrationRateLimit } from '@/lib/registration/rate-limit'
import { performRegistration } from '@/lib/registration/perform-registration'

export const dynamic = 'force-dynamic'

/**
 * Marketplace registration endpoint — behaviour parity wrapper.
 *
 * The pipeline body was extracted verbatim into
 * lib/registration/perform-registration.ts; this route now owns only transport:
 * the SHARED pre-parse rate-limit guard (same 'register' bucket as the tradie
 * endpoint), body parsing with the identical schema, delegation, and error
 * mapping. Model selection, terms handling, response shape and failure
 * semantics are unchanged and pinned by
 * __tests__/integration/registration/marketplace-parity.test.ts.
 */
export async function POST(req: NextRequest) {
  try {
    const limited = await enforceRegistrationRateLimit(req)
    if (limited) return limited

    const body = await req.json()
    const data = marketplaceRegistrationSchema.parse(body)

    const outcome = await performRegistration(data)
    return NextResponse.json(outcome.body, { status: outcome.status })
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 })
    }
    console.error('Registration error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
