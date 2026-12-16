/**
 * Voice Line Assignment — Concurrency Tests
 *
 * Verifies the serializable transaction in assignSpecificVoiceLine() prevents:
 * - Same number to two providers: exactly one succeeds
 * - Two numbers to the same provider: exactly one succeeds
 * - Losing transaction leaves ProviderVoiceLine and pool consistent
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { prisma } from '@/lib/prisma'
import { assignSpecificVoiceLine } from '@/lib/services/voice-line-service'

const P = `vlcon_${Date.now()}`

async function makeProvider(suffix: string) {
  const biz = await prisma.business.create({
    data: { id: `${P}_biz_${suffix}`, name: `${P} Biz ${suffix}`, supportEmail: `${P}${suffix}@test.com` },
  })
  return prisma.provider.create({
    data: {
      id: `${P}_p${suffix}`,
      name: `${P} ${suffix}`,
      phone: `04005${suffix.padStart(4, '0')}`,
      hourlyRate: 60,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      businessId: biz.id,
      industry: 'driving',
    },
  })
}

describe('Voice Line Assignment — Concurrency Safety', () => {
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

  it('VLCON-01: same number, two providers — exactly one succeeds', async () => {
    const pA = await makeProvider('A1')
    const pB = await makeProvider('B1')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400501001', sid: `${P}_n1`, areaCode: '04', status: 'AVAILABLE' },
    })

    const results = await Promise.allSettled([
      assignSpecificVoiceLine(number.id, pA.id, { adminUserId: 'admin-1' }),
      assignSpecificVoiceLine(number.id, pB.id, { adminUserId: 'admin-2' }),
    ])

    expect(results.filter(r => r.status === 'fulfilled').length).toBe(1)
    expect(results.filter(r => r.status === 'rejected').length).toBe(1)

    const finalNum = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    expect(finalNum?.status).toBe('ASSIGNED')
    expect([pA.id, pB.id]).toContain(finalNum?.assignedTo)

    // Exactly one ProviderVoiceLine row references this number
    const rows = await prisma.providerVoiceLine.findMany({ where: { phoneNumber: number.phoneNumber } })
    expect(rows.length).toBe(1)
  })

  it('VLCON-02: same provider, two numbers — exactly one succeeds', async () => {
    const provider = await makeProvider('P2')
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

    expect(results.filter(r => r.status === 'fulfilled').length).toBe(1)
    expect(results.filter(r => r.status === 'rejected').length).toBe(1)

    const pvl = await prisma.providerVoiceLine.findUnique({ where: { providerId: provider.id } })
    expect(pvl?.phoneNumber).toBeDefined()
    expect([n1.phoneNumber, n2.phoneNumber]).toContain(pvl?.phoneNumber)

    const assigned = await prisma.twilioPhoneNumber.findMany({
      where: { assignedTo: provider.id, status: 'ASSIGNED' },
    })
    expect(assigned.length).toBe(1)
  })

  it('VLCON-03: rejected transaction leaves DB consistent', async () => {
    const pA = await makeProvider('A3')
    const pB = await makeProvider('B3')
    const number = await prisma.twilioPhoneNumber.create({
      data: { phoneNumber: '+61400503001', sid: `${P}_n3`, areaCode: '04', status: 'AVAILABLE' },
    })

    const results = await Promise.allSettled([
      assignSpecificVoiceLine(number.id, pA.id, { adminUserId: 'admin-1' }),
      assignSpecificVoiceLine(number.id, pB.id, { adminUserId: 'admin-2' }),
    ])

    const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult | undefined
    if (failed) {
      expect(failed.reason?.message).toMatch(
        /already|ASSIGNED|not found|conflict|deadlock|Transaction failed|serialize|quarantined/i
      )
    }

    const finalNum = await prisma.twilioPhoneNumber.findUnique({ where: { id: number.id } })
    if (finalNum?.status === 'ASSIGNED' && finalNum.assignedTo) {
      const winner = await prisma.providerVoiceLine.findUnique({
        where: { providerId: finalNum.assignedTo },
      })
      expect(winner?.phoneNumber).toBe(finalNum.phoneNumber)
      expect(winner?.voiceLineStatus).toBe('ACTIVE')
    }

    const otherProviderId = finalNum?.assignedTo === pA.id ? pB.id : pA.id
    const loser = await prisma.providerVoiceLine.findUnique({ where: { providerId: otherProviderId } })
    expect(loser?.phoneNumber ?? null).not.toBe(number.phoneNumber)
  })
})
