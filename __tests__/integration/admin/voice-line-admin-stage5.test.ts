/**
 * Stage 5 admin dashboard route tests
 *
 * Covers permission separation and behaviour for the new inventory endpoints:
 *   GET  /api/admin/voice-lines/search     — OPERATIONS_VOICE_LINES_PURCHASE
 *   POST /api/admin/voice-lines/provision — OPERATIONS_VOICE_LINES_PURCHASE
 *   GET  /api/admin/voice-lines/providers — OPERATIONS_VOICE_LINES_VIEW
 *   POST /api/admin/voice-lines/:id/verify— OPERATIONS_VOICE_LINES_VERIFY
 * plus the enriched inventory listing served to the admin dashboard.
 *
 * Twilio and Vapi HTTP are mocked at the fetch boundary; persistence runs
 * against the real test database.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'

const P = `st5_${Date.now()}`

const ENV = {
  TWILIO_SUBACCOUNT_SID: `AC${P}`,
  TWILIO_SUBACCOUNT_AUTH_TOKEN: `SK${P}`,
  TWILIO_ACCOUNT_SID: `AC${P}main`,
  TWILIO_AUTH_TOKEN: `SK${P}main`,
  TWILIO_PROVISION_ADDRESS_SID: `AD${P}`,
  VOICE_WEBHOOK_URL: 'https://voice.drivebook.com.au/api/voice/incoming',
  VAPI_API_KEY: `vk_${P}`,
  VAPI_BASE_URL: 'https://api.vapi.test',
  VOICE_ASSISTANT_REQUEST_URL: 'https://app.drivebook.com.au/api/voice/assistant-request',
}

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
vi.mock('@/lib/auth/requireRole', () => ({ requirePermission: vi.fn() }))
vi.mock('@/lib/services/audit', () => ({ writeAuditLogSafe: vi.fn().mockResolvedValue(undefined) }))

const { getServerSession } = await import('next-auth')
const { requirePermission } = await import('@/lib/auth/requireRole')
const searchRoute     = await import('@/app/api/admin/voice-lines/search/route')
const provisionRoute  = await import('@/app/api/admin/voice-lines/provision/route')
const providersRoute  = await import('@/app/api/admin/voice-lines/providers/route')
const listRoute       = await import('@/app/api/admin/voice-lines/route')
const verifyRoute     = await import('@/app/api/admin/voice-lines/[id]/verify/route')

const adminSession = { user: { id: `${P}_admin`, role: 'ADMIN', email: 'admin@test.com' } }

const deny = { status: 403 } as any
const allow = null

function jsonRes(status: number, body: any): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** Routes Twilio/Vapi REST calls per URL+method for the verify/provision flows. */
function stage5Fetch(_url: string, init?: RequestInit): Promise<Response> {
  const url = String(_url)
  const method = init?.method ?? 'GET'

  if (url.includes('api.twilio.com') && url.includes('/AvailableNumbers/')) {
    return Promise.resolve(jsonRes(200, {
      numbers: [{ phone_number: '+61400770001', friendly_name: 'AU-S5', locality: 'Perth' }],
    }))
  }
  if (url.includes('api.twilio.com') && method === 'POST' && url.includes('/IncomingPhoneNumbers/')) {
    return Promise.resolve(jsonRes(201, {
      sid: `${P}_PN_BUY`,
      phone_number: '+61400770002',
      account_sid: ENV.TWILIO_SUBACCOUNT_SID,
    }))
  }
  if (url.includes('api.twilio.com') && url.includes('/IncomingPhoneNumbers/') && url.includes('.json')) {
    return Promise.resolve(jsonRes(200, { voice_url: ENV.VOICE_WEBHOOK_URL }))
  }
  if (url.includes('api.vapi.test') && method === 'POST' && url.endsWith('/phone-number')) {
    return Promise.resolve(jsonRes(201, { id: `vpn_${P}_ver1` }))
  }
  if (url.includes('api.vapi.test') && url.includes('/phone-number/')) {
    return Promise.resolve(jsonRes(200, { assistantRequestUrl: ENV.VOICE_ASSISTANT_REQUEST_URL }))
  }
  return Promise.resolve(jsonRes(404, { message: 'unmatched' }))
}

