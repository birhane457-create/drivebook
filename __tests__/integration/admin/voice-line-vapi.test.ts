/**
 * Vapi Integration tests — import/link/verify + runtime assistant resolution
 *
 * Mocks the Vapi REST API (global fetch) for service tests and drives the real
 * POST /api/voice/assistant-request handler with database fixtures covering:
 *  - Import success marks the pool row VAPI_LINKED with the Vapi number ID.
 *  - Import failure marks the row FAILED with a sanitized error (no API key leak).
 *  - Routing verification stamps lastVerifiedAt on match.
 *  - Dialled-number resolution returns the correct provider's assistant.
 *  - Suspended lines, quarantined/unlinked numbers, inactive businesses and
 *    disabled capabilities are all declined (404) — no assistant leaks.
 *  - Non-driving providers resolve identically (multi-industry support).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import {
  importTwilioNumberIntoVapi,
  verifyVapiRouting,
  vapiConfigured,
} from '@/lib/services/vapi-service'
import { POST as assistantRequestPOST } from '@/app/api/voice/assistant-request/route'

const P = `vapi_${Date.now()}`

const ENV = {
  VAPI_API_KEY: `vk_${P}_secret`,
  VAPI_BASE_URL: 'https://api.vapi.test',
  VOICE_ASSISTANT_REQUEST_URL: 'https://app.drivebook.com.au/api/voice/assistant-request',
  VOICE_SERVICE_API_KEY: `svc_${P}_key`,
  TWILIO_SUBACCOUNT_SID: `AC${P}sub`,
  TWILIO_SUBACCOUNT_AUTH_TOKEN: `SK${P}tok`,
}

// ── fetch mock ────────────────────────────────────────────────────────────────

let vapiIdSeq = 0

function jsonResponse(status: number, body: any): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

// ── Fixture builder ───────────────────────────────────────────────────────────

interface FixtureOpts {
  industry?: string
  numberStatus?: string
  provisioningStatus?: string
  quarantined?: boolean
  lineStatus?: string
  businessActive?: boolean
  capabilities?: { aiReceptionist: boolean; voiceLine: boolean } | null
  withAiConfig?: boolean
  allowedActions?: string[]
  phoneNumber: string
  sidSuffix: string
}

async function buildFixture(o: FixtureOpts) {
  const business = await prisma.business.create({
    data: {
      id: `${P}_biz_${o.sidSuffix}`,
      name: `${P} Business ${o.sidSuffix}`,
      supportEmail: `${P}${o.sidSuffix}@test.com`,
      isActive: o.businessActive ?? true,
    },
  })

  if (o.withAiConfig !== false) {
    await (prisma as any).businessAIConfig.create({
      data: {
        businessId: business.id,
        greetingScript: `Greeting for ${o.sidSuffix}`,
        businessDescription: `Description for ${o.sidSuffix}`,
        openingHours: 'Mon-Fri 9am-5pm',
        personality: 'friendly',
        allowedActions: o.allowedActions ?? ['book', 'message'],
        faq: [{ question: `FAQ ${o.sidSuffix}?`, answer: 'Answer' }],
      },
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
      id: `${P}_p_${o.sidSuffix}`,
      name: `${P} Provider ${o.sidSuffix}`,
      phone: `04006${o.sidSuffix.padStart(4, '0').slice(-4)}`,
      hourlyRate: 60,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      businessId: business.id,
      industry: o.industry ?? 'driving',
      isActive: true,
    },
  })

  await prisma.providerVoiceLine.create({
    data: {
      providerId: provider.id,
      phoneNumber: o.phoneNumber,
      voiceLineSid: `${P}_${o.sidSuffix}`,
      voiceLineStatus: o.lineStatus ?? 'ACTIVE',
    },
  })

  const number = await prisma.twilioPhoneNumber.create({
    data: {
      sid: `${P}_pn_${o.sidSuffix}`,
      phoneNumber: o.phoneNumber,
      status: o.numberStatus ?? 'ASSIGNED',
      provisioningStatus: o.provisioningStatus ?? 'VAPI_LINKED',
      accountSid: ENV.TWILIO_SUBACCOUNT_SID,
      isQuarantined: o.quarantined ?? false,
      assignedTo: provider.id,
    },
  })

  return { business, provider, number }
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('Vapi integration and assistant resolution', () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? ''
    if (!dbUrl.includes('drivebook_test') && !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1')) {
      throw new Error(`SAFETY: DATABASE_URL must target test database. Got: ${dbUrl.slice(0, 60)}`)
    }
    for (const [k, v] of Object.entries(ENV)) (process.env as any)[k] = v
    expect(vapiConfigured()).toBe(true)
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "TwilioPhoneNumber" WHERE sid LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "ProviderVoiceLine" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "DrivingProviderProfile" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "Provider" WHERE id LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "Business" WHERE id LIKE ${P + '%'}`
    for (const k of Object.keys(ENV)) delete (process.env as any)[k]
  })

  beforeEach(() => {
    vapiIdSeq += 1
    const id = `vpn_${P}_${vapiIdSeq}`
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(jsonResponse(201, { id }))))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // ── Vapi service ──────────────────────────────────────────────────────────

  it('VAPI-01: import success marks pool row VAPI_LINKED with Vapi number ID', async () => {
    const { number } = await buildFixture({
      phoneNumber: `+61400600001`,
      sidSuffix: 'imp1',
      numberStatus: 'AVAILABLE',
      provisioningStatus: 'PROVISIONED',
    })

    const result = await importTwilioNumberIntoVapi(number.id)

    expect(result.poolId).toBe(number.id)
    expect(result.vapiPhoneNumberId).toMatch(new RegExp(`^vpn_${P}_`))

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(row?.vapiPhoneNumberId).toBe(result.vapiPhoneNumberId)
    expect(row?.provisioningStatus).toBe('VAPI_LINKED')
    expect(row?.provisioningError).toBeNull()
  })

  it('VAPI-02: import failure marks row FAILED with sanitized error', async () => {
    const { number } = await buildFixture({
      phoneNumber: `+61400600002`,
      sidSuffix: 'imp2',
      numberStatus: 'AVAILABLE',
      provisioningStatus: 'PROVISIONED',
    })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonResponse(400, { message: 'Twilio number could not be verified' })
    )))

    await expect(importTwilioNumberIntoVapi(number.id)).rejects.toThrow(/verified/)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    // Provisioning metadata records the failure; pool status is deliberately
    // not demoted — a link failure must not disturb assignment state.
    expect(row?.provisioningStatus).toBe('FAILED')
    expect(row?.provisioningError).toMatch(/verified/)
    // Credential isolation — the API key must never reach persisted errors.
    expect(row?.provisioningError ?? '').not.toContain(ENV.VAPI_API_KEY)
  })

  it('VAPI-03: routing verification stamps lastVerifiedAt on URL match', async () => {
    const { number } = await buildFixture({
      phoneNumber: `+61400600003`,
      sidSuffix: 'imp3',
      numberStatus: 'AVAILABLE',
      provisioningStatus: 'VAPI_LINKED',
    })
    await prisma.twilioPhoneNumber.update({
      where: { id: number.id },
      data: { vapiPhoneNumberId: `vpn_${P}_verify3` },
    })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonResponse(200, { assistantRequestUrl: ENV.VOICE_ASSISTANT_REQUEST_URL })
    )))

    const result = await verifyVapiRouting(number.id)
    expect(result.ok).toBe(true)
    expect(result.assistantRequestUrl).toBe(ENV.VOICE_ASSISTANT_REQUEST_URL)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(row?.lastVerifiedAt).not.toBeNull()
  })

  // ── Assistant resolution endpoint ──────────────────────────────────────────

  function makeAssistantReq(phoneNumber: string | null, withAuth = true): NextRequest {
    return new NextRequest('http://localhost/api/voice/assistant-request', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(withAuth ? { 'x-api-key': ENV.VOICE_SERVICE_API_KEY } : {}),
      },
      body: JSON.stringify(phoneNumber ? { phoneNumber } : {}),
    })
  }

  it('VAPI-04: rejects unauthenticated assistant requests', async () => {
    const res = await assistantRequestPOST(makeAssistantReq(null, false))
    expect(res.status).toBe(401)
  })

  it('VAPI-05: declines when dialled number is unknown', async () => {
    const res = await assistantRequestPOST(makeAssistantReq('+619999999999'))
    expect(res.status).toBe(404)
  })

  it('VAPI-06: resolves the correct provider assistant from the dialled number', async () => {
    const phone = '+61400600006'
    const { number } = await buildFixture({ phoneNumber: phone, sidSuffix: 'res6' })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.assistant.firstMessage).toBe('Greeting for res6')
    const systemContent = body.assistant.model.messages[0].content as string
    expect(systemContent).toContain('Description for res6')
    expect(systemContent).toContain('FAQ res6?')
    expect(systemContent).toContain('Mon-Fri 9am-5pm')
    expect(body.assistant.analysisPlan.summaryPlan.messages[0].content).toContain('book')

    // Usage counter: only successfully resolved calls increment the pool row.
    const counted = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(counted?.answeredCalls).toBe(1)
    expect(counted?.lastCallAt).not.toBeNull()

    // Executable tools are declared for the hybrid tool layer — names must
    // match the drivebook-hybrid TOOL_DISPATCH registry, gated by the
    // provider's allowedActions ('book' + 'message' here).
    const toolNames = (body.assistant.model.tools as any[]).map(t => t.function.name)
    expect(toolNames).toContain('requestCallback')
    expect(toolNames).toContain('createBooking')
    expect(toolNames).toContain('lookupBookings')
    expect(toolNames).not.toContain('cancelBooking')
    expect(toolNames).not.toContain('rescheduleBooking')
    const createBooking = (body.assistant.model.tools as any[]).find(t => t.function.name === 'createBooking')
    expect(createBooking.type).toBe('function')
    expect(createBooking.function.parameters.required).toContain('studentPhone')
  })

  it('VAPI-07: declines suspended lines', async () => {
    const phone = '+61400600007'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res7', lineStatus: 'SUSPENDED' })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(404)
  })

  it('VAPI-08: declines quarantined numbers', async () => {
    const phone = '+61400600008'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res8', quarantined: true })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(404)
  })

  it('VAPI-09: declines numbers not linked in Vapi', async () => {
    const phone = '+61400600009'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res9', provisioningStatus: 'PROVISIONED' })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(404)
  })

  it('VAPI-10: declines inactive businesses', async () => {
    const phone = '+61400600010'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res10', businessActive: false })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(404)
  })

  it('VAPI-11: declines when AI config is missing', async () => {
    const phone = '+61400600011'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res11', withAiConfig: false })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(404)
  })

  it('VAPI-12: declines when capabilities are disabled', async () => {
    const phone = '+61400600012'
    await buildFixture({
      phoneNumber: phone,
      sidSuffix: 'res12',
      capabilities: { aiReceptionist: false, voiceLine: true },
    })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(404)
  })

  it('VAPI-13: resolves non-driving providers identically (multi-industry)', async () => {
    const phone = '+61400600013'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res13', industry: 'plumber' })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.assistant.firstMessage).toBe('Greeting for res13')
  })

  // ── Documented Vapi payload shapes (production-readiness corrections) ────

  it('VAPI-14: resolves from the documented message.phoneNumber.number shape', async () => {
    const phone = '+61400600014'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res14' })

    const req = new NextRequest('http://localhost/api/voice/assistant-request', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': ENV.VOICE_SERVICE_API_KEY },
      body: JSON.stringify({
        message: {
          type: 'assistant-request',
          phoneNumber: { number: phone },
          call: { id: 'test-call' },
        },
      }),
    })
    const res = await assistantRequestPOST(req)
    expect(res.status).toBe(200)
    expect((await res.json()).assistant.firstMessage).toBe('Greeting for res14')
  })

  it('VAPI-15: resolves from the documented message.call.to shape', async () => {
    const phone = '+61400600015'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res15' })

    const req = new NextRequest('http://localhost/api/voice/assistant-request', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': ENV.VOICE_SERVICE_API_KEY },
      body: JSON.stringify({
        message: {
          type: 'assistant-request',
          call: { id: 'test-call', to: { number: phone } },
        },
      }),
    })
    const res = await assistantRequestPOST(req)
    expect(res.status).toBe(200)
    expect((await res.json()).assistant.firstMessage).toBe('Greeting for res15')
  })

  it('VAPI-16: executable tools are restricted to the provider\'s allowed actions', async () => {
    const phone = '+61400600016'
    await buildFixture({ phoneNumber: phone, sidSuffix: 'res16', allowedActions: ['message'] })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(200)

    const body = await res.json()
    const toolNames = (body.assistant.model.tools as any[]).map(t => t.function.name)
    expect(toolNames).toContain('requestCallback')
    expect(toolNames).not.toContain('createBooking')
    expect(toolNames).not.toContain('cancelBooking')
    expect(toolNames).not.toContain('rescheduleBooking')
  })

  it('VAPI-18: declined calls never increment the usage counter', async () => {
    const phone = '+61400600018'
    const { number } = await buildFixture({ phoneNumber: phone, sidSuffix: 'res18', lineStatus: 'SUSPENDED' })

    const res = await assistantRequestPOST(makeAssistantReq(phone))
    expect(res.status).toBe(404)

    const counted = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(counted?.answeredCalls).toBe(0)
    expect(counted?.lastCallAt).toBeNull()
  })

  it('VAPI-17: import payload wires both assistantRequestUrl and server.url; server.url verifies', async () => {
    const { number } = await buildFixture({
      phoneNumber: '+61400600017',
      sidSuffix: 'imp17',
      numberStatus: 'AVAILABLE',
      provisioningStatus: 'PROVISIONED',
    })

    let capturedBody: any = null
    vi.stubGlobal('fetch', vi.fn((_u: string, init?: RequestInit) => {
      if (init?.method === 'POST') capturedBody = JSON.parse(String(init.body))
      return Promise.resolve(jsonResponse(201, { id: `vpn_${P}_17` }))
    }))

    const imported = await importTwilioNumberIntoVapi(number.id)
    expect(imported.vapiPhoneNumberId).toBe(`vpn_${P}_17`)
    expect(capturedBody?.assistantRequestUrl).toBe(ENV.VOICE_ASSISTANT_REQUEST_URL)
    expect(capturedBody?.server?.url).toBe(ENV.VOICE_ASSISTANT_REQUEST_URL)

    // Verification accepts the current server.url representation.
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonResponse(200, { server: { url: ENV.VOICE_ASSISTANT_REQUEST_URL } })
    )))
    const check = await verifyVapiRouting(number.id)
    expect(check.ok).toBe(true)
    expect(check.assistantRequestUrl).toBe(ENV.VOICE_ASSISTANT_REQUEST_URL)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(row?.lastVerifiedAt).not.toBeNull()
  })
})