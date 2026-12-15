/**
 * Voice Line Assignment — Concurrency Tests
 *
 * Verifies that the serializable transaction in assignSpecificVoiceLine()
 * prevents race conditions:
 * - Two admins assigning same number to different providers: exactly one succeeds
 * - Two admins assigning two numbers to the same provider: exactly one succeeds
 *
 * All rows keyed off prefix P. afterAll deletes all by prefix.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assignSpecificVoiceLine } from '@/lib/services/voice-line-service'

const P = `vlcon_${Date.now()}`

describe('Voice Line Assignment — Concurrency Safety', () => {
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

  it('VLCON-01: same number, two providers — exactly one succeeds', async () => {
    const bizA = await prisma.business.create({
      data: { id: `${P}_biz_A1`, name: `${P} Biz A1`, supportEmail: `${P}A1@test.com` },
    })
    const bizB = await prisma.business.create({
      data: { id: `${P}_biz_B1`, name: `${P} Biz B1`, supportEmail: `${P}B1@test.com` },
    })
    const pA = await prisma.provider.create({
      data: { id: `${P}_pA1`, name: `${P} A1`, phone: '0400501001', hourlyRate: 60, subscriptionTier: 'PRO', approvalStatus: 'APPROVED', businessId: bizA.id, industry: 'driving' },
    })
    const pB = await prisma.provider.create({
      data: { id: `${P}_pB1`, name: `${P} B1`, phone: '0400501002', hourlyRate: 60, subscriptionTier: 'PRO', approvalStatus: 'APPROVED', businessId: bizB.id, industry: 'driving' },
    })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400501001', sid: `${P}_n1`, areaCode: '04', status: 'AVAILABLE' },
    })

    const results = await Promise.allSettled([
      assignSpecificVoiceLine(number.id, pA.id, { adminUserId: 'admin-1' }),
      assignSpecificVoiceLine(number.id, pB.id, { adminUserId: 'admin-2' }),
    ])

    // Exactly one must succeed
    const successes = results.filter(r => r.status === 'fulfilled')
    const failures  = results.filter(r => r.status === 'rejected')
    expect(successes.length).toBe(1)
    expect(failures.length).toBe(1)

    // Number is ASSIGNED to exactly one provider
    const finalNum = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(finalNum?.status).toBe('ASSIGNED')
    expect([pA.id, pB.id]).toContain(finalNum?.assignedTo)

    // Exactly one DrivingProviderProfile holds this number
    const profilesWithNum = await prisma.drivingProviderProfile.findMany({
      where: { voiceLine: number.phoneNumber },
    })
    expect(profilesWithNum.length).toBe(1)
  })

  it('VLCON-02: same provider, two numbers — exactly one succeeds', async () => {
    const biz = await prisma.business.create({
      data: { id: `${P}_biz_P2`, name: `${P} Biz P2`, supportEmail: `${P}P2@test.com` },
    })
    const provider = await prisma.provider.create({
      data: { id: `${P}_p2`, name: `${P} P2`, phone: '0400502001', hourlyRate: 60, subscriptionTier: 'PRO', approvalStatus: 'APPROVED', businessId: biz.id, industry: 'driving' },
    })
    const n1 = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400502001', sid: `${P}_n2a`, areaCode: '04', status: 'AVAILABLE' },
    })
    const n2 = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400502002', sid: `${P}_n2b`, areaCode: '04', status: 'AVAILABLE' },
    })

    const results = await Promise.allSettled([
      assignSpecificVoiceLine(n1.id, provider.id, { adminUserId: 'admin-1' }),
      assignSpecificVoiceLine(n2.id, provider.id, { adminUserId: 'admin-2' }),
    ])

    // Exactly one must succeed
    expect(results.filter(r => r.status === 'fulfilled').length).toBe(1)
    expect(results.filter(r => r.status === 'rejected').length).toBe(1)

    // Provider has exactly one number
    const profile = await prisma.drivingProviderProfile.findUnique({ where: { providerId: provider.id } })
    expect(profile?.voiceLine).toBeDefined()
    expect([n1.phoneNumber, n2.phoneNumber]).toContain(profile?.voiceLine)

    // No orphaned ASSIGNED records for this provider
    const assigned = await prisma.twilioPhoneNumber.findMany({
      where: { assignedTo: provider.id, status: 'ASSIGNED' },
    })
    expect(assigned.length).toBe(1)
  })

  it('VLCON-03: rejected transaction leaves DB in consistent state', async () => {
    const bizA = await prisma.business.create({
      data: { id: `${P}_biz_A3`, name: `${P} Biz A3`, supportEmail: `${P}A3@test.com` },
    })
    const bizB = await prisma.business.create({
      data: { id: `${P}_biz_B3`, name: `${P} Biz B3`, supportEmail: `${P}B3@test.com` },
    })
    const pA = await prisma.provider.create({
      data: { id: `${P}_pA3`, name: `${P} A3`, phone: '0400503001', hourlyRate: 60, subscriptionTier: 'PRO', approvalStatus: 'APPROVED', businessId: bizA.id, industry: 'driving' },
    })
    const pB = await prisma.provider.create({
      data: { id: `${P}_pB3`, name: `${P} B3`, phone: '0400503002', hourlyRate: 60, subscriptionTier: 'PRO', approvalStatus: 'APPROVED', businessId: bizB.id, industry: 'driving' },
    })
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400503001', sid: `${P}_n3`, areaCode: '04', status: 'AVAILABLE' },
    })

    const results = await Promise.allSettled([
      assignSpecificVoiceLine(number.id, pA.id, { adminUserId: 'admin-1' }),
      assignSpecificVoiceLine(number.id, pB.id, { adminUserId: 'admin-2' }),
    ])

    const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult | undefined
    if (failed) {
      // Error must be a recognized failure mode — not a silent data corruption
      expect(failed.reason?.message).toMatch(
        /already|ASSIGNED|not found|conflict|deadlock|Transaction failed|serialize/i
      )
    }

    // The winning provider's profile must be consistent with the number record
    const finalNum = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    if (finalNum?.status === 'ASSIGNED' && finalNum.assignedTo) {
      const profile = await prisma.drivingProviderProfile.findUnique({
        where: { providerId: finalNum.assignedTo },
      })
      // Profile must exist and reference the same phone number
      expect(profile?.voiceLine).toBe(finalNum.phoneNumber)
      expect(profile?.voiceLineStatus).toBe('ACTIVE')
    }

    // The losing provider must not have a profile with this number
    const otherProviderId = finalNum?.assignedTo === pA.id ? pB.id : pA.id
    const loserProfile = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: otherProviderId },
    })
    expect(loserProfile?.voiceLine ?? null).not.toBe(number.phoneNumber)
  })
})
