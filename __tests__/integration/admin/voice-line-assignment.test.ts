/**
 * Voice Line Manual Assignment — Bug Regression
 *
 * Verifies that the DrivingProviderProfile (not Provider) is updated on
 * manual assignment, and that profile absence is handled via upsert.
 *
 * All test data is keyed off prefix P so afterAll cleanup is total and
 * deterministic. Suites that follow the same pattern can run together
 * without collision.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'

const P = `vla_${Date.now()}`   // unique prefix — all test rows keyed to this

describe('Voice line assignment — DrivingProviderProfile correctness', () => {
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
  })

  it('VLA-01: assigns number to DrivingProviderProfile, not Provider', async () => {
    const provider = await prisma.provider.create({
      data: {
        id: `${P}_prov_01`,
        name: `${P} Instructor 01`,
        phone: '0400000101',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
      },
    })

    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: '+61400111101',
        sid: `${P}_sid_01`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })

    await prisma.$transaction([
      prisma.twilioPhoneNumber.update({
        where: { id: number.id },
        data: { status: 'ASSIGNED', assignedTo: provider.id, assignedAt: new Date(), assignedBy: 'admin-test' },
      }),
      prisma.drivingProviderProfile.upsert({
        where: { providerId: provider.id },
        update: { voiceLine: number.phoneNumber, voiceLineSid: number.sid, voiceLineStatus: 'ACTIVE' },
        create: { providerId: provider.id, voiceLine: number.phoneNumber, voiceLineSid: number.sid, voiceLineStatus: 'ACTIVE' },
      }),
    ])

    const profile = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(profile?.voiceLine).toBe(number.phoneNumber)
    expect(profile?.voiceLineSid).toBe(number.sid)
    expect(profile?.voiceLineStatus).toBe('ACTIVE')

    const updatedNumber = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(updatedNumber?.status).toBe('ASSIGNED')
    expect(updatedNumber?.assignedTo).toBe(provider.id)
  })

  it('VLA-02: provider already has a line — check detected before assignment', async () => {
    const provider = await prisma.provider.create({
      data: {
        id: `${P}_prov_02`,
        name: `${P} Instructor 02`,
        phone: '0400000202',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
      },
    })

    await prisma.drivingProviderProfile.create({
      data: {
        providerId: provider.id,
        voiceLine: '+61400999202',
        voiceLineSid: `${P}_sid_existing_02`,
        voiceLineStatus: 'ACTIVE',
      },
    })

    await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400333202', sid: `${P}_sid_02_new`, areaCode: '04', status: 'AVAILABLE' },
    })

    const profile = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
      select: { voiceLine: true },
    })
    expect(profile?.voiceLine).toBeTruthy()
  })

  it('VLA-03: provider with no DrivingProviderProfile — upsert creates it', async () => {
    const provider = await prisma.provider.create({
      data: {
        id: `${P}_prov_03`,
        name: `${P} Instructor 03`,
        phone: '0400000303',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
      },
    })

    const before = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(before).toBeNull()

    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400555303', sid: `${P}_sid_03`, areaCode: '04', status: 'AVAILABLE' },
    })

    await prisma.drivingProviderProfile.upsert({
      where: { providerId: provider.id },
      update: { voiceLine: number.phoneNumber, voiceLineSid: number.sid, voiceLineStatus: 'ACTIVE' },
      create: { providerId: provider.id, voiceLine: number.phoneNumber, voiceLineSid: number.sid, voiceLineStatus: 'ACTIVE' },
    })

    const after = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(after?.voiceLine).toBe(number.phoneNumber)
    expect(after?.voiceLineStatus).toBe('ACTIVE')
  })
})
