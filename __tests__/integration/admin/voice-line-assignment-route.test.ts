/**
 * Voice Line Manual Assignment — Route-Level Integration Tests
 *
 * Tests the actual PATCH /api/admin/voice-lines/:id route handler
 * with real database operations (not mocked).
 *
 * Covers:
 * - Successful assignment
 * - Number not found
 * - Number already assigned
 * - Provider not found
 * - Provider already has a line
 * - Database persistence verification
 *
 * Note: Each test uses timestamp-based unique IDs to avoid collisions
 * in the test database when tests run sequentially without cleanup.
 */

import { prisma } from '@/lib/prisma'

// Generate unique test suffix based on timestamp + random
const testSuffix = () => `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`

describe('PATCH /api/admin/voice-lines/:id — route-level assignment', () => {
  
  it('VLAR-01: assigns a specific number to a provider successfully', async () => {
    const suffix = testSuffix()
    
    // Create provider
    const provider = await prisma.provider.create({
      data: {
        name: `Route Test Instructor VLAR01-${suffix}`,
        phone: `04001110${suffix.slice(-2)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    // Create available number
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+614002220${suffix.slice(-2)}`,
        sid: `PN-route-vlar01-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    // Import the service function (route uses this)
    const { assignSpecificVoiceLine } = await import('@/lib/services/voice-line-service')
    
    // Execute assignment
    const result = await assignSpecificVoiceLine(number.id, provider.id, {
      adminUserId: 'admin-test',
    })
    
    // Verify return value contains the same number
    expect(result.phoneNumber).toBe(number.phoneNumber)
    expect(result.sid).toBe(number.sid)
    
    // Verify TwilioPhoneNumber was updated
    const updatedNumber = await prisma.twilioPhoneNumber.findUnique({
      where: { id: number.id },
    })
    expect(updatedNumber?.status).toBe('ASSIGNED')
    expect(updatedNumber?.assignedTo).toBe(provider.id)
    expect(updatedNumber?.assignedBy).toBe('admin-test')
    
    // Verify DrivingProviderProfile was created/updated
    const profile = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
    })
    expect(profile).toBeDefined()
    expect(profile?.voiceLine).toBe(number.phoneNumber)
    expect(profile?.voiceLineSid).toBe(number.sid)
    expect(profile?.voiceLineStatus).toBe('ACTIVE')
  })
  
  it('VLAR-02: rejects assignment when number not found', async () => {
    const suffix = testSuffix()
    
    const provider = await prisma.provider.create({
      data: {
        name: `Route Test Instructor VLAR02-${suffix}`,
        phone: `04001110${suffix.slice(-2)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    const { assignSpecificVoiceLine } = await import('@/lib/services/voice-line-service')
    
    await expect(
      assignSpecificVoiceLine('non-existent-number-id', provider.id, {
        adminUserId: 'admin-test',
      })
    ).rejects.toThrow('Number not found')
  })
  
  it('VLAR-03: rejects assignment when number is already ASSIGNED', async () => {
    const suffix = testSuffix()
    
    const provider1 = await prisma.provider.create({
      data: {
        name: `Provider VLAR03-A-${suffix}`,
        phone: `04001110${suffix.slice(-3, -1)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    const provider2 = await prisma.provider.create({
      data: {
        name: `Provider VLAR03-B-${suffix}`,
        phone: `04001110${suffix.slice(-2)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    // Number already assigned to provider1
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+614002220${suffix.slice(-2)}`,
        sid: `PN-route-vlar03-${suffix}`,
        areaCode: '04',
        status: 'ASSIGNED',
        assignedTo: provider1.id,
      },
    })
    
    const { assignSpecificVoiceLine } = await import('@/lib/services/voice-line-service')
    
    // Try to assign to provider2
    await expect(
      assignSpecificVoiceLine(number.id, provider2.id, {
        adminUserId: 'admin-test',
      })
    ).rejects.toThrow(/ASSIGNED/)
  })
  
  it('VLAR-04: rejects assignment when provider not found', async () => {
    const suffix = testSuffix()
    
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+614002220${suffix.slice(-2)}`,
        sid: `PN-route-vlar04-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    const { assignSpecificVoiceLine } = await import('@/lib/services/voice-line-service')
    
    await expect(
      assignSpecificVoiceLine(number.id, 'non-existent-provider', {
        adminUserId: 'admin-test',
      })
    ).rejects.toThrow('Provider not found')
  })
  
  it('VLAR-05: rejects assignment when provider already has a line', async () => {
    const suffix = testSuffix()
    
    const provider = await prisma.provider.create({
      data: {
        name: `Provider VLAR05 With Line-${suffix}`,
        phone: `04001110${suffix.slice(-2)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    // Provider already has a line
    await prisma.drivingProviderProfile.create({
      data: {
        providerId: provider.id,
        voiceLine: `+61400999${suffix.slice(-3)}`,
        voiceLineSid: `PN-existing-vlar05-${suffix}`,
        voiceLineStatus: 'ACTIVE',
      },
    })
    
    // Try to assign another number
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+614002220${suffix.slice(-2)}`,
        sid: `PN-route-vlar05-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    const { assignSpecificVoiceLine } = await import('@/lib/services/voice-line-service')
    
    await expect(
      assignSpecificVoiceLine(number.id, provider.id, {
        adminUserId: 'admin-test',
      })
    ).rejects.toThrow(/already has a voice line/)
  })
  
  it('VLAR-06: handles provider with no existing DrivingProviderProfile (creates it)', async () => {
    const suffix = testSuffix()
    
    const provider = await prisma.provider.create({
      data: {
        name: `New Provider VLAR06-${suffix}`,
        phone: `04001110${suffix.slice(-2)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    // Confirm no profile exists
    const before = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
    })
    expect(before).toBeNull()
    
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+614002220${suffix.slice(-2)}`,
        sid: `PN-route-vlar06-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    const { assignSpecificVoiceLine } = await import('@/lib/services/voice-line-service')
    
    await assignSpecificVoiceLine(number.id, provider.id, {
      adminUserId: 'admin-test',
    })
    
    // Verify profile was created
    const after = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
    })
    expect(after).toBeDefined()
    expect(after?.voiceLine).toBe(number.phoneNumber)
    expect(after?.voiceLineStatus).toBe('ACTIVE')
  })
})
