import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  subscription: vi.fn(),
  businessContext: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/middleware/subscriptionValidation', () => ({
  requireActiveSubscription: (...args: unknown[]) => mocks.subscription(...args),
}))
vi.mock('@/lib/services/voice-line-service', () => ({ isDedicatedLineTier: () => true }))
vi.mock('@/lib/voice/receptionist-business-context', () => ({
  resolveReceptionistBusinessContext: (...args: unknown[]) => mocks.businessContext(...args),
}))

import { resolvePhoneReceptionistProviderContext } from '../receptionist-provider-context'

const inboundNumber = '+61400000000'
const line = {
  phoneNumber: inboundNumber,
  status: 'ASSIGNED',
  assignedTo: 'provider-1',
  provider: {
    id: 'provider-1', userId: 'provider-user-1', name: 'Northside Driving',
    isActive: true, approvalStatus: 'APPROVED', subscriptionTier: 'PRO',
    subscriptionStatus: 'ACTIVE', trialEndsAt: null, businessModel: 'STANDARD', paymentMode: null,
  },
}

function database(options: { assignedLine?: any; profile?: any } = {}) {
  return {
    twilioPhoneNumber: { findUnique: vi.fn().mockResolvedValue(options.assignedLine ?? line) },
    drivingProviderProfile: { findUnique: vi.fn().mockResolvedValue(options.profile ?? {
      voiceLine: inboundNumber, voiceLineStatus: 'ACTIVE',
    }) },
  }
}

describe('trusted inbound phone provider resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.subscription.mockResolvedValue({ valid: true })
    mocks.businessContext.mockResolvedValue({
      businessId: 'business-1', templateSlug: 'driving', voiceLineEnabled: true,
      receptionistContext: { businessName: 'Northside Driving', allowedActions: ['book', 'cancel'] },
    })
  })

  it('resolves provider identity from the assigned inbound number', async () => {
    const db = database()
    const result = await resolvePhoneReceptionistProviderContext(inboundNumber, db)

    expect(result).toMatchObject({
      channel: 'phone', inboundNumber, providerId: 'provider-1',
      providerUserId: 'provider-user-1', businessId: 'business-1',
      allowedActions: ['book', 'cancel'],
    })
    expect(db.twilioPhoneNumber.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { phoneNumber: inboundNumber },
    }))
    expect(mocks.businessContext).toHaveBeenCalledWith('provider-1', db)
  })

  it('fails closed for a released or unassigned inventory line', async () => {
    const db = database({ assignedLine: { ...line, status: 'AVAILABLE', assignedTo: null } })
    await expect(resolvePhoneReceptionistProviderContext(inboundNumber, db)).resolves.toBeNull()
    expect(db.drivingProviderProfile.findUnique).not.toHaveBeenCalled()
  })

  it('fails closed when the legacy provider-profile projection disagrees with inventory', async () => {
    const db = database({ profile: { voiceLine: '+61411111111', voiceLineStatus: 'ACTIVE' } })
    await expect(resolvePhoneReceptionistProviderContext(inboundNumber, db)).resolves.toBeNull()
    expect(mocks.businessContext).not.toHaveBeenCalled()
  })

  it('fails closed when the account becomes inactive', async () => {
    const db = database({ assignedLine: {
      ...line, provider: { ...line.provider, isActive: false },
    } })
    await expect(resolvePhoneReceptionistProviderContext(inboundNumber, db)).resolves.toBeNull()
  })
})
