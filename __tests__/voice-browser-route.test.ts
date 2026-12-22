import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  providerFindUnique: vi.fn(),
  businessFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  publicBookingVerification: vi.fn(),
  bookingFindMany: vi.fn(),
  bookingFindFirst: vi.fn(),
  resolveBusinessId: vi.fn(),
  requireActiveSubscription: vi.fn(),
  checkRateLimitStrict: vi.fn(),
  callbackWriteLimit: vi.fn(),
  saveCallback: vi.fn(),
  findCallbackReplay: vi.fn(),
  bookLessons: vi.fn(),
  readLessonSlots: vi.fn(),
  packagesGet: vi.fn(),
  sendOtp: vi.fn(),
  confirmOtp: vi.fn(),
  confirmOwnershipOtp: vi.fn(),
  cancelBooking: vi.fn(),
  rescheduleBooking: vi.fn(),
  openAiCreate: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    provider: { findUnique: mocks.providerFindUnique },
    business: { findUnique: mocks.businessFindUnique },
    user: { findUnique: mocks.userFindUnique },
    $transaction: async (callback: (tx: any) => Promise<any>) => callback({
      provider: { findUnique: mocks.providerFindUnique },
      business: { findUnique: mocks.businessFindUnique },
    }),
    booking: { findMany: mocks.bookingFindMany, findFirst: mocks.bookingFindFirst },
  },
}))
vi.mock('@/lib/otp/challenges', () => ({
  getPublicBookingVerificationToken: mocks.publicBookingVerification,
}))
vi.mock('@/lib/branding/resolution', () => ({ resolveBusinessId: mocks.resolveBusinessId }))
vi.mock('@/lib/middleware/subscriptionValidation', () => ({ requireActiveSubscription: mocks.requireActiveSubscription }))
vi.mock('@/lib/ratelimit', () => ({
  browserReceptionistRateLimit: {},
  callbackWriteRateLimit: { limit: mocks.callbackWriteLimit },
  checkRateLimitStrict: mocks.checkRateLimitStrict,
}))
vi.mock('@/lib/voice/callbacks', async () => {
  const { z } = await import('zod')
  return {
    callbackDetails: z.object({
      callerName: z.string().min(1),
      callbackNumber: z.string().min(8),
      reason: z.string().min(1),
      preferredTime: z.string().optional(),
    }),
    saveCallback: mocks.saveCallback,
    findCallbackReplay: mocks.findCallbackReplay,
  }
})
vi.mock('@/lib/voice/browser-lesson', () => ({
  bookLessons: mocks.bookLessons,
  readLessonSlots: mocks.readLessonSlots,
}))
vi.mock('@/app/api/packages/route', () => ({ GET: mocks.packagesGet }))
vi.mock('@/app/api/verifications/otp/route', () => ({ POST: mocks.sendOtp }))
vi.mock('@/app/api/verifications/otp/confirm/route', () => ({ POST: mocks.confirmOtp }))
vi.mock('@/app/api/auth/verify-ownership-otp/route', () => ({ POST: mocks.confirmOwnershipOtp }))
vi.mock('@/app/api/public/bookings/[id]/cancel/route', () => ({ POST: mocks.cancelBooking }))
vi.mock('@/app/api/public/bookings/[id]/reschedule/route', () => ({ POST: mocks.rescheduleBooking }))
vi.mock('openai', () => ({
  default: class OpenAI {
    static APIError = class APIError {}
    chat = { completions: { create: mocks.openAiCreate } }
  },
}))

import { POST } from '@/app/api/voice/browser/route'

const providerId = 'provider-session'
const userId = 'provider-user'
const verifiedEmail = 'customer@example.test'
const token = 'cancel.' + 'a'.repeat(64)
const rescheduleToken = 'reschedule.' + 'b'.repeat(64)