async function seedBusinessAndProvider(suffix: string, overrides: Record<string, any> = {}) {
  const business = await prisma.business.create({
    data: { id: `${P}_biz_${suffix}`, name: `${P} Biz ${suffix}`, supportEmail: `${P}${suffix}@test.com` },
  })
  const provider = await prisma.provider.create({
    data: {
      id: `${P}_p_${suffix}`,
      name: `${P} Provider ${suffix}`,
      phone: `04007${suffix.padStart(4, '0').slice(-4)}`,
      hourlyRate: 60,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      businessId: business.id,
      industry: 'driving',
      ...overrides,
    },
  })
  return { business, provider }
}

describe('Stage 5 inventory admin routes', () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? ''
    if (!dbUrl.includes('drivebook_test') && !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1')) {
      throw new Error(`SAFETY: DATABASE_URL must target test database. Got: ${dbUrl.slice(0, 60)}`)
    }
    for (const [k, v] of Object.entries(ENV)) (process.env as any)[k] = v
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "TwilioPhoneNumber" WHERE sid LIKE ${P + '%'} OR "phoneNumber" LIKE '+6140077%'`
    await prisma.$executeRaw`DELETE FROM "VoiceCallback" WHERE "providerId" LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "ProviderVoiceLine" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "DrivingProviderProfile" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "Provider" WHERE id LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "Business" WHERE id LIKE ${P + '%'}`
    for (const k of Object.keys(ENV)) delete (process.env as any)[k]
  })

  beforeEach(() => {
    vi.mocked(getServerSession).mockResolvedValue(adminSession as any)
    vi.mocked(requirePermission).mockResolvedValue(allow)
    vi.stubGlobal('fetch', vi.fn(stage5Fetch))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // ── Search ────────────────────────────────────────────────────────────────

  it('ST5-01: search endpoint requires OPERATIONS_VOICE_LINES_PURCHASE', async () => {
    vi.mocked(requirePermission).mockResolvedValue(deny)
    const res = await searchRoute.GET(new NextRequest('http://localhost/api/admin/voice-lines/search') as any)
    expect(res.status).toBe(403)
  })

  it('ST5-02: search returns purchasable AU numbers for purchase permission', async () => {
    const res = await searchRoute.GET(new NextRequest('http://localhost/api/admin/voice-lines/search?areaCode=08') as any)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.numbers.length).toBeGreaterThan(0)
    expect(body.numbers[0].phoneNumber).toBe('+61400770001')
    // Credential isolation — no auth token material in the payload.
    expect(JSON.stringify(body)).not.toContain(ENV.TWILIO_SUBACCOUNT_AUTH_TOKEN)
  })

  // ── Provision ─────────────────────────────────────────────────────────────

  it('ST5-03: provision endpoint requires OPERATIONS_VOICE_LINES_PURCHASE', async () => {
    vi.mocked(requirePermission).mockResolvedValue(deny)
    const req = new NextRequest('http://localhost/api/admin/voice-lines/provision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '+61400770002' }),
    })
    const res = await provisionRoute.POST(req)
    expect(res.status).toBe(403)
  })

  it('ST5-04: provision success persists an AVAILABLE/PROVISIONED inventory row', async () => {
    const req = new NextRequest('http://localhost/api/admin/voice-lines/provision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '+61400770002', friendlyName: 'Stage5 line', areaCode: '08' }),
    })
    const res = await provisionRoute.POST(req)
    expect(res.status).toBe(201)

    const body = await res.json()
    expect(body.number.status).toBe('AVAILABLE')
    expect(body.number.provisioningStatus).toBe('PROVISIONED')
    // Identifiers only — no account SID/token material in the response.
    expect(JSON.stringify(body)).not.toContain(ENV.TWILIO_SUBACCOUNT_SID)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: body.number.id } })
    expect(row?.sid).toBe(`${P}_PN_BUY`)
    expect(row?.accountSid).toBe(ENV.TWILIO_SUBACCOUNT_SID)
    expect(row?.purchasedAt).not.toBeNull()
  })

  it('ST5-05: invalid purchase payload returns 400 without touching the pool', async () => {
    const req = new NextRequest('http://localhost/api/admin/voice-lines/provision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '0899999999' }),
    })
    const res = await provisionRoute.POST(req)
    expect(res.status).toBe(400)
  })

  it('ST5-06: Twilio purchase failure records a FAILED inventory row', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonRes(400, { message: 'Regulatory bundle missing for this number' })
    )))
    const req = new NextRequest('http://localhost/api/admin/voice-lines/provision', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '+61400770003' }),
    })
    const res = await provisionRoute.POST(req)
    expect(res.status).toBe(400)

    const row = await prisma.twilioPhoneNumber.findFirst({
      where: { phoneNumber: '+61400770003', provisioningStatus: 'FAILED' },
    })
    expect(row).not.toBeNull()
    expect(row?.provisioningError).toMatch(/Regulatory bundle missing/)
    expect(row?.provisioningError ?? '').not.toContain(ENV.TWILIO_SUBACCOUNT_AUTH_TOKEN)
  })

  // ── Eligible provider picker ──────────────────────────────────────────────

  it('ST5-07: providers endpoint requires OPERATIONS_VOICE_LINES_VIEW', async () => {
    vi.mocked(requirePermission).mockResolvedValue(deny)
    const res = await providersRoute.GET(new NextRequest('http://localhost/api/admin/voice-lines/providers') as any)
    expect(res.status).toBe(403)
  })

  it('ST5-08: providers endpoint lists only assignment-eligible providers', async () => {
    const eligible = await seedBusinessAndProvider('elig')
    await seedBusinessAndProvider('tier', { subscriptionTier: 'BASIC' })
    await seedBusinessAndProvider('appr', { approvalStatus: 'PENDING' })
    const noBiz = await prisma.provider.create({
      data: {
        id: `${P}_p_nobiz`,
        name: `${P} Provider nobiz`,
        phone: '040079999',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        approvalStatus: 'APPROVED',
        businessId: null,
        industry: 'driving',
      },
    })

    const res = await providersRoute.GET(new NextRequest('http://localhost/api/admin/voice-lines/providers') as any)
    expect(res.status).toBe(200)
    const body = await res.json()

    const ids = body.providers.map((p: any) => p.id)
    expect(ids).toContain(eligible.provider.id)
    expect(ids).not.toContain(`${P}_p_tier`)
    expect(ids).not.toContain(`${P}_p_appr`)
    expect(ids).not.toContain(noBiz.id)

    const listed = body.providers.find((p: any) => p.id === eligible.provider.id)
    expect(listed.businessName).toContain(`${P} Biz elig`)
    expect(listed.hasVoiceLine).toBe(false)
  })

  // ── Inventory listing fields ──────────────────────────────────────────────

  it('ST5-09: listing exposes provisioning fields and masked identifier tails', async () => {
    const { provider } = await seedBusinessAndProvider('list')
    const vapiId = `vpn_${P}_listidentifier123456`
    const row = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `${P}_PN_LISTTAIL99`,
        phoneNumber: '+61400770004',
        status: 'ASSIGNED',
        provisioningStatus: 'VAPI_LINKED',
        accountSid: `AC${P}main9876`,
        vapiPhoneNumberId: vapiId,
        assignedTo: provider.id,
        provisioningError: 'prior linking hiccup recorded',
        purchasedAt: new Date(),
        answeredCalls: 900,
        lastCallAt: new Date(),
      },
    })

    // A recent callback lodged through the assigned provider feeds the
    // per-number callbacks-30d column.
    await prisma.voiceCallback.create({
      data: {
        providerId: provider.id,
        callId: `${P}_call_list`,
        callerName: 'List Caller',
        callbackNumber: '+61400779999',
        reason: 'usage column check',
      },
    })

    const res = await listRoute.GET(new NextRequest('http://localhost/api/admin/voice-lines') as any)
    expect(res.status).toBe(200)
    const body = await res.json()

    const listed = body.numbers.find((n: any) => n.id === row.id)
    expect(listed).toBeDefined()
    expect(listed.provisioningStatus).toBe('VAPI_LINKED')
    expect(listed.provisioningError).toMatch(/prior linking hiccup/)
    expect(listed.hasTwilioSid).toBe(true)
    expect(listed.sidTail).toBe('TAIL99')
    expect(listed.vapiIdTail).toBe(vapiId.slice(-6))
    expect(listed.accountSidTail).toBe('9876')
    expect(listed.provider.voiceLineStatus).toBe('NONE')
    // Full identifiers are not echoed to the dashboard payload.
    expect(JSON.stringify(listed)).not.toContain(vapiId)
    expect(JSON.stringify(listed)).not.toContain(`${P}_PN_LISTTAIL99`)

    // Usage visibility: counters, callback window and the anomaly flag
    // (900 calls / 30-day window exceeds the default 20/day threshold).
    expect(listed.answeredCalls).toBe(900)
    expect(listed.lastCallAt).not.toBeNull()
    expect(listed.callbacks30d).toBeGreaterThanOrEqual(1)
    expect(listed.usageAnomaly).toBe(true)
  })

  // ── Routing verification ──────────────────────────────────────────────────

  it('ST5-10: verify endpoint requires OPERATIONS_VOICE_LINES_VERIFY', async () => {
    vi.mocked(requirePermission).mockResolvedValue(deny)
    const res = await verifyRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }) as any, { params: { id: 'none' } })
    expect(res.status).toBe(403)
  })

  it('ST5-11: verify imports into Vapi, verifies both endpoints, stamps lastVerifiedAt', async () => {
    const { provider } = await seedBusinessAndProvider('ver1')
    const row = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `${P}_PN_VER1`,
        phoneNumber: '+61400770005',
        status: 'ASSIGNED',
        provisioningStatus: 'PROVISIONED',
        accountSid: ENV.TWILIO_SUBACCOUNT_SID,
        assignedTo: provider.id,
      },
    })

    const res = await verifyRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }) as any, { params: { id: row.id } })
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.twilioWebhookOk).toBe(true)
    expect(body.vapiRoutingOk).toBe(true)
    expect(body.vapiImported).toBe(true)
    expect(body.lastVerifiedAt).not.toBeNull()
    // Explicit disclaimer — configuration verification is not live health.
    expect(String(body.disclaimer)).toMatch(/not proof that a live call/i)

    const updated = await prisma.twilioPhoneNumber.findUnique({ where: { id: row.id } })
    expect(updated?.provisioningStatus).toBe('VAPI_LINKED')
    expect(updated?.vapiPhoneNumberId).toBe(`vpn_${P}_ver1`)
    expect(updated?.lastVerifiedAt).not.toBeNull()
    expect(updated?.provisioningError).toBeNull()
  })

  it('ST5-12: verify reports mismatch without claiming success', async () => {
    const { provider } = await seedBusinessAndProvider('ver2')
    const row = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `${P}_PN_VER2`,
        phoneNumber: '+61400770006',
        status: 'ASSIGNED',
        provisioningStatus: 'VAPI_LINKED',
        accountSid: ENV.TWILIO_SUBACCOUNT_SID,
        vapiPhoneNumberId: `vpn_${P}_ver2`,
        assignedTo: provider.id,
      },
    })

    // Vapi returns a foreign assistant-request URL → routing mismatch.
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonRes(200, { assistantRequestUrl: 'https://elsewhere.example/hook' })
    )))

    const res = await verifyRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }) as any, { params: { id: row.id } })
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.errors.join(' ')).toMatch(/mismatch|Twilio/i)

    const updated = await prisma.twilioPhoneNumber.findUnique({ where: { id: row.id } })
    expect(updated?.lastVerifiedAt).toBeNull()
    expect(updated?.provisioningError).toMatch(/mismatch/)
  })

  it('ST5-13: verify rejects unknown inventory ids', async () => {
    const res = await verifyRoute.POST(new NextRequest('http://localhost/x', { method: 'POST' }) as any, { params: { id: 'does-not-exist' } })
    expect(res.status).toBe(404)
  })
})
