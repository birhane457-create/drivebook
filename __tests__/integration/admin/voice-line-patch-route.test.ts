/**
 * Voice Line PATCH Route — Actual HTTP Handler Tests
 *
 * Tests the real PATCH /api/admin/voice-lines/:id route handler
 * including authentication, authorization, Zod validation, service errors,
 * and DB persistence.
 *
 * All DB rows keyed off prefix P. afterAll deletes all rows by prefix.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'

const P = `vlr_${Date.now()}`

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))

const { getServerSession } = await import('next-auth')
const { PATCH } = await import('@/app/api/admin/voice-lines/[id]/route')

const adminSession = { user: { id: `${P}_admin`, role: 'ADMIN', email: 'admin@test.com' } }

function makeReq(numberId: string, body: object): NextRequest {
  return new NextRequest(`http://localhost/api/admin/voice-lines/${numberId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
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
    await prisma.$executeRaw`DELETE FROM "DrivingProviderProfile" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "Provider" WHERE id LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "Business" WHERE id LIKE ${P + '%'}`
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    vi.mocked(getServerSession).mockResolvedValue(adminSession as any)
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

  it('VLR-06: assigns successfully and verifies both DB records', async () => {
    const biz = await prisma.business.create({
      data: { id: `${P}_biz_vlr06`, name: `${P} VLR06 Biz`, supportEmail: `${P}vlr06@test.com` },
    })
    const provider = await prisma.provider.create({
      data: {
        id: `${P}_p_vlr06`,
        name: `${P} VLR06`,
        phone: '0400306006',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        approvalStatus: 'APPROVED',
        businessId: biz.id,
        industry: 'driving',
      },
    })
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

    const profile = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(profile?.voiceLine).toBe(number.phoneNumber)
    expect(profile?.voiceLineStatus).toBe('ACTIVE')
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
    const biz = await prisma.business.create({
      data: { id: `${P}_biz_vlr08`, name: `${P} VLR08 Biz`, supportEmail: `${P}vlr08@test.com` },
    })
    const provider = await prisma.provider.create({
      data: {
        id: `${P}_p_vlr08`,
        name: `${P} VLR08`,
        phone: '0400308008',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        approvalStatus: 'APPROVED',
        businessId: biz.id,
        industry: 'driving',
      },
    })
    await prisma.drivingProviderProfile.create({
      data: { providerId: provider.id, voiceLine: '+61400999308', voiceLineSid: `${P}_existing08`, voiceLineStatus: 'ACTIVE' },
    })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400308001', sid: `${P}_n_vlr08`, areaCode: '04', status: 'AVAILABLE' },
    })
    const res = await PATCH(makeReq(number.id, { action: 'assign', providerId: provider.id }), { params: { id: number.id } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/already has a voice line/i)
  })
})
