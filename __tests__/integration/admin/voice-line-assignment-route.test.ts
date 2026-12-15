/**
 * Voice Line Assignment Route — Integration Tests
 *
 * Tests the assignSpecificVoiceLine() service (which the PATCH route delegates to),
 * verifying business rules, DB persistence, and error paths against a real database.
 *
 * All test data keyed off prefix P. afterAll deletes all rows by prefix.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assignSpecificVoiceLine } from '@/lib/services/voice-line-service'

const P = `vlar_${Date.now()}`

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
  })

  it('VLAR-01: assigns a specific number, verifies both DB records', async () => {
    const provider = await prisma.provider.create({
      data: { id: `${P}_p01`, name: `${P} 01`, phone: '0400101001', hourlyRate: 60, subscriptionTier: 'PRO', industry: 'driving' },
    })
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
    const provider = await prisma.provider.create({
      data: { id: `${P}_p02`, name: `${P} 02`, phone: '0400101002', hourlyRate: 60, subscriptionTier: 'PRO', industry: 'driving' },
    })
    await expect(
      assignSpecificVoiceLine('non-existent-id', provider.id, { adminUserId: 'admin-test' })
    ).rejects.toThrow('Number not found')
  })

  it('VLAR-03: rejects when number is already ASSIGNED', async () => {
    const pA = await prisma.provider.create({
      data: { id: `${P}_p03a`, name: `${P} 03a`, phone: '0400101003', hourlyRate: 60, subscriptionTier: 'PRO', industry: 'driving' },
    })
    const pB = await prisma.provider.create({
      data: { id: `${P}_p03b`, name: `${P} 03b`, phone: '0400101004', hourlyRate: 60, subscriptionTier: 'PRO', industry: 'driving' },
    })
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
    const provider = await prisma.provider.create({
      data: { id: `${P}_p05`, name: `${P} 05`, phone: '0400101005', hourlyRate: 60, subscriptionTier: 'PRO', industry: 'driving' },
    })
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
    const provider = await prisma.provider.create({
      data: { id: `${P}_p06`, name: `${P} 06`, phone: '0400101006', hourlyRate: 60, subscriptionTier: 'PRO', industry: 'driving' },
    })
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
})
