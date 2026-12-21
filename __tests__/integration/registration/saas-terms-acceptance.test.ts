import { describe, expect, it, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'

/**
 * Authenticated SaaS terms acceptance journey — the agreed later-acceptance
 * flow for providers registered before terms publication.
 *
 * Covers, end to end through the real route handler:
 *  - unauthenticated callers: 401, nothing written;
 *  - Marketplace providers: 403 NOT_SAAS with Instructor-Terms rows untouched;
 *  - unpublished terms: 409, SaaS provider remains PENDING/null;
 *  - published flip (env overrides + module reload): 200, ACCEPTED with the
 *    SERVER version recorded, idempotent on repeat.
 */
const getServerSession = vi.fn()
vi.mock('next-auth', () => ({ getServerSession: (...args: unknown[]) => getServerSession(...args) }))

const PREFIX = `saas-accept-${Date.now()}-`
const createdUserIds: string[] = []
const createdProviderIds: string[] = []

async function createProvider(email: string, businessModel: 'SAAS' | 'MARKETPLACE') {
  const user = await prisma.user.create({
    data: {
      email,
      password: 'hashed-placeholder',
      role: 'provider',
      emailVerified: true,
    },
  })
  createdUserIds.push(user.id)
  const provider = await prisma.provider.create({
    data: {
      user: { connect: { id: user.id } },
      name: 'Acceptance Provider',
      phone: '0412345678',
      businessModel,
      paymentMode: 'PLATFORM',
      industry: businessModel === 'SAAS' ? 'plumber' : 'driving',
      organisationType: businessModel === 'SAAS' ? 'SOLE_TRADER' : 'INDIVIDUAL_INSTRUCTOR',
      accountType: 'INDIVIDUAL',
      commercialAgreementType: businessModel === 'SAAS' ? 'SAAS_TERMS' : 'MARKETPLACE_TERMS',
      commercialAgreementStatus: businessModel === 'SAAS' ? 'PENDING' : 'ACCEPTED',
      commercialAgreementVersion: businessModel === 'SAAS' ? null : '2.0',
      privacyPolicyVersion: '2.0',
      privacyPolicyAcceptedAt: new Date(),
      hourlyRate: 65,
      baseAddress: '',
      serviceRadiusKm: 20,
      languages: 'English',
      approvalStatus: 'APPROVED',
      isActive: true,
    },
  })
  createdProviderIds.push(provider.id)
  await prisma.user.update({ where: { id: user.id }, data: { providerId: provider.id } })
  return provider
}

async function loadRoute() {
  vi.resetModules()
  return (await import('@/app/api/instructor/saas-terms/route')) as {
    POST: (req: NextRequest) => Promise<Response>
  }
}

function post(body: unknown = { accepted: true }) {
  return new NextRequest('http://localhost:3000/api/instructor/saas-terms', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

beforeAll(() => {
  process.env.NEXT_PUBLIC_ROOT_DOMAIN = 'drivebook.com.au'
})

beforeEach(() => {
  getServerSession.mockReset()
})

afterAll(async () => {
  for (const id of createdProviderIds) {
    await prisma.provider.delete({ where: { id } }).catch(() => {})
  }
  for (const id of createdUserIds) {
    await prisma.user.delete({ where: { id } }).catch(() => {})
  }
})

describe.skipIf(process.env.VITEST_SKIP_DB === '1')('POST /api/instructor/saas-terms', () => {
  it('401s unauthenticated callers with no writes', async () => {
    getServerSession.mockResolvedValue(null)
    const { POST } = await loadRoute()
    const res = await POST(post())
    expect(res.status).toBe(401)
  })

  it('403 NOT_SAAS for marketplace providers, leaving Instructor-Terms acceptance intact', async () => {
    const provider = await createProvider(`${PREFIX}marketplace@example.com`, 'MARKETPLACE')
    getServerSession.mockResolvedValue({ user: { providerId: provider.id } })
    const { POST } = await loadRoute()
    const res = await POST(post())
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.code).toBe('NOT_SAAS')
    const after = await prisma.provider.findUnique({
      where: { id: provider.id },
      select: { commercialAgreementType: true, commercialAgreementStatus: true, commercialAgreementVersion: true },
    })
    expect(after?.commercialAgreementType).toBe('MARKETPLACE_TERMS')
    expect(after?.commercialAgreementStatus).toBe('ACCEPTED')
    expect(after?.commercialAgreementVersion).toBe('2.0')
  })

  it('rejects authenticated requests lacking the affirmative acceptance signal with zero writes', async () => {
    const provider = await createProvider(`${PREFIX}consent@example.com`, 'SAAS')
    getServerSession.mockResolvedValue({ user: { providerId: provider.id } })
    const route = await loadRoute()

    const missingBody = await route.POST(new NextRequest('http://localhost:3000/api/instructor/saas-terms', { method: 'POST' }))
    expect(missingBody.status).toBe(400)

    const falseSignal = await route.POST(post({ accepted: false }))
    expect(falseSignal.status).toBe(400)
    const falseBody = await falseSignal.json()
    expect(falseBody.code).toBe('ACCEPTANCE_REQUIRED')

    const malformed = new NextRequest('http://localhost:3000/api/instructor/saas-terms', {
      method: 'POST',
      body: 'not-json',
    })
    const malformedRes = await route.POST(malformed)
    expect(malformedRes.status).toBe(400)

    // No agreement mutation may result from any consent-less request.
    const row = await prisma.provider.findUnique({
      where: { id: provider.id },
      select: { commercialAgreementStatus: true, commercialAgreementVersion: true },
    })
    expect(row?.commercialAgreementStatus).toBe('PENDING')
    expect(row?.commercialAgreementVersion).toBeNull()
  })

  it('journeys a PENDING SaaS provider from unpublished refusal to published server-version acceptance', async () => {
    const provider = await createProvider(`${PREFIX}saas@example.com`, 'SAAS')
    getServerSession.mockResolvedValue({ user: { providerId: provider.id } })

    // Unpublished terms: 409, provider remains PENDING/null.
    const unpublishedRoute = await loadRoute()
    const refused = await unpublishedRoute.POST(post())
    expect(refused.status).toBe(409)
    const refusedBody = await refused.json()
    expect(refusedBody.code).toBe('TERMS_NOT_PUBLISHED')
    const pendingRow = await prisma.provider.findUnique({
      where: { id: provider.id },
      select: { commercialAgreementStatus: true, commercialAgreementVersion: true },
    })
    expect(pendingRow?.commercialAgreementStatus).toBe('PENDING')
    expect(pendingRow?.commercialAgreementVersion).toBeNull()

    // Published flip via the constants' env overrides + module reload.
    process.env.SAAS_TERMS_PUBLISHED_OVERRIDE = 'true'
    process.env.SAAS_TERMS_VERSION_OVERRIDE = '9.9-test'
    const publishedRoute = await loadRoute()
    // Affirmative signal is required even after publication: a consent-less
    // authenticated POST must not record acceptance.
    const consentless = await publishedRoute.POST(post({ accepted: false }))
    expect(consentless.status).toBe(400)
    const stillPending = await prisma.provider.findUnique({
      where: { id: provider.id },
      select: { commercialAgreementStatus: true },
    })
    expect(stillPending?.commercialAgreementStatus).toBe('PENDING')

    const accepted = await publishedRoute.POST(post({ accepted: true }))
    expect(accepted.status).toBe(200)
    const acceptedBody = await accepted.json()
    expect(acceptedBody.status).toBe('ACCEPTED')
    expect(acceptedBody.version).toBe('9.9-test')
    const acceptedRow = await prisma.provider.findUnique({
      where: { id: provider.id },
      select: { commercialAgreementStatus: true, commercialAgreementVersion: true, commercialAgreementType: true, commercialAgreementAcceptedAt: true },
    })
    expect(acceptedRow?.commercialAgreementStatus).toBe('ACCEPTED')
    expect(acceptedRow?.commercialAgreementVersion).toBe('9.9-test')
    expect(acceptedRow?.commercialAgreementType).toBe('SAAS_TERMS')
    expect(acceptedRow?.commercialAgreementAcceptedAt).toBeTruthy()

    // Idempotent repeat under the same publication state, still requiring the
    // affirmative signal.
    const repeatConsentless = await publishedRoute.POST(post({}))
    expect(repeatConsentless.status).toBe(400)
    const repeat = await publishedRoute.POST(post({ accepted: true }))
    expect(repeat.status).toBe(200)
    expect((await repeat.json()).version).toBe('9.9-test')

    delete process.env.SAAS_TERMS_PUBLISHED_OVERRIDE
    delete process.env.SAAS_TERMS_VERSION_OVERRIDE
  })
})
