/**
 * Voice Line PATCH Route — Actual HTTP Handler Tests
 *
 * Invokes the real PATCH /api/admin/voice-lines/:id handler and verifies
 * authentication, authorization, Zod validation, service error propagation,
 * and persistence to ProviderVoiceLine + TwilioPhoneNumber.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'

const P = `vlr_${Date.now()}`

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
vi.mock('@/lib/services/audit', () => ({ writeAuditLogSafe: vi.fn().mockResolvedValue(undefined) }))

const { getServerSession } = await import('next-auth')
const { writeAuditLogSafe } = await import('@/lib/services/audit')
const { PATCH } = await import('@/app/api/admin/voice-lines/[id]/route')

const adminSession = { user: { id: `${P}_admin`, role: 'ADMIN', email: 'admin@test.com' } }

function makeReq(numberId: string, body: object): NextRequest {
  return new NextRequest(`http://localhost/api/admin/voice-lines/${numberId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function makeBizAndProvider(suffix: string) {
  const biz = await prisma.business.create({
    data: { id: `${P}_biz_${suffix}`, name: `${P} Biz ${suffix}`, supportEmail: `${P}${suffix}@test.com` },
  })
  const provider = await prisma.provider.create({
    data: {
      id: `${P}_p_${suffix}`,
      name: `${P} ${suffix}`,
      phone: `04003${suffix.padStart(4, '0')}`,
      hourlyRate: 60,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      businessId: biz.id,
      industry: 'driving',
    },
  })
  return provider
}

describe('PATCH /api/admin/voice-lines/:id — actual route handler', () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? ''
    if (!dbUrl.includes('drivebook_test') && !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1')) {
      throw new Error(`SAFETY: DATABASE_URL must target test database. Got: ${dbUrl.slice(0, 60)}`)
    }
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "TwilioPhoneNumber" WHERE sid LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "ProviderVoiceLine" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "DrivingProviderProfile" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "Provider" WHERE id LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "Business" WHERE id LIKE ${P + '%'}`
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    vi.mocked(getServerSession).mockResolvedValue(adminSession as any)
    vi.mocked(writeAuditLogSafe).mockClear()
  })

  it('VLR-01: returns 401 when not authenticated', async () => {
    vi.mocked(getServerSession).mockResolvedValue(null)
    const res = await PATCH(makeReq('any-id', { action: 'assign', providerId: 'x' }), { params: { id: 'any-id' } })
    expect(res.status).toBe(401)
    expect((await res.json()).error).toBe('Unauthorized')
  })

  it('VLR-02: returns 401 when user role is not ADMIN or SUPER_ADMIN', async () => {
    vi.mocked(getServerSession).mockResolvedValue({ user: { id: 'u1', role: 'CLIENT' } } as any)
    const res = await PATCH(makeReq('any-id', { action: 'assign', providerId: 'x' }), { params: { id: 'any-id' } })
    expect(res.status).toBe(401)
  })

  it('VLR-03: returns 400 when request body fails Zod schema', async () => {
    const res = await PATCH(makeReq('any-id', { action: 'invalid_action' }), { params: { id: 'any-id' } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBeDefined()
  })

  it('VLR-04: returns 404 when number does not exist', async () => {
    const res = await PATCH(makeReq('non-existent-id', { action: 'assign', providerId: 'x' }), { params: { id: 'non-existent-id' } })
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Number not found')
  })

  it('VLR-05: returns 400 when assign missing providerId', async () => {
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400305001', sid: `${P}_n_vlr05`, areaCode: '04', status: 'AVAILABLE' },
    })
    const res = await PATCH(makeReq(number.id, { action: 'assign' }), { params: { id: number.id } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/providerId is required/i)
  })

  it('VLR-06: assigns successfully — writes pool + ProviderVoiceLine, audit-logged', async () => {
    const provider = await makeBizAndProvider('vlr06')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400306001', sid: `${P}_n_vlr06`, areaCode: '04', status: 'AVAILABLE' },
    })

    const res = await PATCH(makeReq(number.id, { action: 'assign', providerId: provider.id }), { params: { id: number.id } })
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.number.status).toBe('ASSIGNED')
    expect(body.number.assignedTo).toBe(provider.id)

    const num = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(num?.status).toBe('ASSIGNED')

    const pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.phoneNumber).toBe(number.phoneNumber)
    expect(pvl?.voiceLineStatus).toBe('ACTIVE')

    // Manual override is audit-logged without phone numbers or SIDs.
    expect(vi.mocked(writeAuditLogSafe)).toHaveBeenCalled()
    const auditCall = vi.mocked(writeAuditLogSafe).mock.calls.at(-1)?.[0] as any
    expect(auditCall.action).toBe('ASSIGN_VOICE_LINE')
    expect(auditCall.success).toBe(true)
    expect(JSON.stringify(auditCall)).not.toContain(number.phoneNumber)
    expect(JSON.stringify(auditCall)).not.toContain(number.sid)
  })

  it('VLR-07: returns 400 when service throws — provider not found', async () => {
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400307001', sid: `${P}_n_vlr07`, areaCode: '04', status: 'AVAILABLE' },
    })
    const res = await PATCH(makeReq(number.id, { action: 'assign', providerId: 'non-existent' }), { params: { id: number.id } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/Provider not found/i)
  })

  it('VLR-08: returns 400 when provider already has a line', async () => {
    const provider = await makeBizAndProvider('vlr08')
    await prisma.providerVoiceLine.create({
      data: { providerId: provider.id, phoneNumber: '+61400999308', voiceLineSid: `${P}_existing08`, voiceLineStatus: 'ACTIVE' },
    })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400308001', sid: `${P}_n_vlr08`, areaCode: '04', status: 'AVAILABLE' },
    })
    const res = await PATCH(makeReq(number.id, { action: 'assign', providerId: provider.id }), { params: { id: number.id } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/already has a voice line/i)
  })

  it('VLR-09: release action clears ProviderVoiceLine and returns number to pool', async () => {
    const provider = await makeBizAndProvider('vlr09')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400309001', sid: `${P}_n_vlr09`, areaCode: '04', status: 'ASSIGNED', assignedTo: provider.id },
    })
    await prisma.providerVoiceLine.create({
      data: { providerId: provider.id, phoneNumber: number.phoneNumber, voiceLineSid: number.sid, voiceLineStatus: 'ACTIVE' },
    })

    const res = await PATCH(makeReq(number.id, { action: 'release' }), { params: { id: number.id } })
    expect(res.status).toBe(200)

    const num = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(num?.status).toBe('AVAILABLE')
    expect(num?.assignedTo).toBeNull()

    const pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.phoneNumber).toBeNull()
    expect(pvl?.voiceLineStatus).toBe('NONE')
  })

  it('VLR-10: suspend and reactivate actions update ProviderVoiceLine status', async () => {
    const provider = await makeBizAndProvider('vlr10')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400310001', sid: `${P}_n_vlr10`, areaCode: '04', status: 'ASSIGNED', assignedTo: provider.id },
    })
    await prisma.providerVoiceLine.create({
      data: { providerId: provider.id, phoneNumber: number.phoneNumber, voiceLineSid: number.sid, voiceLineStatus: 'ACTIVE' },
    })

    const suspendRes = await PATCH(makeReq(number.id, { action: 'suspend' }), { params: { id: number.id } })
    expect(suspendRes.status).toBe(200)

    let pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.voiceLineStatus).toBe('SUSPENDED')

    const reactivateRes = await PATCH(makeReq(number.id, { action: 'reactivate' }), { params: { id: number.id } })
    expect(reactivateRes.status).toBe(200)

    pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.voiceLineStatus).toBe('ACTIVE')
  })

  it('VLR-11: rejects assignment of a quarantined number', async () => {
    const provider = await makeBizAndProvider('vlr11')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400311001', sid: `${P}_n_vlr11`, areaCode: '04', status: 'AVAILABLE', isQuarantined: true },
    })
    const res = await PATCH(makeReq(number.id, { action: 'assign', providerId: provider.id }), { params: { id: number.id } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/quarantined/i)
  })

  it('VLR-12: quarantine and unquarantine actions flip the hold safely', async () => {
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400312001', sid: `${P}_n_vlr12`, areaCode: '04', status: 'AVAILABLE' },
    })

    const q = await PATCH(makeReq(number.id, { action: 'quarantine' }), { params: { id: number.id } })
    expect(q.status).toBe(200)
    let row = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(row?.isQuarantined).toBe(true)
    expect(row?.status).toBe('QUARANTINE')

    // Quarantined numbers cannot be assigned while held.
    const provider = await makeBizAndProvider('vlr12')
    const denied = await PATCH(makeReq(number.id, { action: 'assign', providerId: provider.id }), { params: { id: number.id } })
    expect(denied.status).toBe(400)

    const uq = await PATCH(makeReq(number.id, { action: 'unquarantine' }), { params: { id: number.id } })
    expect(uq.status).toBe(200)
    row = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(row?.isQuarantined).toBe(false)
    expect(row?.status).toBe('AVAILABLE')

    // Both holds are audit-logged.
    const actions = vi.mocked(writeAuditLogSafe).mock.calls.map((c: any[]) => c[0]?.action)
    expect(actions).toContain('QUARANTINE_VOICE_LINE')
    expect(actions).toContain('UNQUARANTINE_VOICE_LINE')
  })

  it('VLR-13: unquarantine restores ASSIGNED status for assigned numbers', async () => {
    const provider = await makeBizAndProvider('vlr13')
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: '+61400313001', sid: `${P}_n_vlr13`, areaCode: '04',
        status: 'ASSIGNED', assignedTo: provider.id,
      },
    })
    await PATCH(makeReq(number.id, { action: 'quarantine' }), { params: { id: number.id } })

    await PATCH(makeReq(number.id, { action: 'unquarantine' }), { params: { id: number.id } })
    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(row?.status).toBe('ASSIGNED')
    expect(row?.isQuarantined).toBe(false)
  })

  it('VLR-14: failed override attempts are audit-logged with success false', async () => {
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: '+61400314001', sid: `${P}_n_vlr14`, areaCode: '04',
        status: 'AVAILABLE', provisioningStatus: 'FAILED',
      },
    })
    const provider = await makeBizAndProvider('vlr14')

    const res = await PATCH(makeReq(number.id, { action: 'assign', providerId: provider.id }), { params: { id: number.id } })
    expect(res.status).toBe(400)

    const auditCall = vi.mocked(writeAuditLogSafe).mock.calls.at(-1)?.[0] as any
    expect(auditCall.success).toBe(false)
    expect(auditCall.metadata.outcome).toBe('failed')
    expect(String(auditCall.metadata.reason)).toMatch(/not assignable/)
  })
})
