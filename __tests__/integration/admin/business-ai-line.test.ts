/**
 * Provider-facing dedicated line endpoint — GET /api/business/ai-config/line
 *
 * Verifies the provider can see their own receptionist number and readiness
 * state, sourced from ProviderVoiceLine (canonical) and business config:
 *   - ACTIVE line returns the dial-in number and readiness flags.
 *   - Suspended line reports SUSPENDED.
 *   - BASIC tier reports tierEligible false and still returns any line state.
 *   - Missing config/capabilities surface as incomplete readiness flags.
 *   - Operational health is always 'unverified' — never presented as live-call
 *     proof.
 *   - Twilio SIDs / account identifiers never appear in the payload.
 *   - Unauthenticated requests are rejected.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'

const P = `bil_${Date.now()}`

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))

const { getServerSession } = await import('next-auth')
const { GET } = await import('@/app/api/business/ai-config/line/route')

interface FixtureOverrides {
  tier?: string
  lineStatus?: string
  linePhone?: string | null
  withAiConfig?: boolean
  capabilities?: { aiReceptionist: boolean; voiceLine: boolean } | null
  poolAnsweredCalls?: number
  poolLastCallAt?: Date | null
}

async function buildProvider(suffix: string, o: FixtureOverrides = {}) {
  const business = await prisma.business.create({
    data: { id: `${P}_biz_${suffix}`, name: `${P} Biz ${suffix}`, supportEmail: `${P}${suffix}@test.com`, isActive: true },
  })
  if (o.withAiConfig !== false) {
    await (prisma as any).businessAIConfig.create({
      data: { businessId: business.id, businessDescription: 'Test business description.', greetingScript: 'hello', personality: 'friendly' },
    })
  }
  await (prisma as any).businessCapabilities.create({
    data: {
      businessId: business.id,
      aiReceptionist: o.capabilities ? o.capabilities.aiReceptionist : true,
      voiceLine: o.capabilities ? o.capabilities.voiceLine : true,
    },
  })
  const provider = await prisma.provider.create({
    data: {
      id: `${P}_p_${suffix}`,
      name: `${P} Provider ${suffix}`,
      phone: `04008${suffix.padStart(4, '0').slice(-4)}`,
      hourlyRate: 60,
      subscriptionTier: o.tier ?? 'PRO',
      approvalStatus: 'APPROVED',
      businessId: business.id,
      industry: 'driving',
    },
  })
  const phone = o.linePhone === undefined ? `+614008${suffix.padStart(4, '0').slice(-4)}` : o.linePhone
  if (phone) {
    await prisma.providerVoiceLine.create({
      data: {
        providerId: provider.id,
        phoneNumber: phone,
        voiceLineSid: `${P}_sid_${suffix}`,
        voiceLineStatus: o.lineStatus ?? 'ACTIVE',
      },
    })
    // Pool assignment backing the line so activity counters have a source.
    await prisma.twilioPhoneNumber.create({
      data: {
        sid: `${P}_pn_${suffix}`,
        phoneNumber: phone,
        status: 'ASSIGNED',
        provisioningStatus: 'VAPI_LINKED',
        assignedTo: provider.id,
        answeredCalls: o.poolAnsweredCalls ?? 0,
        lastCallAt: o.poolLastCallAt ?? null,
      },
    })
  }
  return { provider, phone }
}

describe('GET /api/business/ai-config/line — provider view', () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? ''
    if (!dbUrl.includes('drivebook_test') && !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1')) {
      throw new Error(`SAFETY: DATABASE_URL must target test database. Got: ${dbUrl.slice(0, 60)}`)
    }
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "TwilioPhoneNumber" WHERE sid LIKE ${P + '%'} OR "phoneNumber" LIKE '+614008%'`
    await prisma.$executeRaw`DELETE FROM "ProviderVoiceLine" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "DrivingProviderProfile" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "Provider" WHERE id LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "Business" WHERE id LIKE ${P + '%'}`
  })

  beforeEach(() => {
    vi.mocked(getServerSession).mockResolvedValue(null as any)
  })

  function req(): NextRequest {
    return new NextRequest('http://localhost/api/business/ai-config/line')
  }

  it('BIL-01: rejects unauthenticated requests', async () => {
    const res = await GET(req())
    expect(res.status).toBe(401)
  })

  it('BIL-02: ACTIVE line returns dial-in number and readiness flags', async () => {
    const { provider, phone } = await buildProvider('act')
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1', providerId: provider.id } } as any)

    const res = await GET(req())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.phoneNumber).toBe(phone)
    expect(body.voiceLineStatus).toBe('ACTIVE')
    expect(body.tierEligible).toBe(true)
    expect(body.businessConfigured).toBe(true)
    expect(body.capabilitiesEnabled).toBe(true)
    expect(body.businessActive).toBe(true)
    expect(body.operationalHealth).toBe('unverified')
    // Identifier isolation — no Twilio SID/account material in the payload.
    expect(JSON.stringify(body)).not.toContain(`${P}_sid_act`)
    expect(JSON.stringify(body)).not.toContain('accountSid')
    // Activity block present with zero-state counters for this fresh line.
    expect(body.activity.callsAnswered).toBe(0)
    expect(body.activity.lastCallAt).toBeNull()
    expect(body.activity.callbacksLast30d).toBe(0)
    expect(body.suspendedReason).toBeNull()
  })

  it('BIL-03: suspended line reports SUSPENDED without hiding the number', async () => {
    const { provider, phone } = await buildProvider('sus', { lineStatus: 'SUSPENDED' })
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1', providerId: provider.id } } as any)

    const body = await (await GET(req())).json()
    expect(body.phoneNumber).toBe(phone)
    expect(body.voiceLineStatus).toBe('SUSPENDED')
    expect(body.suspendedReason).toMatch(/contact support/i)
  })

  it('BIL-04: BASIC tier is flagged ineligible while line state still reports', async () => {
    const { provider } = await buildProvider('bas', { tier: 'BASIC' })
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1', providerId: provider.id } } as any)

    const body = await (await GET(req())).json()
    expect(body.tierEligible).toBe(false)
    expect(body.subscriptionTier).toBe('BASIC')
    expect(body.phoneNumber).not.toBeNull()
  })

  it('BIL-05: missing config and disabled capabilities surface as incomplete', async () => {
    const { provider } = await buildProvider('inc', {
      withAiConfig: false,
      capabilities: { aiReceptionist: false, voiceLine: true },
    })
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1', providerId: provider.id } } as any)

    const body = await (await GET(req())).json()
    expect(body.businessConfigured).toBe(false)
    expect(body.capabilitiesEnabled).toBe(false)
    expect(body.operationalHealth).toBe('unverified')
  })

  it('BIL-06: provider without any line reports NONE and no number', async () => {
    const { provider } = await buildProvider('non', { linePhone: null })
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1', providerId: provider.id } } as any)

    const body = await (await GET(req())).json()
    expect(body.phoneNumber).toBeNull()
    expect(body.voiceLineStatus).toBe('NONE')
  })

  it('BIL-07: unknown provider id returns 404', async () => {
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1', providerId: 'does-not-exist' } } as any)
    const res = await GET(req())
    expect(res.status).toBe(404)
  })

  it('BIL-08: activity block maps pool counters and recent callbacks', async () => {
    const lastCall = new Date()
    const { provider } = await buildProvider('use', {
      poolAnsweredCalls: 7,
      poolLastCallAt: lastCall,
    })
    await prisma.voiceCallback.create({
      data: {
        providerId: provider.id,
        callId: `${P}_call_use`,
        callerName: 'Usage Caller',
        callbackNumber: '+61400888888',
        reason: 'activity mapping check',
      },
    })
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1', providerId: provider.id } } as any)

    const body = await (await GET(req())).json()
    expect(body.activity.callsAnswered).toBe(7)
    expect(new Date(body.activity.lastCallAt).toISOString()).toBe(lastCall.toISOString())
    expect(body.activity.callbacksLast30d).toBeGreaterThanOrEqual(1)
  })
})
