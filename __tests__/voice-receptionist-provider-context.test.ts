import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  isPhoneSubscriptionEligible,
  resolvePhoneReceptionistProviderContext,
} from '@/lib/voice/receptionist-provider-context'

const mocks = vi.hoisted(() => ({
  lineFindUnique: vi.fn(),
  profileFindUnique: vi.fn(),
  businessFindUnique: vi.fn(),
  bookingFindUnique: vi.fn(),
  getVerificationToken: vi.fn(),
  resolveBusinessId: vi.fn(),
  requireActiveSubscription: vi.fn(),
  packagesGet: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    twilioPhoneNumber: { findUnique: mocks.lineFindUnique },
    drivingProviderProfile: { findUnique: mocks.profileFindUnique },
    business: { findUnique: mocks.businessFindUnique },
    booking: { findUnique: mocks.bookingFindUnique },
  },
}))
vi.mock('@/lib/branding/resolution', () => ({
  resolveBusinessId: mocks.resolveBusinessId,
}))
vi.mock('@/lib/middleware/subscriptionValidation', () => ({
  requireActiveSubscription: mocks.requireActiveSubscription,
}))
vi.mock('@/lib/otp/challenges', () => ({
  getPublicBookingVerificationToken: mocks.getVerificationToken,
}))
vi.mock('@/app/api/packages/route', () => ({ GET: mocks.packagesGet }))

const LINE = '+61412345678'
const PROVIDER_ID = 'provider-1'
const BUSINESS_ID = 'business-1'

function eligibleLine(overrides: Record<string, unknown> = {}) {
  return {
    phoneNumber: LINE,
    status: 'ASSIGNED',
    assignedTo: PROVIDER_ID,
    provider: {
      id: PROVIDER_ID,
      userId: 'user-1',
      name: 'Taylor Instructor',
      isActive: true,
      approvalStatus: 'APPROVED',
      subscriptionTier: 'PRO',
      subscriptionStatus: 'ACTIVE',
      trialEndsAt: null,
      businessModel: 'MARKETPLACE',
      paymentMode: 'MARKETPLACE',
      ...(overrides.provider as object ?? {}),
    },
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'provider')),
  }
}

function eligibleProfile(overrides: Record<string, unknown> = {}) {
  return { voiceLine: LINE, voiceLineStatus: 'ACTIVE', ...overrides }
}

