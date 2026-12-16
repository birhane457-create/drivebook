/**
 * assignSpecificVoiceLine — service integration tests
 *
 * Covers eligibility validation, DB persistence to ProviderVoiceLine (canonical),
 * quarantine rejection, non-driving provider support, and all error paths.
 * Also verifies the DrivingProviderProfile mirror is only written for driving providers.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assignSpecificVoiceLine } from '@/lib/services/voice-line-service'

const P = `vlar_${Date.now()}`

async function makeProvider(suffix: string, overrides: Record<string, any> = {}) {
  const biz = await prisma.business.create({
    data: { id: `${P}_biz_${suffix}`, name: `${P} Biz ${suffix}`, supportEmail: `${P}${suffix}@test.com` },
  })
  return prisma.provider.create({
    data: {
      id: `${P}_p${suffix}`,
      name: `${P} ${suffix}`,
      phone: `04001${suffix.padStart(4, '0')}`,
      hourlyRate: 60,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      businessId: biz.id,
      industry: 'driving',
      ...overrides,
    },
  })
}

describe('assignSpecificVoiceLine — service integration', () => {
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
  })

  it('VLAR-01: assigns a specific number — writes pool + ProviderVoiceLine', async () => {
    const provider = await makeProvider('01')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201001', sid: `${P}_n01`, areaCode: '04', status: 'AVAILABLE' },
    })

    const result = await assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })

    expect(result.phoneNumber).toBe(number.phoneNumber)
    expect(result.sid).toBe(number.sid)

    const updatedNum = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(updatedNum?.status).toBe('ASSIGNED')
    expect(updatedNum?.assignedTo).toBe(provider.id)
    expect(updatedNum?.assignedBy).toBe('admin-test')

    const pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.phoneNumber).toBe(number.phoneNumber)
    expect(pvl?.voiceLineSid).toBe(number.sid)
    expect(pvl?.voiceLineStatus).toBe('ACTIVE')
  })

  it('VLAR-02: rejects when number not found', async () => {
    const provider = await makeProvider('02')
    await expect(
      assignSpecificVoiceLine('non-existent-id', provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow('Number not found')
  })

  it('VLAR-03: rejects when number is already ASSIGNED', async () => {
    const pA = await makeProvider('03a')
    const pB = await makeProvider('03b')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201003', sid: `${P}_n03`, areaCode: '04', status: 'ASSIGNED', assignedTo: pA.id },
    })
    await expect(
      assignSpecificVoiceLine(number.id, pB.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/ASSIGNED/)
  })

  it('VLAR-04: rejects when provider not found', async () => {
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201004', sid: `${P}_n04`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, 'non-existent-provider', { adminUserId: 'admin-test' })
    ).rejects.toThrow('Provider not found')
  })

  it('VLAR-05: rejects when provider already has a voice line', async () => {
    const provider = await makeProvider('05')
    await prisma.providerVoiceLine.create({
      data: { providerId: provider.id, phoneNumber: '+61400999005', voiceLineSid: `${P}_existing05`, voiceLineStatus: 'ACTIVE' },
    })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201005', sid: `${P}_n05`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/already has a voice line/)
  })

  it('VLAR-06: creates ProviderVoiceLine row when provider has none', async () => {
    const provider = await makeProvider('06')
    const before = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(before).toBeNull()

    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201006', sid: `${P}_n06`, areaCode: '04', status: 'AVAILABLE' },
    })

    await assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })

    const after = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(after?.phoneNumber).toBe(number.phoneNumber)
    expect(after?.voiceLineStatus).toBe('ACTIVE')
  })

  it('VLAR-07: rejects when provider is BASIC tier', async () => {
    const provider = await makeProvider('07', { subscriptionTier: 'BASIC' })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201007', sid: `${P}_n07`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/PRO, STUDIO or PREMIUM/)
  })

  it('VLAR-08: rejects when provider is not APPROVED', async () => {
    const provider = await makeProvider('08', { approvalStatus: 'PENDING' })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201008', sid: `${P}_n08`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/not approved/)
  })

  it('VLAR-09: rejects when provider has no Business record', async () => {
    const provider = await makeProvider('09', { businessId: null })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201009', sid: `${P}_n09`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/no Business record/)
  })

  it('VLAR-10: rejects a quarantined number', async () => {
    const provider = await makeProvider('10')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201010', sid: `${P}_n10`, areaCode: '04', status: 'AVAILABLE', isQuarantined: true },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/quarantined/i)
  })

  it('VLAR-11: non-driving provider (plumber) assigns successfully — no DrivingProviderProfile row created', async () => {
    const provider = await makeProvider('11', { industry: 'plumber' })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201011', sid: `${P}_n11`, areaCode: '04', status: 'AVAILABLE' },
    })

    await assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })

    const pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.phoneNumber).toBe(number.phoneNumber)
    expect(pvl?.voiceLineStatus).toBe('ACTIVE')

    // Non-driving providers must not get a DrivingProviderProfile row
    const dp = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(dp).toBeNull()
  })

  it('VLAR-12: driving provider assignment mirrors into DrivingProviderProfile', async () => {
    const provider = await makeProvider('12', { industry: 'driving' })
    // Pre-create the driving profile so the mirror has a row to update
    await prisma.drivingProviderProfile.create({
      data: { providerId: provider.id, voiceLineStatus: 'NONE' },
    })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201012', sid: `${P}_n12`, areaCode: '04', status: 'AVAILABLE' },
    })

    await assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })

    const pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.phoneNumber).toBe(number.phoneNumber)

    // Driving mirror must reflect the same state
    const dp = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(dp?.voiceLine).toBe(number.phoneNumber)
    expect(dp?.voiceLineStatus).toBe('ACTIVE')
  })
})
