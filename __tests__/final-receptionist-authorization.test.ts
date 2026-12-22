import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  resolveBusinessId: vi.fn(),
  requireActiveSubscription: vi.fn(),
  packagesGet: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/branding/resolution', () => ({ resolveBusinessId: mocks.resolveBusinessId }))
vi.mock('@/lib/middleware/subscriptionValidation', () => ({
  requireActiveSubscription: mocks.requireActiveSubscription,
}))
vi.mock('@/lib/services/voice-line-service', () => ({
  isDedicatedLineTier: (tier: string) => ['PRO', 'STUDIO', 'PREMIUM'].includes(tier),
}))
vi.mock('@/app/api/packages/route', () => ({ GET: mocks.packagesGet }))

import {
  attachBrowserReceptionistIdentity,
  authorizeFinalReceptionistAction,
  authorizeFinalReceptionistProvider,
} from '@/lib/voice/final-receptionist-authorization'

const LINE = '+61412345678'
const API_KEY = 'r4-internal-test-key'
const PROVIDER_ID = 'provider-1'
const USER_ID = 'provider-user-1'
const BUSINESS_ID = 'business-1'
const originalApiKey = process.env.VOICE_SERVICE_API_KEY

function makeFixture() {
  const providers = new Map<string, any>([
    [PROVIDER_ID, {
      id: PROVIDER_ID,
      userId: USER_ID,
      name: 'Provider One',
      businessId: BUSINESS_ID,
      isActive: true,
      approvalStatus: 'APPROVED',
      subscriptionTier: 'PRO',
      subscriptionStatus: 'ACTIVE',
      trialEndsAt: null,
      businessModel: 'MARKETPLACE',
      paymentMode: 'MARKETPLACE',
    }],
    ['provider-2', {
      id: 'provider-2',
      userId: 'provider-user-2',
      name: 'Provider Two',
      businessId: 'business-2',
      isActive: true,
      approvalStatus: 'APPROVED',
      subscriptionTier: 'PRO',
      subscriptionStatus: 'ACTIVE',
      trialEndsAt: null,
      businessModel: 'MARKETPLACE',
      paymentMode: 'MARKETPLACE',
    }],
  ])
  const businesses = new Map<string, any>([
    [BUSINESS_ID, {
      id: BUSINESS_ID,
      isActive: true,
      templateSlug: 'driving',
      capabilities: { aiReceptionist: true, voiceLine: true },
      aiConfig: { allowedActions: ['book', 'cancel', 'reschedule', 'message'] },
    }],
    ['business-2', {
      id: 'business-2',
      isActive: true,
      templateSlug: 'driving',
      capabilities: { aiReceptionist: true, voiceLine: true },
      aiConfig: { allowedActions: ['book', 'cancel', 'reschedule', 'message'] },
    }],
  ])
  const profiles = new Map<string, any>([
    [PROVIDER_ID, { voiceLine: LINE, voiceLineStatus: 'ACTIVE' }],
    ['provider-2', { voiceLine: LINE, voiceLineStatus: 'ACTIVE' }],
  ])
  const state = {
    line: {
      phoneNumber: LINE,
      status: 'ASSIGNED',
      assignedTo: PROVIDER_ID,
      provider: providers.get(PROVIDER_ID),
    },
  }
  const db = {
    provider: {
      findUnique: vi.fn(async ({ where }: any) => providers.get(where.id) ?? null),
    },
    business: {
      findUnique: vi.fn(async ({ where }: any) => businesses.get(where.id) ?? null),
    },
    twilioPhoneNumber: {
      findUnique: vi.fn(async ({ where }: any) =>
        where.phoneNumber === LINE ? state.line : null,
      ),
    },
    drivingProviderProfile: {
      findUnique: vi.fn(async ({ where }: any) => profiles.get(where.providerId) ?? null),
    },
  }
  return { db, providers, businesses, profiles, state }
}