function eligibleBusiness(overrides: Record<string, unknown> = {}) {
  return {
    id: BUSINESS_ID,
    name: 'Taylor Driving',
    timezone: 'Australia/Perth',
    templateSlug: 'driving',
    isActive: true,
    capabilities: { aiReceptionist: true, voiceLine: true },
    aiConfig: {
      businessDescription: 'Local driving lessons',
      openingHours: 'Mon-Fri 9am-5pm',
      greetingScript: 'Welcome',
      faq: [{ question: 'Where?', answer: 'Perth' }],
      allowedActions: ['book', 'reschedule', 'cancel', 'message'],
    },
    services: [{ name: 'Driving lesson', description: 'One-on-one', duration: 60, price: 80, aiCanBook: true }],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.lineFindUnique.mockResolvedValue(eligibleLine())
  mocks.profileFindUnique.mockResolvedValue(eligibleProfile())
  mocks.resolveBusinessId.mockResolvedValue(BUSINESS_ID)
  mocks.requireActiveSubscription.mockResolvedValue({ valid: true })
  mocks.businessFindUnique.mockResolvedValue(eligibleBusiness())
  mocks.packagesGet.mockImplementation(async (request: NextRequest) => {
    const providerId = new URL(request.url).searchParams.get('providerId')
    const providerName = providerId === 'provider-2' ? 'Jordan Instructor' : 'Taylor Instructor'
    return new Response(JSON.stringify({
      provider: { id: providerId, name: providerName, hourlyRate: providerId === 'provider-2' ? 95 : 80 },
      packages: [{ type: providerId === 'provider-2' ? 'PACKAGE_10' : 'PACKAGE_6', hours: 6, priceWithFee: providerId === 'provider-2' ? 855 : 456 }],
      testPackage: { available: false },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  mocks.bookingFindUnique.mockResolvedValue({
    id: 'booking-1',
    providerId: PROVIDER_ID,
    paymentToken: 'payment-token-1',
    customer: { userId: 'customer-user-1' },
  })
  mocks.getVerificationToken.mockResolvedValue({
    userId: 'customer-user-1',
    purpose: 'cancel',
    expiresAt: Date.now() + 60_000,
  })
})

describe('phone receptionist provider context', () => {
  it('rejects malformed E.164 values before querying the database', async () => {
    await expect(resolvePhoneReceptionistProviderContext('0412345678')).resolves.toBeNull()
    expect(mocks.lineFindUnique).not.toHaveBeenCalled()
  })

  it('rejects unknown inbound lines', async () => {
    mocks.lineFindUnique.mockResolvedValue(null)
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
    expect(mocks.profileFindUnique).not.toHaveBeenCalled()
  })

  it('rejects a line assigned to a different provider', async () => {
    mocks.lineFindUnique.mockResolvedValue(eligibleLine({ assignedTo: 'provider-2' }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
    expect(mocks.requireActiveSubscription).not.toHaveBeenCalled()
  })

  it('rejects a line that is not currently assigned', async () => {
    mocks.lineFindUnique.mockResolvedValue(eligibleLine({ status: 'AVAILABLE', assignedTo: null }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
  })

  it('rejects a missing or mismatched driving voice profile', async () => {
    mocks.profileFindUnique.mockResolvedValue(eligibleProfile({ voiceLine: '+61400000000' }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
    mocks.profileFindUnique.mockResolvedValue(eligibleProfile({ voiceLineStatus: 'SUSPENDED' }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
  })

  it('rejects inactive or unapproved providers', async () => {
    mocks.lineFindUnique.mockResolvedValue(eligibleLine({ provider: { isActive: false } }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
    mocks.lineFindUnique.mockResolvedValue(eligibleLine({ provider: { approvalStatus: 'PENDING' } }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
  })

  it('rejects providers without a current subscription or dedicated-line plan', async () => {
    mocks.requireActiveSubscription.mockResolvedValue({ valid: false })
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
    mocks.requireActiveSubscription.mockResolvedValue({ valid: true })
    mocks.lineFindUnique.mockResolvedValue(eligibleLine({ provider: { subscriptionTier: 'BASIC' } }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
  })

  it('applies explicit phone subscription eligibility including the documented SaaS exception', () => {
    const now = new Date('2026-12-16T00:00:00.000Z')
    expect(isPhoneSubscriptionEligible({ subscriptionStatus: 'ACTIVE' }, now)).toBe(true)
    expect(isPhoneSubscriptionEligible({
      subscriptionStatus: 'TRIAL',
      trialEndsAt: new Date('2026-12-17T00:00:00.000Z'),
    }, now)).toBe(true)
    expect(isPhoneSubscriptionEligible({
      subscriptionStatus: 'TRIAL',
      trialEndsAt: new Date('2026-12-15T00:00:00.000Z'),
    }, now)).toBe(false)
    expect(isPhoneSubscriptionEligible({ subscriptionStatus: 'TRIAL', trialEndsAt: null }, now)).toBe(false)
    expect(isPhoneSubscriptionEligible({ subscriptionStatus: 'CANCELLED' }, now)).toBe(false)
    expect(isPhoneSubscriptionEligible({
      businessModel: 'SAAS', paymentMode: 'DIRECT', subscriptionStatus: 'CANCELLED',
    }, now)).toBe(true)
  })

  it('requires both receptionist and dedicated voice-line entitlements', async () => {
    mocks.businessFindUnique.mockResolvedValue(eligibleBusiness({
      capabilities: { aiReceptionist: false, voiceLine: true },
    }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
    mocks.businessFindUnique.mockResolvedValue(eligibleBusiness({
      capabilities: { aiReceptionist: true, voiceLine: false },
    }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
  })

  it('rejects inactive or non-driving businesses', async () => {
    mocks.businessFindUnique.mockResolvedValue(eligibleBusiness({ isActive: false }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
    mocks.businessFindUnique.mockResolvedValue(eligibleBusiness({ templateSlug: 'beauty' }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
  })

  it('fails closed when the provider business has no receptionist configuration', async () => {
    mocks.businessFindUnique.mockResolvedValue(eligibleBusiness({ aiConfig: null }))
    await expect(resolvePhoneReceptionistProviderContext(LINE)).resolves.toBeNull()
  })

  it('resolves an eligible context from the assigned line and configured actions', async () => {
    const context = await resolvePhoneReceptionistProviderContext(LINE)

    expect(mocks.lineFindUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { phoneNumber: LINE },
    }))
    expect(context).toMatchObject({
      channel: 'phone',
      inboundNumber: LINE,
      providerId: PROVIDER_ID,
      providerUserId: 'user-1',
      providerName: 'Taylor Instructor',
      businessId: BUSINESS_ID,
      businessName: 'Taylor Driving',
      allowedActions: ['book', 'reschedule', 'cancel', 'message'],
      businessContext: {
        businessName: 'Taylor Driving',
        description: 'Local driving lessons',
        openingHours: 'Mon-Fri 9am-5pm',
        greeting: 'Welcome',
        faq: [{ question: 'Where?', answer: 'Perth' }],
        services: [{ name: 'Driving lesson', durationMinutes: 60, price: 80 }],
        packages: {
          provider: { name: 'Taylor Instructor', hourlyRate: 80 },
          packages: [{ type: 'PACKAGE_6', hours: 6, priceWithFee: 456 }],
          testPackage: { available: false },
        },
        allowedActions: ['book', 'reschedule', 'cancel', 'message'],
        availability: { timezone: 'Australia/Perth', openingHours: 'Mon-Fri 9am-5pm', requiresLiveLookup: true },
      },
    })
    expect(new URL(mocks.packagesGet.mock.calls[0][0].url).searchParams.get('providerId'))
      .toBe(PROVIDER_ID)
  })

  it('loads a distinct provider package set from the provider assigned to the trusted line', async () => {
    mocks.lineFindUnique.mockResolvedValue(eligibleLine({
      assignedTo: 'provider-2',
      provider: { id: 'provider-2', userId: 'user-2', name: 'Jordan Instructor' },
    }))
    mocks.profileFindUnique.mockResolvedValue(eligibleProfile())
    mocks.resolveBusinessId.mockResolvedValue('business-2')
    mocks.businessFindUnique.mockResolvedValue(eligibleBusiness({
      id: 'business-2',
      name: 'Jordan Driving',
      aiConfig: {
        businessDescription: 'Jordan provider context',
        openingHours: 'Tue-Sat 10am-6pm',
        greetingScript: 'Welcome to Jordan Driving',
        faq: [],
        allowedActions: ['book'],
      },
    }))

    const context = await resolvePhoneReceptionistProviderContext(LINE)

    expect(context).toMatchObject({
      providerId: 'provider-2',
      businessId: 'business-2',
      businessContext: {
        businessName: 'Jordan Driving',
        description: 'Jordan provider context',
        packages: {
          provider: { name: 'Jordan Instructor', hourlyRate: 95 },
          packages: [{ type: 'PACKAGE_10', hours: 6, priceWithFee: 855 }],
        },
      },
    })
    expect(new URL(mocks.packagesGet.mock.calls[0][0].url).searchParams.get('providerId'))
      .toBe('provider-2')
    expect(JSON.stringify(context.businessContext)).not.toContain('Taylor provider context')
  })
})

describe('GET /api/voice/instructors/lookup', () => {
  let getLookup: (request: NextRequest) => Promise<Response>
  let postAuthorize: (request: NextRequest) => Promise<Response>
  const previousKey = process.env.VOICE_SERVICE_API_KEY

  beforeAll(async () => {
    process.env.VOICE_SERVICE_API_KEY = 'test-internal-service-key'
    vi.resetModules()
    const route = await import('@/app/api/voice/instructors/lookup/route')
    getLookup = route.GET
    postAuthorize = route.POST
  })

  afterAll(() => {
    if (previousKey === undefined) delete process.env.VOICE_SERVICE_API_KEY
    else process.env.VOICE_SERVICE_API_KEY = previousKey
    vi.resetModules()
  })

  function request(url: string, withKey = true) {
    return new NextRequest(url, {
      headers: withKey ? { 'x-api-key': 'test-internal-service-key' } : {},
    })
  }

  function authorizationRequest(body: Record<string, unknown>, withKey = true) {
    return new NextRequest('http://localhost/api/voice/instructors/lookup', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(withKey ? { 'x-api-key': 'test-internal-service-key' } : {}),
      },
      body: JSON.stringify(body),
    })
  }

  it('requires the internal Railway service credential', async () => {
    const response = await getLookup(request('http://localhost/api/voice/instructors/lookup', false))
    expect(response.status).toBe(401)
  })

  it.each([
    'providerId=provider-attacker',
    'phone=' + encodeURIComponent(LINE),
    'calledNumber=' + encodeURIComponent(LINE) + '&providerId=provider-attacker',
  ])('rejects untrusted provider or phone query fields: %s', async query => {
    const response = await getLookup(request('http://localhost/api/voice/instructors/lookup?' + query))
    expect(response.status).toBe(400)
    expect(mocks.lineFindUnique).not.toHaveBeenCalled()
  })

  it('returns shared business information and permitted actions without provider identifiers', async () => {
    const response = await getLookup(request(
      'http://localhost/api/voice/instructors/lookup?calledNumber=' + encodeURIComponent(LINE),
    ))
    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    expect(body).toMatchObject({
      providerName: 'Taylor Instructor',
      businessName: 'Taylor Driving',
      allowedActions: ['book', 'reschedule', 'cancel', 'message'],
      businessContext: {
        businessName: 'Taylor Driving',
        description: 'Local driving lessons',
        openingHours: 'Mon-Fri 9am-5pm',
        greeting: 'Welcome',
        allowedActions: ['book', 'reschedule', 'cancel', 'message'],
        services: [{ name: 'Driving lesson', durationMinutes: 60, price: 80, canBook: true }],
        availability: { timezone: 'Australia/Perth', requiresLiveLookup: true },
      },
    })
    expect(JSON.stringify(body)).not.toContain(PROVIDER_ID)
    expect(body).not.toHaveProperty('providerId')
    expect(body).not.toHaveProperty('businessId')
    expect(body).not.toHaveProperty('providerUserId')
  })

  it('requires the service credential and rejects model-supplied provider identity', async () => {
    const unauthorized = await postAuthorize(authorizationRequest({ calledNumber: LINE, action: 'book' }, false))
    expect(unauthorized.status).toBe(401)
    const injected = await postAuthorize(authorizationRequest({
      calledNumber: LINE,
      action: 'book',
      providerId: 'provider-attacker',
    }))
    expect(injected.status).toBe(400)
    expect(mocks.lineFindUnique).not.toHaveBeenCalled()
  })

  it('rejects disabled actions and cross-provider booking IDs', async () => {
    mocks.businessFindUnique.mockResolvedValue(eligibleBusiness({
      aiConfig: { allowedActions: ['book'] },
    }))
    const disabled = await postAuthorize(authorizationRequest({ calledNumber: LINE, action: 'cancel' }))
    expect(disabled.status).toBe(403)

    mocks.businessFindUnique.mockResolvedValue(eligibleBusiness())
    mocks.bookingFindUnique.mockResolvedValue({
      id: 'booking-2', providerId: 'provider-2', paymentToken: null,
      customer: { userId: 'customer-user-1' },
    })
    const crossProvider = await postAuthorize(authorizationRequest({
      calledNumber: LINE,
      action: 'cancel',
      bookingId: 'booking-2',
      verificationToken: 'cancel.' + 'a'.repeat(64),
      requireVerification: true,
    }))
    expect(crossProvider.status).toBe(404)
    expect(mocks.getVerificationToken).not.toHaveBeenCalled()

    const crossProviderReschedule = await postAuthorize(authorizationRequest({
      calledNumber: LINE,
      action: 'reschedule',
      bookingId: 'booking-2',
      verificationToken: 'reschedule.' + 'd'.repeat(64),
      requireVerification: true,
    }))
    expect(crossProviderReschedule.status).toBe(404)
    expect(mocks.getVerificationToken).not.toHaveBeenCalled()
  })

  it('requires a live purpose-matched token belonging to the booking owner', async () => {
    mocks.getVerificationToken.mockResolvedValueOnce(null)
    const invalid = await postAuthorize(authorizationRequest({
      calledNumber: LINE, action: 'cancel', bookingId: 'booking-1',
      verificationToken: 'cancel.' + 'a'.repeat(64), requireVerification: true,
    }))
    expect(invalid.status).toBe(403)

    mocks.getVerificationToken.mockResolvedValueOnce({
      userId: 'different-customer', purpose: 'cancel', expiresAt: Date.now() + 60_000,
    })
    const mismatched = await postAuthorize(authorizationRequest({
      calledNumber: LINE, action: 'cancel', bookingId: 'booking-1',
      verificationToken: 'cancel.' + 'b'.repeat(64), requireVerification: true,
    }))
    expect(mismatched.status).toBe(403)

    mocks.getVerificationToken.mockResolvedValueOnce({
      userId: 'customer-user-1', purpose: 'reschedule', expiresAt: Date.now() + 60_000,
    })
    const wrongPurpose = await postAuthorize(authorizationRequest({
      calledNumber: LINE, action: 'cancel', bookingId: 'booking-1',
      verificationToken: 'reschedule.' + 'c'.repeat(64), requireVerification: true,
    }))
    expect(wrongPurpose.status).toBe(403)
  })

  it('returns the provider identity only to the authenticated service after authorization', async () => {
    const response = await postAuthorize(authorizationRequest({
      calledNumber: LINE,
      action: 'cancel',
      bookingId: 'booking-1',
      verificationToken: 'cancel.' + 'a'.repeat(64),
      requireVerification: true,
    }))
    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    expect(body).toMatchObject({ providerId: PROVIDER_ID, businessId: BUSINESS_ID })
    expect(body).not.toHaveProperty('providerUserId')
  })
})