function request(body: unknown, extraHeaders: Record<string, string> = {}) {
  return new NextRequest('https://drivebook.test/api/voice/browser', {
    method: 'POST',
    headers: {
      origin: 'https://drivebook.test',
      'content-type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  })
}

function toolCall(name: string, args: object) {
  return {
    id: 'call-1',
    type: 'function' as const,
    function: { name, arguments: JSON.stringify(args) },
  }
}

describe('POST /api/voice/browser', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.OPENAI_API_KEY = 'test-key'
    mocks.getServerSession.mockResolvedValue({ user: { id: userId, providerId } })
    mocks.providerFindUnique.mockResolvedValue({
      id: providerId,
      userId,
      name: 'Provider',
      hourlyRate: 80,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      isActive: true,
    })
    mocks.businessFindUnique.mockResolvedValue({
      id: 'business-for-provider',
      name: 'Provider Business',
      timezone: 'Australia/Perth',
      templateSlug: 'driving',
      isActive: true,
      capabilities: { aiReceptionist: true },
      aiConfig: {
        businessDescription: 'Provider-specific business description',
        openingHours: 'Mon-Fri 9am-5pm',
        greetingScript: 'Hello',
        faq: [{ question: 'Where?', answer: 'Perth' }],
        allowedActions: ['book', 'cancel', 'reschedule', 'message'],
      },
      services: [{ name: 'Driving lesson', description: 'One-on-one', duration: 60, price: 80, aiCanBook: true }],
    })
    mocks.resolveBusinessId.mockResolvedValue('business-for-provider')
    mocks.requireActiveSubscription.mockResolvedValue({ valid: true })
    mocks.checkRateLimitStrict.mockResolvedValue({ success: true })
    mocks.callbackWriteLimit.mockResolvedValue({
      success: true, limit: 20, remaining: 19, reset: Date.now() + 60 * 60 * 1000,
    })
    mocks.userFindUnique.mockResolvedValue({
      id: 'verified-customer',
      email: verifiedEmail,
    })
    mocks.publicBookingVerification.mockImplementation(async (verificationToken: string) => ({
      userId: 'verified-customer',
      purpose: verificationToken === rescheduleToken ? 'reschedule' : 'cancel',
      expiresAt: Date.now() + 60_000,
    }))
    mocks.packagesGet.mockResolvedValue(NextResponse.json({ packages: [], testPackage: { available: false } }))
    mocks.saveCallback.mockResolvedValue({
      status: 'saved',
      callback: {
        callId: 'browser:00000000-0000-4000-8000-000000000003',
        callerName: 'Sam',
        callbackNumber: '0400123456',
        reason: 'Book a lesson',
        preferredTime: null,
      },
    })
    mocks.findCallbackReplay.mockResolvedValue(null)
  })

  it('requires a provider session and refuses cross-origin requests', async () => {
    const crossOrigin = new NextRequest('https://drivebook.test/api/voice/browser', {
      method: 'POST',
      headers: { origin: 'https://attacker.test', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'chat', messages: [{ role: 'user', content: 'hello' }] }),
    })
    expect((await POST(crossOrigin)).status).toBe(403)

    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(request({ action: 'chat', messages: [{ role: 'user', content: 'hello' }] }))).status).toBe(401)
  })

  it.each([
    ['missing user', undefined],
    ['missing user ID', { providerId }],
    ['missing provider ID', { id: userId }],
    ['blank user ID', { id: '  ', providerId }],
    ['blank provider ID', { id: userId, providerId: '' }],
    ['non-string user ID', { id: 42, providerId }],
    ['non-string provider ID', { id: userId, providerId: 42 }],
  ])('fails closed for a malformed authenticated session (%s)', async (_description, user) => {
    mocks.getServerSession.mockResolvedValueOnce({ user })

    const response = await POST(request({
      action: 'chat',
      messages: [{ role: 'user', content: 'hello' }],
    }))

    expect(response.status).toBe(401)
    expect(mocks.providerFindUnique).not.toHaveBeenCalled()
    expect(mocks.requireActiveSubscription).not.toHaveBeenCalled()
    expect(mocks.businessFindUnique).not.toHaveBeenCalled()
    expect(mocks.openAiCreate).not.toHaveBeenCalled()
  })

  it('denies a session whose provider belongs to another user', async () => {
    mocks.providerFindUnique.mockResolvedValueOnce({
      id: providerId,
      userId: 'different-user',
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      isActive: true,
    })

    const response = await POST(request({
      action: 'chat',
      messages: [{ role: 'user', content: 'hello' }],
    }))

    expect(response.status).toBe(403)
    expect(mocks.businessFindUnique).not.toHaveBeenCalled()
    expect(mocks.openAiCreate).not.toHaveBeenCalled()
  })

  it('supplies the shared provider business context to the browser receptionist', async () => {
    mocks.openAiCreate.mockResolvedValueOnce({ choices: [{ message: { content: 'Welcome.' } }] })
    const response = await POST(request({
      action: 'chat',
      messages: [{ role: 'user', content: 'What services do you offer?' }],
    }))

    expect(response.status).toBe(200)
    const system = mocks.openAiCreate.mock.calls[0][0].messages[0].content
    expect(system).toContain('Provider-specific business description')
    expect(system).toContain('Mon-Fri 9am-5pm')
    expect(system).toContain('Hello')
    expect(system).toContain('Where?')
    expect(system).toContain('Perth')
    expect(system).toContain('Driving lesson')
    expect(system).toContain('Australia/Perth')
    expect(system).not.toContain('attacker-selected-provider')
    expect(mocks.packagesGet).toHaveBeenCalledOnce()
    expect(new URL(mocks.packagesGet.mock.calls[0][0].url).searchParams.get('providerId'))
      .toBe(providerId)
  })

  it('fails closed when the authenticated provider business config is missing or disabled', async () => {
    mocks.businessFindUnique.mockResolvedValueOnce({
      id: 'business-for-provider', name: 'Provider Business', templateSlug: 'driving',
      timezone: 'Australia/Perth', isActive: true, capabilities: { aiReceptionist: true },
      aiConfig: null, services: [],
    })
    const missing = await POST(request({ action: 'chat', messages: [{ role: 'user', content: 'Hi' }] }))
    expect(missing.status).toBe(403)

    mocks.businessFindUnique.mockResolvedValueOnce({
      id: 'business-for-provider', name: 'Provider Business', templateSlug: 'driving',
      timezone: 'Australia/Perth', isActive: true, capabilities: { aiReceptionist: false },
      aiConfig: { businessDescription: '', openingHours: '', greetingScript: null, faq: [], allowedActions: [] },
      services: [],
    })
    const disabled = await POST(request({ action: 'chat', messages: [{ role: 'user', content: 'Hi' }] }))
    expect(disabled.status).toBe(403)
    expect(mocks.openAiCreate).not.toHaveBeenCalled()
  })

  it('forwards request.ip through the internal OTP adapter despite spoofed forwarding headers', async () => {
    let forwardedRequest: NextRequest | undefined
    mocks.sendOtp.mockImplementation(async (internalRequest: NextRequest) => {
      forwardedRequest = internalRequest
      return NextResponse.json({ success: true, verificationId: 'verification-id' })
    })
    const incoming = request({
      action: 'sendOtp',
      email: verifiedEmail,
      purpose: 'cancel',
    }, {
      'x-forwarded-for': '203.0.113.99',
      'x-real-ip': '203.0.113.99',
      'x-vercel-forwarded-for': '203.0.113.99',
    })
    Object.defineProperty(incoming, 'ip', { value: '198.51.100.24' })

    const response = await POST(incoming)

    expect(response.status).toBe(200)
    expect(forwardedRequest?.ip).toBe('198.51.100.24')
    expect(forwardedRequest?.headers.get('x-real-ip')).toBe('198.51.100.24')
  })

  it('scopes verified booking lookup to both the session provider and customer', async () => {
    mocks.openAiCreate
      .mockResolvedValueOnce({ choices: [{ message: { tool_calls: [toolCall('lookupBookings', {})] } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: 'I found your upcoming booking.' } }] })
    mocks.bookingFindMany.mockResolvedValue([{ id: 'booking-1', status: 'CONFIRMED' }])

    const response = await POST(request({
      action: 'chat',
      providerId: 'attacker-selected-provider',
      identity: { email: verifiedEmail, verificationToken: token, purpose: 'cancel' },
      messages: [{ role: 'user', content: 'Show my bookings.' }],
    }))

    expect(response.status).toBe(200)
    expect(mocks.bookingFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        providerId,
        customer: { is: { userId: 'verified-customer' } },
      }),
    }))
    expect(mocks.openAiCreate).toHaveBeenCalledTimes(2)
  })

  it('offers a booking proposal only after checking the selected package and exact live slot', async () => {
    mocks.packagesGet.mockResolvedValue(NextResponse.json({
      packages: [{ type: 'CUSTOM', hours: 1, name: 'Single lesson', priceWithFee: 80 }],
      testPackage: { available: false },
    }))
    mocks.readLessonSlots.mockResolvedValue({ slots: [{ time: '09:00' }] })
    mocks.openAiCreate.mockResolvedValueOnce({
      choices: [{ message: { tool_calls: [toolCall('proposeBooking', {
        packageType: 'CUSTOM', hours: 1,
        lessons: [{ date: '2027-02-10', time: '09:00', pickup: '10 Lake Street, Perth' }],
        name: 'Alex Client', email: 'alex@example.test', phone: '0400 123 456',
      })] } }],
    })
    const response = await POST(request({
      action: 'chat', messages: [{ role: 'user', content: 'Book a lesson at 9.' }],
    }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.card).toMatchObject({
      type: 'booking',
      details: { packageType: 'CUSTOM', lessons: [{ date: '2027-02-10', time: '09:00' }] },
      package: { name: 'Single lesson' },
    })
    expect(mocks.readLessonSlots).toHaveBeenCalledWith(expect.anything(), providerId, '2027-02-10')
    expect(mocks.bookLessons).not.toHaveBeenCalled()
  })

  it('rejects a booking confirmation request when booking is disabled for the provider', async () => {
    mocks.businessFindUnique.mockResolvedValueOnce({
      id: 'business-for-provider',
      name: 'Provider Business',
      templateSlug: 'driving',
      timezone: 'Australia/Perth',
      isActive: true,
      capabilities: { aiReceptionist: true },
      aiConfig: {
        businessDescription: 'Description',
        openingHours: 'Mon-Fri',
        greetingScript: 'Hello',
        faq: [],
        allowedActions: ['cancel', 'reschedule'],
      },
      services: [],
    })

    const response = await POST(request({
      action: 'book',
      conversationId: '00000000-0000-4000-8000-000000000001',
      idempotencyId: '00000000-0000-4000-8000-000000000002',
      details: {
        packageType: 'CUSTOM',
        hours: 1,
        lessons: [{ date: '2027-02-10', time: '09:00', pickup: '10 Lake Street, Perth' }],
        name: 'Alex Client',
        email: 'alex@example.test',
        phone: '0400 123 456',
      },
    }))

    expect(response.status).toBe(403)
    expect(mocks.bookLessons).not.toHaveBeenCalled()
  })

  it('prepares callbacks for browser confirmation without saving them during chat', async () => {
    mocks.openAiCreate.mockResolvedValueOnce({
      choices: [{ message: { tool_calls: [toolCall('proposeCallback', {
        callerName: 'Sam', callbackNumber: '0400123456', reason: 'Ask about lesson availability',
      })] } }],
    })
    const response = await POST(request({
      action: 'chat', messages: [{ role: 'user', content: 'Please call me back.' }],
    }))
    expect((await response.json()).card).toMatchObject({ type: 'callback', details: { callerName: 'Sam' } })
    expect(mocks.saveCallback).not.toHaveBeenCalled()
  })

  it('offers a cancellation proposal only for a booking owned by the verified customer and provider', async () => {
    mocks.openAiCreate.mockResolvedValueOnce({
      choices: [{ message: { tool_calls: [toolCall('proposeCancellation', { bookingId: 'booking-1' })] } }],
    })
    mocks.bookingFindFirst.mockResolvedValue({
      id: 'booking-1', status: 'CONFIRMED', startTime: new Date('2027-02-11T01:00:00Z'),
      duration: 60, pickupAddress: '10 Lake Street, Perth',
    })
    const response = await POST(request({
      action: 'chat', identity: { email: verifiedEmail, verificationToken: token, purpose: 'cancel' },
      messages: [{ role: 'user', content: 'Cancel my lesson.' }],
    }))
    expect((await response.json()).card).toMatchObject({ type: 'cancellation', booking: { id: 'booking-1' } })
    expect(mocks.bookingFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'booking-1', providerId, customer: { is: { userId: 'verified-customer' } } }),
    }))
  })

  it('checks the new time and booking ownership before offering a reschedule', async () => {
    mocks.openAiCreate.mockResolvedValueOnce({
      choices: [{ message: { tool_calls: [toolCall('proposeReschedule', {
        bookingId: 'booking-1', newDate: '2027-02-12', newTime: '11:00',
      })] } }],
    })
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'verified-customer',
      email: verifiedEmail,
    })
    mocks.bookingFindFirst.mockResolvedValue({
      id: 'booking-1', status: 'CONFIRMED', startTime: new Date('2027-02-11T01:00:00Z'),
      duration: 60, pickupAddress: '10 Lake Street, Perth',
    })
    mocks.readLessonSlots.mockResolvedValue({ slots: [{ time: '11:00' }] })
    const response = await POST(request({
      action: 'chat', identity: { email: verifiedEmail, verificationToken: rescheduleToken, purpose: 'reschedule' },
      messages: [{ role: 'user', content: 'Move my booking.' }],
    }))
    expect((await response.json()).card).toMatchObject({ type: 'reschedule', booking: { id: 'booking-1' }, newDate: '2027-02-12', newTime: '11:00' })
    expect(mocks.readLessonSlots).toHaveBeenCalledWith(expect.anything(), providerId, '2027-02-12', 60)
  })

  it('requires the selected booking to belong to this provider and verified customer before proposing cancellation', async () => {
    mocks.openAiCreate
      .mockResolvedValueOnce({
        choices: [{ message: { tool_calls: [toolCall('proposeCancellation', { bookingId: 'booking-from-another-provider' })] } }],
      })
      .mockResolvedValueOnce({ choices: [{ message: { content: 'I could not find that booking.' } }] })
    mocks.bookingFindFirst.mockResolvedValue(null)

    const response = await POST(request({
      action: 'chat',
      identity: { email: verifiedEmail, verificationToken: token, purpose: 'cancel' },
      messages: [{ role: 'user', content: 'Cancel my booking.' }],
    }))

    expect(response.status).toBe(200)
    expect(mocks.bookingFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'booking-from-another-provider',
        providerId,
        customer: { is: { userId: 'verified-customer' } },
      }),
    }))
    expect((await response.json()).card).toBeUndefined()
  })

  it.each(['PENDING', 'SUSPENDED'])('rejects providers with ineligible status %s', async approvalStatus => {
    mocks.providerFindUnique.mockResolvedValueOnce({
      id: providerId,
      userId,
      subscriptionTier: 'PRO',
      approvalStatus,
      isActive: true,
    })
    const response = await POST(request({ action: 'chat', messages: [{ role: 'user', content: 'hello' }] }))
    expect(response.status).toBe(403)
    expect(mocks.openAiCreate).not.toHaveBeenCalled()
  })

  it('rejects an inactive provider before loading business context or calling the model', async () => {
    mocks.providerFindUnique.mockResolvedValueOnce({
      id: providerId,
      userId,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      isActive: false,
    })

    const response = await POST(request({
      action: 'chat',
      messages: [{ role: 'user', content: 'hello' }],
    }))

    expect(response.status).toBe(403)
    expect(mocks.businessFindUnique).not.toHaveBeenCalled()
    expect(mocks.openAiCreate).not.toHaveBeenCalled()
  })

  it('books only the session provider and returns the underlying booking confirmation', async () => {
    mocks.bookLessons.mockResolvedValue(NextResponse.json({
      success: true,
      status: 'PENDING_PAYMENT',
      bookingId: 'booking-created',
      total: 240,
      message: 'Booking created',
    }))
    const details = {
      packageType: 'PACKAGE_6',
      hours: 6,
      lessons: [{ date: '2027-02-10', time: '09:00', pickup: '10 Lake Street, Perth' }],
      name: 'Alex Client',
      email: 'alex@example.test',
      phone: '0400 123 456',
    }
    const response = await POST(request({
      action: 'book',
      conversationId: '00000000-0000-4000-8000-000000000001',
      idempotencyId: '00000000-0000-4000-8000-000000000002',
      providerId: 'attacker-selected-provider',
      details,
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      status: 'PENDING_PAYMENT',
      bookingId: 'booking-created',
      total: 240,
      message: 'Booking created',
    })
    expect(mocks.bookLessons).toHaveBeenCalledWith(
      expect.anything(),
      providerId,
      '00000000-0000-4000-8000-000000000002',
      expect.objectContaining(details),
      undefined,
      { providerId, userId },
    )
  })

  it('requires the customer ownership code before completing a booking', async () => {
    mocks.bookLessons.mockResolvedValue(NextResponse.json({
      code: 'EMAIL_OWNERSHIP_REQUIRED',
      email: 'existing@example.test',
    }, { status: 403 }))
    const response = await POST(request({
      action: 'book',
      conversationId: '00000000-0000-4000-8000-000000000001',
      idempotencyId: '00000000-0000-4000-8000-000000000002',
      details: {
        packageType: 'CUSTOM', hours: 1,
        lessons: [{ date: '2027-02-10', time: '09:00', pickup: '10 Lake Street, Perth' }],
        name: 'Alex Client', email: 'alex@example.test', phone: '0400 123 456',
      },
    }))
    expect(await response.json()).toEqual({ requiresOwnershipOtp: true, email: 'existing@example.test' })
  })

  it('sends OTP requests only through the configured provider action and normalizes email', async () => {
    mocks.sendOtp.mockResolvedValue(NextResponse.json({ success: true, verificationId: 'challenge-id' }))
    const response = await POST(request({ action: 'sendOtp', email: 'CUSTOMER@EXAMPLE.TEST', purpose: 'cancel' }))
    expect(response.status).toBe(200)
    expect(mocks.sendOtp).toHaveBeenCalledOnce()
    const forwarded = mocks.sendOtp.mock.calls[0][0]
    expect(await forwarded.json()).toEqual({ email: 'customer@example.test', purpose: 'cancel' })
  })

  it('forwards confirmed cancellation OTPs and booking ownership OTPs to their respective verifiers', async () => {
    mocks.confirmOtp.mockResolvedValue(NextResponse.json({ valid: true, verificationToken: token }))
    const changeOtpResponse = await POST(request({
      action: 'confirmOtp', email: 'CUSTOMER@EXAMPLE.TEST',
      verificationId: '00000000-0000-4000-8000-000000000004', code: '123456', purpose: 'cancel',
    }))
    expect(changeOtpResponse.status).toBe(200)
    expect(await mocks.confirmOtp.mock.calls[0][0].json()).toEqual({
      email: 'customer@example.test',
      verificationId: '00000000-0000-4000-8000-000000000004',
      code: '123456',
      purpose: 'cancel',
    })

    mocks.confirmOwnershipOtp.mockResolvedValue(NextResponse.json({ success: true, token }))
    const ownershipOtpResponse = await POST(request({
      action: 'confirmBookingOtp', email: 'CUSTOMER@EXAMPLE.TEST', code: '123456',
    }))
    expect(ownershipOtpResponse.status).toBe(200)
    expect(await mocks.confirmOwnershipOtp.mock.calls[0][0].json()).toEqual({
      email: 'customer@example.test', otp: '123456',
    })
  })

  it('does not cancel until the authenticated customer and provider own the selected booking', async () => {
    mocks.bookingFindFirst.mockResolvedValue({ id: 'booking-1', status: 'CONFIRMED' })
    mocks.cancelBooking.mockResolvedValue(NextResponse.json({ success: true, refund: { percentage: 50, amount: 40 } }))
    const response = await POST(request({
      action: 'cancel', bookingId: 'booking-1',
      identity: { email: verifiedEmail, verificationToken: token, purpose: 'cancel' },
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true, refund: { percentage: 50, amount: 40 } })
    expect(mocks.cancelBooking).toHaveBeenCalledOnce()
    const operationRequest = mocks.cancelBooking.mock.calls[0][0]
    expect((operationRequest as any)[Symbol.for('drivebook.browser-receptionist-identity')])
      .toEqual({ providerId, userId })
    expect(mocks.bookingFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'booking-1', providerId }),
    }))
  })

  it('rejects a reschedule-purpose identity for a cancellation action', async () => {
    const response = await POST(request({
      action: 'cancel',
      bookingId: 'booking-1',
      identity: { email: verifiedEmail, verificationToken: rescheduleToken, purpose: 'reschedule' },
    }))
    expect(response.status).toBe(400)
    expect(mocks.cancelBooking).not.toHaveBeenCalled()
  })

  it('does not request cancellation codes when business configuration disables cancellation', async () => {
    mocks.businessFindUnique.mockResolvedValueOnce({
      id: 'business-for-provider',
      name: 'Provider Business', templateSlug: 'driving', isActive: true,
      capabilities: { aiReceptionist: true },
      aiConfig: { businessDescription: 'Description', openingHours: 'Mon-Fri', greetingScript: 'Hello', faq: [], allowedActions: ['book'] },
    })
    const response = await POST(request({ action: 'sendOtp', email: verifiedEmail, purpose: 'cancel' }))
    expect(response.status).toBe(403)
    expect(mocks.sendOtp).not.toHaveBeenCalled()
  })

  it('blocks cancellation unless the verified customer owns the booking under this provider', async () => {
    mocks.bookingFindFirst.mockResolvedValue(null)
    const response = await POST(request({
      action: 'cancel', bookingId: 'foreign-booking',
      identity: { email: verifiedEmail, verificationToken: token, purpose: 'cancel' },
    }))
    expect(response.status).toBe(404)
    expect(mocks.cancelBooking).not.toHaveBeenCalled()
    expect(mocks.bookingFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'foreign-booking', providerId }),
    }))
  })

  it('requires ownership and a successful lifecycle handler for rescheduling', async () => {
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'verified-customer',
      email: verifiedEmail,
    })
    mocks.bookingFindFirst.mockResolvedValue({ id: 'booking-1', status: 'CONFIRMED' })
    mocks.rescheduleBooking.mockResolvedValue(NextResponse.json({ success: true, newTime: '11:00' }))
    const response = await POST(request({
      action: 'reschedule', bookingId: 'booking-1', newDate: '2027-02-11', newTime: '11:00',
      identity: { email: verifiedEmail, verificationToken: rescheduleToken, purpose: 'reschedule' },
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true, newTime: '11:00' })
    expect(mocks.rescheduleBooking).toHaveBeenCalledOnce()
    expect(mocks.bookingFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'booking-1', providerId }),
    }))
  })

  it('saves callbacks under the session provider, ignoring any supplied provider ID', async () => {
    const storedCallback = {
      callId: 'browser:00000000-0000-4000-8000-000000000003',
      callerName: 'Sam',
      callbackNumber: '0400123456',
      reason: 'Book a lesson',
      preferredTime: null,
    }
    mocks.saveCallback.mockResolvedValueOnce({ status: 'saved', callback: storedCallback })

    const response = await POST(request({
      action: 'saveCallback',
      conversationId: '00000000-0000-4000-8000-000000000003',
      providerId: 'attacker-selected-provider',
      details: { callerName: 'Sam', callbackNumber: '0400123456', reason: 'Book a lesson' },
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ saved: true, callback: storedCallback })
    expect(mocks.saveCallback).toHaveBeenCalledWith(
      providerId,
      'browser:00000000-0000-4000-8000-000000000003',
      expect.objectContaining({ callerName: 'Sam' }),
      expect.objectContaining({
        provider: expect.any(Object),
        business: expect.any(Object),
      }),
    )
    expect(mocks.callbackWriteLimit).toHaveBeenCalledWith(`callback-write:${providerId}`)
  })

  it('returns the original stored callback for an exact retry before consuming the write limit', async () => {
    const storedCallback = {
      callId: 'browser:00000000-0000-4000-8000-000000000003',
      callerName: 'Original caller',
      callbackNumber: '0400123456',
      reason: 'Original reason',
      preferredTime: null,
    }
    mocks.findCallbackReplay.mockResolvedValueOnce({ status: 'saved', callback: storedCallback })

    const response = await POST(request({
      action: 'saveCallback',
      conversationId: '00000000-0000-4000-8000-000000000003',
      details: { callerName: 'Original caller', callbackNumber: '0400123456', reason: 'Original reason' },
    }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ saved: true, callback: storedCallback })
    expect(mocks.findCallbackReplay).toHaveBeenCalledWith(
      providerId,
      'browser:00000000-0000-4000-8000-000000000003',
      expect.objectContaining({ callerName: 'Original caller' }),
      expect.any(Object),
    )
    expect(mocks.callbackWriteLimit).not.toHaveBeenCalled()
    expect(mocks.saveCallback).not.toHaveBeenCalled()
  })

  it('returns a conflict instead of acknowledging changed callback details for the same call ID', async () => {
    mocks.saveCallback.mockResolvedValueOnce({ status: 'conflict' })

    const response = await POST(request({
      action: 'saveCallback',
      conversationId: '00000000-0000-4000-8000-000000000003',
      details: { callerName: 'Different caller', callbackNumber: '0400123456', reason: 'Changed reason' },
    }))

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'CALLBACK_IDEMPOTENCY_CONFLICT' })
    expect(mocks.saveCallback).toHaveBeenCalledWith(
      providerId,
      'browser:00000000-0000-4000-8000-000000000003',
      expect.objectContaining({ callerName: 'Different caller', reason: 'Changed reason' }),
      expect.any(Object),
    )
  })

  it('rejects callback writes when the business message action is disabled', async () => {
    mocks.businessFindUnique.mockResolvedValueOnce({
      id: 'business-for-provider',
      name: 'Provider Business',
      templateSlug: 'driving',
      isActive: true,
      capabilities: { aiReceptionist: true },
      aiConfig: { businessDescription: 'Description', openingHours: 'Mon-Fri', greetingScript: 'Hello', faq: [], allowedActions: ['book'] },
    })

    const response = await POST(request({
      action: 'saveCallback',
      conversationId: '00000000-0000-4000-8000-000000000004',
      details: { callerName: 'Sam', callbackNumber: '0400123456', reason: 'Book a lesson' },
    }))

    expect(response.status).toBe(403)
    expect(mocks.callbackWriteLimit).not.toHaveBeenCalled()
    expect(mocks.saveCallback).not.toHaveBeenCalled()
  })

  it('rejects callback writes when the provider rate limit is exhausted', async () => {
    mocks.callbackWriteLimit.mockResolvedValueOnce({
      success: false, limit: 20, remaining: 0, reset: Date.now() + 30_000,
    })

    const response = await POST(request({
      action: 'saveCallback',
      conversationId: '00000000-0000-4000-8000-000000000005',
      details: { callerName: 'Sam', callbackNumber: '0400123456', reason: 'Book a lesson' },
    }))

    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBeTruthy()
    expect(mocks.callbackWriteLimit).toHaveBeenCalledWith(`callback-write:${providerId}`)
    expect(mocks.saveCallback).not.toHaveBeenCalled()
  })

  it('fails closed if the callback write rate-limit service is unavailable', async () => {
    mocks.callbackWriteLimit.mockRejectedValueOnce(new Error('Redis unavailable'))

    const response = await POST(request({
      action: 'saveCallback',
      conversationId: '00000000-0000-4000-8000-000000000006',
      details: { callerName: 'Sam', callbackNumber: '0400123456', reason: 'Book a lesson' },
    }))

    expect(response.status).toBe(503)
    expect(mocks.saveCallback).not.toHaveBeenCalled()
  })

  it('fails closed when Upstash returns its bounded timeout success response', async () => {
    mocks.callbackWriteLimit.mockResolvedValueOnce({
      success: true, reason: 'timeout', limit: 0, remaining: 0, reset: 0,
    })

    const response = await POST(request({
      action: 'saveCallback',
      conversationId: '00000000-0000-4000-8000-000000000008',
      details: { callerName: 'Sam', callbackNumber: '0400123456', reason: 'Book a lesson' },
    }))

    expect(response.status).toBe(503)
    expect(mocks.saveCallback).not.toHaveBeenCalled()
  })

  it('rejects callback writes when the authenticated user does not own the session provider', async () => {
    mocks.providerFindUnique.mockResolvedValueOnce({
      id: providerId,
      userId: 'different-user',
      name: 'Provider',
      hourlyRate: 80,
      subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED',
      isActive: true,
    })

    const response = await POST(request({
      action: 'saveCallback',
      conversationId: '00000000-0000-4000-8000-000000000007',
      providerId: 'attacker-selected-provider',
      details: { callerName: 'Sam', callbackNumber: '0400123456', reason: 'Book a lesson' },
    }))

    expect(response.status).toBe(403)
    expect(mocks.businessFindUnique).not.toHaveBeenCalled()
    expect(mocks.callbackWriteLimit).not.toHaveBeenCalled()
    expect(mocks.saveCallback).not.toHaveBeenCalled()
  })
})
