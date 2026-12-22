import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  customerFindFirst: vi.fn(),
  bookingFindMany: vi.fn(),
  getVerificationToken: vi.fn(),
  resolvePhoneContext: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    customer: { findFirst: mocks.customerFindFirst },
    booking: { findMany: mocks.bookingFindMany },
  },
}))
vi.mock('@/lib/otp/challenges', () => ({
  getPublicBookingVerificationToken: mocks.getVerificationToken,
}))
vi.mock('@/lib/voice/receptionist-provider-context', () => ({
  resolvePhoneReceptionistProviderContext: mocks.resolvePhoneContext,
}))

const TOKEN = 'cancel.' + 'a'.repeat(64)
const previousVoiceKey = process.env.VOICE_SERVICE_API_KEY

beforeAll(() => {
  process.env.VOICE_SERVICE_API_KEY = 'test-voice-service-key'
})

afterAll(() => {
  if (previousVoiceKey === undefined) delete process.env.VOICE_SERVICE_API_KEY
  else process.env.VOICE_SERVICE_API_KEY = previousVoiceKey
})

async function getLookup(query: string, token?: string, withKey = true, calledNumber: string | null = '+61412345678') {
  const route = await import('@/app/api/bookings/lookup/route')
  return route.GET(new NextRequest(`http://localhost/api/bookings/lookup?${query}`, {
    headers: {
      ...(token ? { 'x-verification-token': token } : {}),
      ...(withKey ? { 'x-api-key': 'test-voice-service-key' } : {}),
      ...(calledNumber ? { 'x-receptionist-called-number': calledNumber } : {}),
    },
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getVerificationToken.mockResolvedValue({
    userId: 'customer-user-1', purpose: 'cancel', expiresAt: Date.now() + 60_000,
  })
  mocks.resolvePhoneContext.mockResolvedValue({
    providerId: 'provider-1',
    allowedActions: ['cancel', 'reschedule'],
  })
  mocks.customerFindFirst.mockResolvedValue({ id: 'customer-1', userId: 'customer-user-1' })
  mocks.bookingFindMany.mockResolvedValue([{
    id: 'booking-1',
    status: 'CONFIRMED',
    startTime: new Date('2027-01-20T02:00:00Z'),
    duration: 60,
    pickupAddress: 'Perth',
    provider: { id: 'provider-1', name: 'Taylor Instructor' },
  }])
})

describe('phone booking lookup authorization', () => {
  it('retires phone-only lookup without querying customer or booking records, with or without a session credential', async () => {
    const unauthenticated = await getLookup('phone=%2B61412345678', undefined, false)
    const authenticated = await getLookup('phone=%2B61412345678')
    const differentPhone = await getLookup('phone=%2B61499999999')

    for (const response of [unauthenticated, authenticated, differentPhone]) {
      expect(response.status).toBe(410)
      expect(await response.json()).toMatchObject({ code: 'PROVIDER_SCOPE_REQUIRED' })
    }
    expect(mocks.getVerificationToken).not.toHaveBeenCalled()
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()
    expect(mocks.bookingFindMany).not.toHaveBeenCalled()
  })

  it('rejects blank or ambiguous provider scopes before reading records', async () => {
    const blank = await getLookup('phone=%2B61412345678&providerId=&purpose=cancel', TOKEN)
    const duplicate = await getLookup('phone=%2B61412345678&providerId=provider-1&providerId=provider-2&purpose=cancel', TOKEN)

    expect(blank.status).toBe(410)
    expect(duplicate.status).toBe(400)
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()
    expect(mocks.bookingFindMany).not.toHaveBeenCalled()
  })

  it('fails closed without a purpose-specific verification token', async () => {
    const response = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel')
    expect(response.status).toBe(401)
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()
    expect(mocks.bookingFindMany).not.toHaveBeenCalled()
  })

  it('requires the internal service credential for provider-scoped lookup', async () => {
    const response = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN, false)
    expect(response.status).toBe(401)
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()
  })

  it('requires trusted called-line context and re-resolves it at the lookup boundary', async () => {
    const missing = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN, true, null)
    expect(missing.status).toBe(401)
    expect(mocks.resolvePhoneContext).not.toHaveBeenCalled()
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()

    const response = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)
    expect(response.status).toBe(200)
    expect(mocks.resolvePhoneContext).toHaveBeenCalledWith('+61412345678')
  })

  it('rejects forged provider scope and a line reassigned since the earlier preflight', async () => {
    const forged = await getLookup('phone=%2B61412345678&providerId=model-provider&purpose=cancel', TOKEN)
    expect(forged.status).toBe(403)
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()

    mocks.resolvePhoneContext.mockResolvedValueOnce({
      providerId: 'provider-2',
      allowedActions: ['cancel'],
    })
    const reassigned = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)
    expect(reassigned.status).toBe(403)
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()
    expect(mocks.bookingFindMany).not.toHaveBeenCalled()
  })

  it('rejects a lookup when current action entitlement has been revoked', async () => {
    mocks.resolvePhoneContext.mockResolvedValueOnce({
      providerId: 'provider-1',
      allowedActions: ['book'],
    })
    const response = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)
    expect(response.status).toBe(403)
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()
    expect(mocks.bookingFindMany).not.toHaveBeenCalled()
  })

  it('rejects invalid, expired, or purpose-mismatched verification', async () => {
    mocks.getVerificationToken.mockResolvedValueOnce(null)
    const invalid = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)
    expect(invalid.status).toBe(403)

    mocks.getVerificationToken.mockResolvedValueOnce({
      userId: 'customer-user-1', purpose: 'reschedule', expiresAt: Date.now() + 60_000,
    })
    const mismatched = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)
    expect(mismatched.status).toBe(403)

    mocks.getVerificationToken.mockResolvedValueOnce({
      userId: 'customer-user-1', purpose: 'cancel', expiresAt: Date.now() - 1,
    })
    const expired = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)
    expect(expired.status).toBe(403)
  })

  it('rejects an already-consumed verification token before customer or booking lookup', async () => {
    mocks.getVerificationToken.mockResolvedValueOnce(null)
    const response = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)

    expect(response.status).toBe(403)
    expect(mocks.customerFindFirst).not.toHaveBeenCalled()
    expect(mocks.bookingFindMany).not.toHaveBeenCalled()
  })

  it('requires the supplied phone to belong to the OTP-verified customer', async () => {
    mocks.customerFindFirst.mockResolvedValue(null)
    const response = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)
    expect(response.status).toBe(403)
    expect(mocks.bookingFindMany).not.toHaveBeenCalled()
  })

  it('scopes lookup to both the trusted provider and verified customer record', async () => {
    mocks.bookingFindMany.mockResolvedValue([
      {
        id: 'booking-1',
        providerId: 'provider-1',
        customerId: 'customer-1',
        status: 'CONFIRMED',
        startTime: new Date('2027-01-20T02:00:00Z'),
        duration: 60,
        pickupAddress: 'Perth',
        provider: { id: 'provider-1', name: 'Taylor Instructor' },
      },
      {
        id: 'booking-2',
        providerId: 'provider-2',
        customerId: 'customer-1',
        status: 'CONFIRMED',
        startTime: new Date('2027-01-21T02:00:00Z'),
        duration: 60,
        pickupAddress: 'Other address',
        provider: { id: 'provider-2', name: 'Other Instructor' },
      },
    ])
    const response = await getLookup('phone=%2B61412345678&providerId=provider-1&purpose=cancel', TOKEN)
    expect(response.status).toBe(200)
    expect(mocks.bookingFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        providerId: 'provider-1',
        customerId: 'customer-1',
        customerPhone: '+61412345678',
      }),
    }))
    expect(mocks.resolvePhoneContext).toHaveBeenCalledWith('+61412345678')
    const body = await response.json()
    expect(body.bookings).toHaveLength(1)
    expect(body.bookings[0].provider.id).toBe('provider-1')
    expect(body.bookings.map((booking: { id: string }) => booking.id)).toEqual(['booking-1'])
  })
})
