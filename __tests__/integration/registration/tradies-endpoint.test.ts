import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as tradieRegister } from '@/app/api/register/tradies/route'
import { prisma } from '@/lib/prisma'

/**
 * Tradie endpoint contract — tamper matrix, consent contract and the
 * unpublished-terms PENDING completion path.
 *
 * These assertions are database-level: the security property is proven against
 * persisted Provider rows, not HTTP response bodies alone.
 */
const PREFIX = `tradie-endpoint-${Date.now()}-`

function tradieRequest(payload: unknown): NextRequest {
  const email = (payload as { email?: string })?.email ?? 'anon'
  // Unique per-email forwarded IP keeps each registration case inside its own
  // shared-bucket admission window (the shared namespace itself is exercised
  // separately by rate-limit-shared-bucket.test.ts).
  const ip = `198.51.${email.length % 200}.${(email.charCodeAt(0) % 200) + 1}`
  return new NextRequest('http://localhost:3000/api/register/tradies', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(payload),
  })
}

function basePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Alex Tradie',
    email: `${PREFIX}base@example.com`,
    password: 'Sup3rSecret!',
    phone: '0412345678',
    businessType: 'plumber',
    organisationType: 'SOLE_TRADER',
    privacyAccepted: true,
    ...overrides,
  }
}

async function responseJson(res: Response): Promise<any> {
  return res.json().catch(() => null)
}

describe.skipIf(process.env.VITEST_SKIP_DB === '1')('POST /api/register/tradies', () => {
  const createdEmails: string[] = []

  function track(email: string) {
    createdEmails.push(email)
    return email
  }

  afterAll(async () => {
    for (const email of createdEmails) {
      const user = await prisma.user.findUnique({ where: { email }, select: { id: true, providerId: true } })
      if (user?.providerId) {
        await prisma.provider.delete({ where: { id: user.providerId } }).catch(() => {})
      }
      if (user) await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
    }
  })

  it('creates a SAAS account for a plumber despite a client MARKETPLACE model', async () => {
    const email = track(`${PREFIX}plumber@example.com`)
    const res = await tradieRegister(tradieRequest(basePayload({
      email,
      businessType: 'plumber',
      businessModel: 'MARKETPLACE',
    })))
    expect(res.status).toBe(201)
    const body = await responseJson(res)
    expect(body.commercialAgreementType).toBe('SAAS_TERMS')
    const provider = await prisma.provider.findUnique({
      where: { id: body.providerId },
      select: { businessModel: true, paymentMode: true, industry: true, commercialAgreementStatus: true, commercialAgreementVersion: true },
    })
    expect(provider?.businessModel).toBe('SAAS')
    expect(provider?.paymentMode).toBe('PLATFORM')
    expect(provider?.industry).toBe('plumber')
    // Exact publication-derived agreement state — no permissive either/or.
    const { SAAS_TERMS_PUBLISHED, SAAS_TERMS_VERSION } = await import('@/lib/config/registration-constants')
    const expectedStatus = SAAS_TERMS_PUBLISHED && SAAS_TERMS_VERSION ? 'ACCEPTED' : 'PENDING'
    expect(provider?.commercialAgreementStatus).toBe(expectedStatus)
    expect(provider?.commercialAgreementVersion).toBe(
      SAAS_TERMS_PUBLISHED && SAAS_TERMS_VERSION ? SAAS_TERMS_VERSION : null
    )
  })

  for (const industry of ['electrician', 'beauty', 'tax']) {
    it(`forces SAAS for ${industry} regardless of client model`, async () => {
      const email = track(`${PREFIX}${industry}@example.com`)
      const res = await tradieRegister(tradieRequest(basePayload({
        email,
        businessType: industry,
        businessModel: 'MARKETPLACE',
        src: 'forged-src',
      })))
      expect(res.status).toBe(201)
      const body = await responseJson(res)
      const provider = await prisma.provider.findUnique({
        where: { id: body.providerId },
        select: { businessModel: true, paymentMode: true },
      })
      expect(provider?.businessModel).toBe('SAAS')
      expect(provider?.paymentMode).toBe('PLATFORM')
    })
  }

  it('rejects driving businessType pre-write with no partial records', async () => {
    const email = `${PREFIX}driving@example.com`
    const res = await tradieRegister(tradieRequest(basePayload({ email, businessType: 'driving' })))
    expect(res.status).toBe(400)
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } })
    expect(user).toBeNull()
  })

  it('rejects unsupported industries pre-write with no partial records', async () => {
    for (const industry of ['cleaner', 'builder', 'handyman', 'nonsense']) {
      const email = `${PREFIX}${industry}@example.com`
      const res = await tradieRegister(tradieRequest(basePayload({ email, businessType: industry })))
      expect(res.status).toBe(400)
      const user = await prisma.user.findUnique({ where: { email }, select: { id: true } })
      expect(user).toBeNull()
    }
  })

  it('rejects schema-invalid payloads pre-write (privacy literal, phone, password)', async () => {
    const res1 = await tradieRegister(tradieRequest(basePayload({ email: `${PREFIX}p1@example.com`, privacyAccepted: false })))
    expect(res1.status).toBe(400)
    const res2 = await tradieRegister(tradieRequest(basePayload({ email: `${PREFIX}p2@example.com`, phone: 'not-a-phone' })))
    expect(res2.status).toBe(400)
    const res3 = await tradieRegister(tradieRequest(basePayload({ email: `${PREFIX}p3@example.com`, password: 'short' })))
    expect(res3.status).toBe(400)
    for (const email of [`${PREFIX}p1@example.com`, `${PREFIX}p2@example.com`, `${PREFIX}p3@example.com`]) {
      const user = await prisma.user.findUnique({ where: { email }, select: { id: true } })
      expect(user).toBeNull()
    }
  })

  it('later-acceptance primitive records the server version for a PENDING provider', async () => {
    const { recordSaasTermsAcceptance } = await import('@/lib/registration/accept-saas-terms')
    const { SAAS_TERMS_PUBLISHED, SAAS_TERMS_VERSION } = await import('@/lib/config/registration-constants')
    const email = track(`${PREFIX}accept@example.com`)
    const res = await tradieRegister(tradieRequest(basePayload({ email })))
    expect(res.status).toBe(201)
    const body = await responseJson(res)
    const before = await prisma.provider.findUnique({
      where: { id: body.providerId },
      select: { commercialAgreementStatus: true, commercialAgreementVersion: true },
    })
    // Exact state before any later acceptance, derived from publication config.
    expect(before?.commercialAgreementStatus).toBe(
      SAAS_TERMS_PUBLISHED && SAAS_TERMS_VERSION ? 'ACCEPTED' : 'PENDING'
    )
    if (!SAAS_TERMS_PUBLISHED || !SAAS_TERMS_VERSION) {
      // Fail-closed primitive: refuses until server publication exists.
      const refused = await recordSaasTermsAcceptance(body.providerId)
      expect(refused).toEqual({ ok: false, reason: 'TERMS_NOT_PUBLISHED' })
      const unchanged = await prisma.provider.findUnique({
        where: { id: body.providerId },
        select: { commercialAgreementStatus: true, commercialAgreementVersion: true },
      })
      expect(unchanged?.commercialAgreementStatus).toBe('PENDING')
      expect(unchanged?.commercialAgreementVersion).toBeNull()
    } else {
      const accepted = await recordSaasTermsAcceptance(body.providerId)
      expect(accepted).toEqual({ ok: true, status: 'ACCEPTED', version: SAAS_TERMS_VERSION })
    }
  })
})