describe('final receptionist authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.VOICE_SERVICE_API_KEY = API_KEY
    mocks.resolveBusinessId.mockImplementation(async (providerId: string) =>
      providerId === 'provider-2' ? 'business-2' : BUSINESS_ID,
    )
    mocks.requireActiveSubscription.mockResolvedValue({ valid: true })
    mocks.packagesGet.mockImplementation(async (request: Request) => {
      const providerId = new URL(request.url).searchParams.get('providerId')
      const providerName = providerId === 'provider-2' ? 'Provider Two' : 'Provider One'
      return new Response(JSON.stringify({
        provider: { id: providerId, name: providerName, hourlyRate: providerId === 'provider-2' ? 95 : 80 },
        packages: [{ type: 'PACKAGE_6', providerName }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
  })

  afterAll(() => {
    if (originalApiKey === undefined) delete process.env.VOICE_SERVICE_API_KEY
    else process.env.VOICE_SERVICE_API_KEY = originalApiKey
  })

  it('uses only the authenticated browser session identity, ignoring a forged provider query value', async () => {
    const { db } = makeFixture()
    const request = attachBrowserReceptionistIdentity(
      new Request('https://drivebook.test/api/voice/browser?providerId=attacker-provider'),
      { providerId: PROVIDER_ID, userId: USER_ID },
    )

    await expect(authorizeFinalReceptionistProvider(
      request,
      { providerId: PROVIDER_ID },
      'cancel',
      db,
    )).resolves.toEqual({ ok: true, providerId: PROVIDER_ID })
    expect(db.provider.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: PROVIDER_ID },
    }))
  })

  it('rejects a browser identity whose session user does not own the provider', async () => {
    const { db } = makeFixture()
    const request = attachBrowserReceptionistIdentity(
      new Request('https://drivebook.test/api/voice/browser'),
      { providerId: PROVIDER_ID, userId: 'different-user' },
    )

    await expect(authorizeFinalReceptionistAction(request, 'book', db))
      .resolves.toMatchObject({ ok: false, status: 403 })
  })

  it.each([
    ['inactive account', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.providers.get(PROVIDER_ID).isActive = false
    }],
    ['unapproved account', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.providers.get(PROVIDER_ID).approvalStatus = 'SUSPENDED'
    }],
    ['ineligible tier', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.providers.get(PROVIDER_ID).subscriptionTier = 'BASIC'
    }],
    ['receptionist entitlement disabled', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.businesses.get(BUSINESS_ID).capabilities.aiReceptionist = false
    }],
    ['action permission disabled', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.businesses.get(BUSINESS_ID).aiConfig.allowedActions = ['book']
    }],
  ])('rejects a browser request when %s', async (_label, mutate) => {
    const fixture = makeFixture()
    mutate(fixture)
    const request = attachBrowserReceptionistIdentity(
      new Request('https://drivebook.test/api/voice/browser'),
      { providerId: PROVIDER_ID, userId: USER_ID },
    )

    await expect(authorizeFinalReceptionistAction(request, 'cancel', fixture.db))
      .resolves.toMatchObject({ ok: false, status: 403 })
  })

  it('rejects browser actions after the subscription check turns ineligible', async () => {
    const { db } = makeFixture()
    mocks.requireActiveSubscription.mockResolvedValueOnce({ valid: false, message: 'Subscription expired.' })
    const request = attachBrowserReceptionistIdentity(
      new Request('https://drivebook.test/api/voice/browser'),
      { providerId: PROVIDER_ID, userId: USER_ID },
    )

    await expect(authorizeFinalReceptionistAction(request, 'book', db))
      .resolves.toMatchObject({ ok: false, status: 403, error: 'Subscription expired.' })
  })

  it('requires both the internal service key and Vapi-resolved called number for phone context', async () => {
    const { db } = makeFixture()
    const keyOnly = new Request('https://drivebook.test/api/public/bookings/1/cancel', {
      headers: { 'x-api-key': API_KEY },
    })
    const numberOnly = new Request('https://drivebook.test/api/public/bookings/1/cancel', {
      headers: { 'x-receptionist-called-number': LINE },
    })

    await expect(authorizeFinalReceptionistAction(keyOnly, 'cancel', db))
      .resolves.toMatchObject({ ok: false, status: 401 })
    await expect(authorizeFinalReceptionistAction(numberOnly, 'cancel', db))
      .resolves.toMatchObject({ ok: false, status: 401 })
  })

  it('keeps direct customer self-service independent of provider entitlement and ignores provider headers', async () => {
    const { db } = makeFixture()
    const request = new Request('https://drivebook.test/api/public/bookings/1/cancel', {
      headers: { 'x-provider-id': 'attacker-provider' },
    })

    await expect(authorizeFinalReceptionistAction(request, 'cancel', db))
      .resolves.toEqual({ ok: true, providerId: null })
    expect(db.provider.findUnique).not.toHaveBeenCalled()
  })

  it('rejects a phone operation if the assigned inbound line now resolves to another provider', async () => {
    const fixture = makeFixture()
    fixture.state.line.assignedTo = 'provider-2'
    fixture.state.line.provider = fixture.providers.get('provider-2')
    const request = new Request('https://drivebook.test/api/public/bookings/1/cancel', {
      headers: {
        'x-api-key': API_KEY,
        'x-receptionist-called-number': LINE,
      },
    })

    await expect(authorizeFinalReceptionistProvider(
      request,
      { providerId: PROVIDER_ID },
      'cancel',
      fixture.db,
    )).resolves.toMatchObject({ ok: false, status: 403 })
  })

  it('loads package context only for the provider resolved from the assigned phone line', async () => {
    const fixture = makeFixture()
    fixture.state.line.assignedTo = 'provider-2'
    fixture.state.line.provider = fixture.providers.get('provider-2')
    const request = new Request('https://drivebook.test/api/public/bookings/1/cancel', {
      headers: {
        'x-api-key': API_KEY,
        'x-receptionist-called-number': LINE,
      },
    })

    await expect(authorizeFinalReceptionistAction(request, 'cancel', fixture.db))
      .resolves.toEqual({ ok: true, providerId: 'provider-2' })
    expect(mocks.packagesGet).toHaveBeenCalledOnce()
    expect(new URL(mocks.packagesGet.mock.calls[0][0].url).searchParams.get('providerId'))
      .toBe('provider-2')
  })

  it.each([
    ['expired subscription', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.providers.get(PROVIDER_ID).subscriptionStatus = 'TRIAL'
      fixture.providers.get(PROVIDER_ID).trialEndsAt = new Date(Date.now() - 1000)
    }],
    ['inactive provider', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.providers.get(PROVIDER_ID).isActive = false
    }],
    ['receptionist entitlement disabled', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.businesses.get(BUSINESS_ID).capabilities.aiReceptionist = false
    }],
    ['action permission disabled', (fixture: ReturnType<typeof makeFixture>) => {
      fixture.businesses.get(BUSINESS_ID).aiConfig.allowedActions = ['book']
    }],
  ])('rejects phone operations when %s', async (_label, mutate) => {
    const fixture = makeFixture()
    mutate(fixture)
    // The assigned-line resolver reads subscription eligibility from the line record.
    fixture.state.line.provider = fixture.providers.get(PROVIDER_ID)
    const request = new Request('https://drivebook.test/api/public/bookings/1/cancel', {
      headers: {
        'x-api-key': API_KEY,
        'x-receptionist-called-number': LINE,
      },
    })

    await expect(authorizeFinalReceptionistAction(request, 'cancel', fixture.db))
      .resolves.toMatchObject({ ok: false, status: 403 })
  })

  it('fails closed when the internal line lookup fails', async () => {
    const { db } = makeFixture()
    db.twilioPhoneNumber.findUnique.mockRejectedValueOnce(new Error('database unavailable'))
    const request = new Request('https://drivebook.test/api/public/bookings/1/cancel', {
      headers: {
        'x-api-key': API_KEY,
        'x-receptionist-called-number': LINE,
      },
    })

    await expect(authorizeFinalReceptionistAction(request, 'cancel', db))
      .resolves.toMatchObject({ ok: false, status: 503 })
  })
})
