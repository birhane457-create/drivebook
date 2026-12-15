/**
 * Voice Line Assignment — Concurrency Tests
 *
 * Tests that serializable transaction isolation prevents race conditions:
 * - Two admins assigning same number to different providers
 * - Two admins assigning different numbers to same provider
 *
 * Uses Promise.all to simulate concurrent operations.
 */

import { prisma } from '@/lib/prisma'
import { assignSpecificVoiceLine } from '@/lib/services/voice-line-service'

const testSuffix = () => `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`

describe('Voice Line Assignment — Concurrency Safety', () => {
  
  it('VLCON-01: prevents two providers from getting the same number', async () => {
    const suffix = testSuffix()
    
    // Create two providers
    const provider1 = await prisma.provider.create({
      data: {
        name: `Provider VLCON01-A ${suffix}`,
        phone: `04001${suffix.slice(-5, -3)}01`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    const provider2 = await prisma.provider.create({
      data: {
        name: `Provider VLCON01-B ${suffix}`,
        phone: `04001${suffix.slice(-5, -3)}02`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    // Create one available number
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+6140044${suffix.slice(-4)}`,
        sid: `PN-vlcon01-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    // Attempt simultaneous assignment of same number to both providers
    const results = await Promise.allSettled([
      assignSpecificVoiceLine(number.id, provider1.id, { adminUserId: 'admin-1' }),
      assignSpecificVoiceLine(number.id, provider2.id, { adminUserId: 'admin-2' }),
    ])
    
    // One should succeed, one should fail
    const successes = results.filter(r => r.status === 'fulfilled')
    const failures = results.filter(r => r.status === 'rejected')
    
    expect(successes.length).toBe(1)
    expect(failures.length).toBe(1)
    
    // Verify only one provider got the number
    const updatedNumber = await prisma.twilioPhoneNumber.findUnique({
      where: { id: number.id },
    })
    expect(updatedNumber?.status).toBe('ASSIGNED')
    expect([provider1.id, provider2.id]).toContain(updatedNumber?.assignedTo)
    
    // Verify only one profile has the number
    const profile1 = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider1.id },
    })
    const profile2 = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider2.id },
    })
    
    const profilesWithNumber = [profile1, profile2].filter(p => p?.voiceLine === number.phoneNumber)
    expect(profilesWithNumber.length).toBe(1)
  })
  
  it('VLCON-02: prevents one provider from getting two numbers', async () => {
    const suffix = testSuffix()
    
    // Create one provider
    const provider = await prisma.provider.create({
      data: {
        name: `Provider VLCON02 ${suffix}`,
        phone: `04001${suffix.slice(-5)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    // Create two available numbers
    const number1 = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+6140044${suffix.slice(-5, -1)}1`,
        sid: `PN-vlcon02-a-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    const number2 = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+6140044${suffix.slice(-5, -1)}2`,
        sid: `PN-vlcon02-b-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    // Attempt simultaneous assignment of both numbers to same provider
    const results = await Promise.allSettled([
      assignSpecificVoiceLine(number1.id, provider.id, { adminUserId: 'admin-1' }),
      assignSpecificVoiceLine(number2.id, provider.id, { adminUserId: 'admin-2' }),
    ])
    
    // One should succeed, one should fail (provider already has a line)
    const successes = results.filter(r => r.status === 'fulfilled')
    const failures = results.filter(r => r.status === 'rejected')
    
    expect(successes.length).toBe(1)
    expect(failures.length).toBe(1)
    
    // Verify provider only has one number
    const profile = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
    })
    expect(profile?.voiceLine).toBeDefined()
    expect([number1.phoneNumber, number2.phoneNumber]).toContain(profile?.voiceLine)
    
    // Verify only one number is assigned to this provider
    const assignedNumbers = await prisma.twilioPhoneNumber.findMany({
      where: { assignedTo: provider.id, status: 'ASSIGNED' },
    })
    expect(assignedNumbers.length).toBe(1)
  })
  
  it('VLCON-03: handles Prisma serialization conflict gracefully', async () => {
    const suffix = testSuffix()
    
    const provider1 = await prisma.provider.create({
      data: {
        name: `Provider VLCON03-A ${suffix}`,
        phone: `04001${suffix.slice(-5, -3)}01`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    const provider2 = await prisma.provider.create({
      data: {
        name: `Provider VLCON03-B ${suffix}`,
        phone: `04001${suffix.slice(-5, -3)}02`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+6140044${suffix.slice(-4)}`,
        sid: `PN-vlcon03-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    // Concurrent assignment attempts
    const results = await Promise.allSettled([
      assignSpecificVoiceLine(number.id, provider1.id, { adminUserId: 'admin-1' }),
      assignSpecificVoiceLine(number.id, provider2.id, { adminUserId: 'admin-2' }),
    ])
    
    // The failed one should have a meaningful error message
    const failed = results.find(r => r.status === 'rejected') as PromiseRejectedResult | undefined
    if (failed) {
      expect(failed.reason).toBeDefined()
      // Could be: serialization conflict, already assigned, or provider not found
      expect(failed.reason.message).toMatch(/already|ASSIGNED|not found|conflict|deadlock|Transaction failed/i)
    }
    
    // Database should be in a consistent state (no partial writes)
    const finalNumber = await prisma.twilioPhoneNumber.findUnique({
      where: { id: number.id },
    })
    
    if (finalNumber?.status === 'ASSIGNED' && finalNumber.assignedTo) {
      // If assigned, the profile must exist
      const profile = await prisma.drivingProviderProfile.findUnique({
        where: { providerId: finalNumber.assignedTo },
      })
      expect(profile?.voiceLine).toBe(finalNumber.phoneNumber)
      expect(profile?.voiceLineStatus).toBe('ACTIVE')
    }
  })
})
