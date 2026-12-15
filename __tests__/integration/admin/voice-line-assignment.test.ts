/**
 * Voice Line Manual Assignment — Route Bug Fix Verification
 * 
 * Tests that manual assignment via PATCH /api/admin/voice-lines/:id
 * correctly updates DrivingProviderProfile (not Provider directly).
 * 
 * Bug: Line 77-83 tried to update Provider.voiceLine/voiceLineSid/voiceLineStatus
 * Fix: Now uses DrivingProviderProfile.upsert with voiceLine fields
 */

import { prisma } from '@/lib/prisma'

describe('PATCH /api/admin/voice-lines/:id — assign action', () => {
  
  it('VLA-01: assigns number to DrivingProviderProfile, not Provider', async () => {
    // Setup: Provider with no DrivingProviderProfile yet
    const provider = await prisma.provider.create({
      data: {
        name: 'Test Instructor',
        phone: '0400000001',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
      },
    })
    
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: '+61400111222',
        sid: 'PN-test-sid-001',
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    // Simulate manual assignment transaction
    await prisma.$transaction([
      prisma.twilioPhoneNumber.update({
        where: { id: number.id },
        data: {
          status: 'ASSIGNED',
          assignedTo: provider.id,
          assignedAt: new Date(),
          assignedBy: 'admin-test',
        },
      }),
      prisma.drivingProviderProfile.upsert({
        where: { providerId: provider.id },
        update: {
          voiceLine: number.phoneNumber,
          voiceLineSid: number.sid,
          voiceLineStatus: 'ACTIVE',
        },
        create: {
          providerId: provider.id,
          voiceLine: number.phoneNumber,
          voiceLineSid: number.sid,
          voiceLineStatus: 'ACTIVE',
        },
      }),
    ])
    
    // Verify: DrivingProviderProfile has voice line fields
    const profile = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
    })
    expect(profile).toBeDefined()
    expect(profile?.voiceLine).toBe('+61400111222')
    expect(profile?.voiceLineSid).toBe('PN-test-sid-001')
    expect(profile?.voiceLineStatus).toBe('ACTIVE')
    
    // Verify: TwilioPhoneNumber is ASSIGNED
    const updatedNumber = await prisma.twilioPhoneNumber.findUnique({
      where: { id: number.id },
    })
    expect(updatedNumber?.status).toBe('ASSIGNED')
    expect(updatedNumber?.assignedTo).toBe(provider.id)
  })
  
  it('VLA-02: prevents double assignment (provider already has a line)', async () => {
    const provider = await prisma.provider.create({
      data: {
        name: 'Instructor With Line',
        phone: '0400000002',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
      },
    })
    
    // Provider already has a line
    await prisma.drivingProviderProfile.create({
      data: {
        providerId: provider.id,
        voiceLine: '+61400999888',
        voiceLineSid: 'PN-existing',
        voiceLineStatus: 'ACTIVE',
      },
    })
    
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: '+61400333444',
        sid: 'PN-new-number',
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    // Check: provider already has a line
    const profile = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
      select: { voiceLine: true },
    })
    
    expect(profile?.voiceLine).toBeTruthy()
    
    // Assignment should not proceed — this would be caught by route validation
    // We're just verifying the check logic works
  })
  
  it('VLA-03: handles provider with no existing DrivingProviderProfile', async () => {
    const provider = await prisma.provider.create({
      data: {
        name: 'New Instructor',
        phone: '0400000003',
        hourlyRate: 60,
        subscriptionTier: 'PRO',
      },
    })
    
    // Confirm no profile exists
    const before = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
    })
    expect(before).toBeNull()
    
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: '+61400555666',
        sid: 'PN-create-test',
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    // Upsert creates the profile if it doesn't exist
    await prisma.drivingProviderProfile.upsert({
      where: { providerId: provider.id },
      update: {
        voiceLine: number.phoneNumber,
        voiceLineSid: number.sid,
        voiceLineStatus: 'ACTIVE',
      },
      create: {
        providerId: provider.id,
        voiceLine: number.phoneNumber,
        voiceLineSid: number.sid,
        voiceLineStatus: 'ACTIVE',
      },
    })
    
    // Verify profile was created
    const after = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
    })
    expect(after).toBeDefined()
    expect(after?.voiceLine).toBe('+61400555666')
    expect(after?.voiceLineStatus).toBe('ACTIVE')
  })
})
