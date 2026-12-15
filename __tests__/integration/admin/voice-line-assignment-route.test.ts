/**
 * Voice Line Assignment Route — Integration Tests
 *
 * Tests assignSpecificVoiceLine() covering business rules, DB persistence,
 * and all validation error paths including tier, approval and business checks.
 *
 * All test data keyed off prefix P. afterAll deletes all rows by prefix.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assignSpecificVoiceLine } from '@/lib/services/voice-line-service'

const P = `vlar_${Date.now()}`

/** Create a valid PRO+approved provider with a business record for assignment tests */
async function makeProvider(suffix: string, overrides: Record<string, any> = {}) {
  // Create a minimal Business record first
  const biz = await prisma.business.create({
    data: {
      id: `${P}_biz_${suffix}`,
      name: `${P} Biz ${suffix}`,
      supportEmail: `${P}${suffix}@test.com`,
    },
  })
  const provider = await prisma.provider.create({
    data: {
      id: `${P}_p${suffix}`,
      name: `${P} ${suffix}`,
      phone: `040010${suffix.padStart(4, '0')}`,
      hourlyRate: 60,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      businessId: biz.id,
      industry: 'driving',
      ...overrides,
    },
  })
  return provider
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
    await prisma.$executeRaw`DELETE FROM "DrivingProviderProfile" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "Provider" WHERE id LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "Business" WHERE id LIKE ${P + '%'}`
  })

  it('VLAR-01: assigns a specific number, verifies both DB records', async () => {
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

    const profile = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(profile?.voiceLine).toBe(number.phoneNumber)
    expect(profile?.voiceLineSid).toBe(number.sid)
    expect(profile?.voiceLineStatus).toBe('ACTIVE')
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
    await prisma.drivingProviderProfile.create({
      data: { providerId: provider.id, voiceLine: '+61400999005', voiceLineSid: `${P}_existing05`, voiceLineStatus: 'ACTIVE' },
    })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201005', sid: `${P}_n05`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/already has a voice line/)
  })

  it('VLAR-06: creates DrivingProviderProfile when provider has none', async () => {
    const provider = await makeProvider('06')
    const before = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(before).toBeNull()

    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201006', sid: `${P}_n06`, areaCode: '04', status: 'AVAILABLE' },
    })

    await assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })

    const after = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(after?.voiceLine).toBe(number.phoneNumber)
    expect(after?.voiceLineStatus).toBe('ACTIVE')
  })

  it('VLAR-07: rejects when provider is BASIC tier', async () => {
    const provider = await makeProvider('07', { subscriptionTier: 'BASIC' })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201007', sid: `${P}_n07`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/BASIC plan|PRO, STUDIO or PREMIUM/)
  })

  it('VLAR-08: rejects when provider is not APPROVED', async () => {
    const provider = await makeProvider('08', { approvalStatus: 'PENDING' })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201008', sid: `${P}_n08`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/not approved|PENDING/)
  })

  it('VLAR-09: rejects when provider has no Business record', async () => {
    const provider = await prisma.provider.create({
      data: {
        id: `${P}_p09`,
        name: `${P} 09`,
        phone: '0400101009',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        approvalStatus: 'APPROVED',
        businessId: null,  // no business
        industry: 'driving',
      },
    })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400201009', sid: `${P}_n09`, areaCode: '04', status: 'AVAILABLE' },
    })
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow(/no Business record/)
  })
})
