import { afterAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  prisma: {},
  checkRateLimitStrict: vi.fn(),
  resolvePhoneReceptionistProviderContext: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/branding/resolution', () => ({ resolveBusinessId: vi.fn() }))
vi.mock('@/lib/middleware/subscriptionValidation', () => ({ requireActiveSubscription: vi.fn() }))
vi.mock('@/lib/voice/receptionist-provider-context', () => ({
  resolvePhoneReceptionistProviderContext: mocks.resolvePhoneReceptionistProviderContext,
}))
vi.mock('@/lib/ratelimit', () => ({
  bulkBookingRateLimit: {},
  checkRateLimitStrict: mocks.checkRateLimitStrict,
  getRateLimitIdentifier: vi.fn(),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/lib/booking/checkProviderEligible', () => ({ checkProviderEligible: vi.fn() }))
vi.mock('@/lib/services/notifications', () => ({
  notifyShortNoticeBookingRequest: vi.fn(),
  notifyClientBookingPendingApproval: vi.fn(),
  notifyBookingRequest: vi.fn(),
  notifyClientBookingConfirmed: vi.fn(),
}))
vi.mock('@/lib/utils/account', () => ({ getDisplayName: vi.fn() }))
vi.mock('@/lib/config/packages', () => ({ calculatePackagePriceDynamic: vi.fn() }))
vi.mock('@/lib/services/availability', () => ({ invalidateAvailabilityCache: vi.fn() }))
vi.mock('@/lib/booking/validateBookingSubmission', () => ({ validateBookingSubmission: vi.fn() }))
vi.mock('@/lib/utils/transaction-retry', () => ({ withSerializableRetry: vi.fn() }))
vi.mock('@/lib/stripe/checkout-client', () => ({ createCheckoutStripeClient: vi.fn() }))
vi.mock('@/lib/booking/checkBufferConflict', () => ({ checkBufferConflict: vi.fn() }))
vi.mock('@/lib/utils/timezone', () => ({
  resolveTimezone: vi.fn(),
  timezoneFromState: vi.fn(),
  localDateTimeToUTC: vi.fn(),
}))

import { POST } from '@/app/api/public/bookings/bulk/route'

const serviceKey = 'r4-bulk-route-test-key'
const previousServiceKey = process.env.VOICE_SERVICE_API_KEY

afterAll(() => {
  if (previousServiceKey === undefined) delete process.env.VOICE_SERVICE_API_KEY
  else process.env.VOICE_SERVICE_API_KEY = previousServiceKey
})

describe('bulk booking final receptionist authorization', () => {
  it('rejects a service-key-only generic proxy before rate limiting or booking work', async () => {
    process.env.VOICE_SERVICE_API_KEY = serviceKey
    const request = new NextRequest('https://drivebook.test/api/public/bookings/bulk', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': serviceKey,
      },
      body: JSON.stringify({
        providerId: 'provider-1',
        packageType: 'CUSTOM',
        hours: 1,
        bookingType: 'later',
        registrationType: 'myself',
        accountHolderName: 'Sam Customer',
        accountHolderEmail: 'sam@example.test',
        accountHolderPhone: '0400111222',
      }),
    })

    const response = await POST(request)

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: 'Trusted receptionist context is invalid.' })
    expect(mocks.resolvePhoneReceptionistProviderContext).not.toHaveBeenCalled()
    expect(mocks.checkRateLimitStrict).not.toHaveBeenCalled()
    expect(Object.keys(mocks.prisma)).toEqual([])
  })
})