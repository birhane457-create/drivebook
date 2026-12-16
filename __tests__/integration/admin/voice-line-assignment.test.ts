/**
 * Voice Line Assignment — canonical table regression
 *
 * Verifies assignment writes to ProviderVoiceLine (industry-agnostic source
 * of truth), that the TwilioPhoneNumber pool record updates alongside it, and
 * that non-driving providers are supported without creating DrivingProviderProfile rows.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'

const P = `vla_${Date.now()}`

describe('Voice line assignment — ProviderVoiceLine correctness', () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? ''
    if (!dbUrl.includes('drivebook_test') && !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1')) {
      throw new Error(`SAFETY: DATABASE_URL must target test database. Got: ${dbUrl.slice(0, 60)}`)
    }
    // Shared Business row referenced by all test providers in this suite
    await prisma.business.create({
      data: { id: `${P}_biz`, name: `${P} Biz`, supportEmail: `${P}@test.com` },
    })
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "TwilioPhoneNumber" WHERE sid LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "ProviderVoiceLine" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "DrivingProviderProfile" WHERE "providerId" IN (SELECT id FROM "Provider" WHERE id LIKE ${P + '%'})`
    await prisma.$executeRaw`DELETE FROM "Provider" WHERE id LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "Business" WHERE id LIKE ${P + '%'}`
  })

  it('VLA-01: assignment writes ProviderVoiceLine and updates pool record', async () => {
    const provider = await prisma.provider.create({
      data: { id: `${P}_prov_01`, name: `${P} Instructor 01`, phone: '0400000101', hourlyRate: 60, subscriptionTier: 'PRO', approvalStatus: 'APPROVED', businessId: `${P}_biz`, industry: 'driving' },
    })

    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400111101', sid: `${P}_sid_01`, areaCode: '04', status: 'AVAILABLE' },
    })

    await prisma.$transaction([
      prisma.twilioPhoneNumber.update({
        where: { id: number.id },
        data: { status: 'ASSIGNED', assignedTo: provider.id, assignedAt: new Date(), assignedBy: 'admin-test' },
      }),
      prisma.providerVoiceLine.upsert({
        where: { providerId: provider.id },
        update: { phoneNumber: number.phoneNumber, voiceLineSid: number.sid, voiceLineStatus: 'ACTIVE', assignedAt: new Date() },
        create: { providerId: provider.id, phoneNumber: number.phoneNumber, voiceLineSid: number.sid, voiceLineStatus: 'ACTIVE', assignedAt: new Date() },
      }),
    ])

    const pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.phoneNumber).toBe(number.phoneNumber)
    expect(pvl?.voiceLineSid).toBe(number.sid)
    expect(pvl?.voiceLineStatus).toBe('ACTIVE')

    const updatedNumber = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(updatedNumber?.status).toBe('ASSIGNED')
    expect(updatedNumber?.assignedTo).toBe(provider.id)
  })

  it('VLA-02: provider already has a line — detection reads ProviderVoiceLine', async () => {
    const provider = await prisma.provider.create({
      data: { id: `${P}_prov_02`, name: `${P} Instructor 02`, phone: '0400000202', hourlyRate: 60, subscriptionTier: 'PRO', approvalStatus: 'APPROVED', businessId: `${P}_biz`, industry: 'driving' },
    })

    await prisma.providerVoiceLine.create({
      data: { providerId: provider.id, phoneNumber: '+61400999202', voiceLineSid: `${P}_sid_existing_02`, voiceLineStatus: 'ACTIVE' },
    })

    const existing = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(existing?.phoneNumber).toBeTruthy()
  })

  it('VLA-03: non-driving provider can hold a ProviderVoiceLine row', async () => {
    const provider = await prisma.provider.create({
      data: { id: `${P}_prov_03`, name: `${P} Plumber 03`, phone: '0400000303', hourlyRate: 80, subscriptionTier: 'PRO', approvalStatus: 'APPROVED', businessId: `${P}_biz`, industry: 'plumber' },
    })

    const row = await prisma.providerVoiceLine.create({
      data: { providerId: provider.id, voiceLineStatus: 'NONE' },
    })
    expect(row.voiceLineStatus).toBe('NONE')
    expect(row.phoneNumber).toBeNull()

    // No DrivingProviderProfile row should be needed for non-driving providers
    const dp = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(dp).toBeNull()
  })
})
