import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { emailService } from '@/lib/services/email'
import { NextRequest } from 'next/server'
import { isValidElement, type ReactElement, type ReactNode } from 'react'

const databaseUrl = new URL(process.env.DATABASE_URL ?? '')
if (
  !['localhost', '127.0.0.1'].includes(databaseUrl.hostname) ||
  databaseUrl.port !== '5433' ||
  databaseUrl.pathname !== '/drivebook_test'
) {
  throw new Error('Refusing to run receptionist integration tests outside localhost:5433/drivebook_test')
}

const external = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  stripeConstruct: vi.fn(),
  stripeCheckoutCreate: vi.fn(),
  stripeRefundCreate: vi.fn(),
  openAiCreate: vi.fn(),
}))
const otpStore = vi.hoisted(() => ({
  challenges: new Map<string, any>(),
  verificationTokens: new Map<string, any>(),
  serial: 0,
}))

vi.mock('next-auth', () => ({ getServerSession: external.getServerSession }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/otp/challenges', () => ({
  storeOtpChallenge: vi.fn(async (id: string, challenge: any) => {
    otpStore.challenges.set(id, challenge)
  }),
  getOtpChallenge: vi.fn(async (id: string) => {
    const challenge = otpStore.challenges.get(id)
    return challenge ?? null
  }),
  consumeOtpChallenge: vi.fn(async (id: string) => {
    const challenge = otpStore.challenges.get(id)
    otpStore.challenges.delete(id)
    return challenge && challenge.expiresAt > Date.now() ? challenge : null
  }),
  issueOtpVerificationToken: vi.fn(async (userId: string, purpose: string) => {
    otpStore.serial += 1
    const verificationToken = purpose + '.' + otpStore.serial.toString(16).padStart(64, '0')
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000)
    otpStore.verificationTokens.set(verificationToken, {
      userId,
      purpose,
      expiresAt: expiresAt.getTime(),
    })
    return { verificationToken, expiresAt }
  }),
  getPublicBookingVerificationToken: vi.fn(async (token: string) => {
    if (!/^(cancel|reschedule)\.[a-f0-9]{64}$/i.test(token)) return null
    const record = otpStore.verificationTokens.get(token)
    return record && record.expiresAt > Date.now() ? record : null
  }),
}))
vi.mock('@/lib/otp/rate-limit', () => ({
  getTrustedClientIp: (request: { headers: Headers }) =>
    request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
  checkOtpSendRateLimits: vi.fn().mockResolvedValue({ allowed: true }),
  checkOtpConfirmationIpRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  checkOtpChallengeAttemptLimit: vi.fn().mockResolvedValue({ allowed: true }),
}))
vi.mock('openai', () => ({
  default: class OpenAIMock {
    chat = { completions: { create: external.openAiCreate } }
  },
}))
vi.mock('stripe', () => ({
  default: class StripeMock {
    constructor(...args: unknown[]) {
      external.stripeConstruct(...args)
    }
    checkout = { sessions: { create: external.stripeCheckoutCreate } }
    refunds = { create: external.stripeRefundCreate }
  },
}))
vi.mock('@/lib/services/notifications', () => {
  const noop = vi.fn().mockResolvedValue(undefined)
  return {
    notifyShortNoticeBookingRequest: noop,
    notifyClientBookingPendingApproval: noop,
    notifyBookingRequest: noop,
    notifyClientBookingConfirmed: noop,
    notifyBookingRescheduled: noop,
    notifyClientBookingRescheduled: noop,
  }
})
vi.mock('@/lib/services/waiting-list-notify', () => ({
  notifyWaitingList: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/services/sms', () => ({
  smsService: { sendSMS: vi.fn().mockResolvedValue({ success: true }) },
}))

type TestUser = { id: string; email: string; name: string; phone: string }
type TestCustomer = TestUser & { customerId: string }
type TestProvider = { id: string; userId: string; businessId: string }

const emails: Array<{ to?: string; subject?: string; html?: string }> = []
const fixtureTag = randomUUID()
const providerIds: string[] = []
const businessIds: string[] = []
const userIds: string[] = []
const customerIds: string[] = []
const idempotencyKeys: string[] = []

let postReceptionist: (req: NextRequest) => Promise<Response>
let readLessonSlots: (req: NextRequest, providerId: string, date: string) => Promise<any>
let cancelPublic: (req: NextRequest, context: { params: { id: string } }) => Promise<Response>
let reschedulePublic: (req: NextRequest, context: { params: { id: string } }) => Promise<Response>
let getPublicBooking: (req: NextRequest, context: { params: { id: string } }) => Promise<Response>
let callbacksPage: () => Promise<ReactNode>
let providerA: TestProvider
let providerB: TestProvider
let bookingOwner: TestUser
let rescheduleOwner: TestCustomer
let cancelOwner: TestCustomer
let isolatedOwner: TestCustomer
let expiredOwner: TestUser
let bookedDate: string
let rescheduleDate: string
let cancelDate: string
let isolationDate: string
let browserBookingId: string
let rescheduleBookingId: string
let cancelBookingId: string
let isolatedBookingId: string
let retryCancelBookingId: string
let callbackAId: string
let callbackBId: string

function newId(prefix: string) {
  return prefix + '_' + randomUUID()
}

function emailFor(label: string) {
  return 'stage1-' + label + '-' + fixtureTag + '@example.test'
}

function perthDateAfter(days: number) {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Perth',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const part = (name: string) => parts.find(value => value.type === name)!.value
  return part('year') + '-' + part('month') + '-' + part('day')
}

function perthTime(date: string, time: string) {
  return new Date(date + 'T' + time + ':00+08:00')
}

function workingHours() {
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
  return Object.fromEntries(days.map(day => [day, [{ start: '08:00', end: '18:00' }]]))
}

async function createProvider(label: string): Promise<TestProvider> {
  const userId = newId('provider_user')
  const businessId = newId('business')
  const providerId = newId('provider')
  userIds.push(userId)
  businessIds.push(businessId)
  providerIds.push(providerId)

  await prisma.user.create({
    data: { id: userId, email: emailFor(label + '-provider'), name: label + ' Provider', role: 'PROVIDER' },
  })
  await prisma.business.create({
    data: {
      id: businessId,
      name: 'Stage 1 ' + label,
      supportEmail: emailFor(label + '-support'),
      phone: '+61855550000',
      timezone: 'Australia/Perth',
      templateSlug: 'driving',
      subscriptionTier: 'PRO',
      isActive: true,
      paymentModel: 'marketplace',
      aiConfig: {
        create: {
          businessDescription: 'Isolated Stage 1 integration fixture.',
          greetingScript: 'How can I help?',
          allowedActions: ['book', 'cancel', 'reschedule', 'message'],
          faq: [],
        },
      },
    },
  })
  await prisma.provider.create({
    data: {
      id: providerId,
      userId,
      businessId,
      name: 'Stage 1 ' + label,
      phone: '+61855550001',
      hourlyRate: 80,
      subscriptionTier: 'PRO',
      subscriptionStatus: 'ACTIVE',
      approvalStatus: 'APPROVED',
      isActive: true,
      acceptingBookings: true,
      documentsVerified: true,
      businessModel: 'MARKETPLACE',
      paymentMode: 'PLATFORM',
      timezone: 'Australia/Perth',
      state: 'WA',
      minAdvanceHours: 0,
      allowedDurations: [60],
      workingHours: workingHours(),
    },
  })
  return { id: providerId, userId, businessId }
}

async function createUser(label: string): Promise<TestUser> {
  const id = newId('customer_user')
  const email = emailFor(label)
  const name = 'Stage 1 ' + label
  const phone = '+614' + String(Math.floor(Math.random() * 100000000)).padStart(8, '0')
  userIds.push(id)
  await prisma.user.create({ data: { id, email, name, role: 'CLIENT' } })
  return { id, email, name, phone }
}

async function createCustomer(user: TestUser, provider: TestProvider): Promise<TestCustomer> {
  const customerId = newId('customer')
  customerIds.push(customerId)
  await prisma.customer.create({
    data: {
      id: customerId,
      userId: user.id,
      businessId: provider.businessId,
      preferredProviderId: provider.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      defaultPickupAddress: '1 Test Street, Perth WA',
    },
  })
  return { ...user, customerId }
}

async function createBooking(
  provider: TestProvider,
  customer: TestCustomer,
  date: string,
  time: string,
) {
  return prisma.booking.create({
    data: {
      providerId: provider.id,
      customerId: customer.customerId,
      customerName: customer.name,
      customerPhone: customer.phone,
      customerEmail: customer.email,
      bookingType: 'LESSON',
      status: 'CONFIRMED',
      startTime: perthTime(date, time),
      endTime: new Date(perthTime(date, time).getTime() + 60 * 60 * 1000),
      duration: 60,
      price: 80,
      pickupAddress: '1 Test Street, Perth WA',
      isPaid: false,
    },
  })
}

function request(body: unknown, url = 'http://localhost/api/voice/browser') {
  return new NextRequest(url, {
    method: 'POST',
    headers: {
      origin: 'http://localhost',
      'content-type': 'application/json',
      'x-forwarded-for': '127.0.0.1',
    },
    body: JSON.stringify(body),
  })
}

function lifecycleRequest(body: unknown) {
  return new NextRequest('http://localhost/api/public/bookings/test/action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function purposeToken(purpose: 'cancel' | 'reschedule') {
  return purpose + '.' + randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '')
}

function seedVerificationToken(
  userId: string,
  verificationToken: string,
  expiresAt = Date.now() + 5 * 60 * 1000,
) {
  otpStore.verificationTokens.set(verificationToken, {
    userId,
    purpose: verificationToken.split('.')[0],
    expiresAt,
  })
}

function readText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(child => readText(child as ReactNode)).join(' ')
  if (!isValidElement(node)) return ''
  return readText((node as ReactElement<{ children?: ReactNode }>).props.children)
}

function findForm(node: ReactNode): ReactElement<any> | undefined {
  if (Array.isArray(node)) return node.map(child => findForm(child as ReactNode)).find(Boolean)
  if (!isValidElement(node)) return undefined
  const element = node as ReactElement<{ children?: ReactNode }>
  if (element.type === 'form') return element
  return findForm(element.props.children)
}

async function asProvider(provider: TestProvider, body: unknown) {
  external.getServerSession.mockResolvedValue({
    user: { id: provider.userId, providerId: provider.id },
  })
  return postReceptionist(request(body))
}

async function otpFromEmails(startIndex: number, address: string) {
  const delivery = emails.slice(startIndex).find(message => message.to === address)
  expect(delivery, 'expected a mocked email delivery to ' + address).toBeTruthy()
  const code = (delivery?.subject + '\n' + delivery?.html).match(/\b\d{6}\b/)
  expect(code, 'expected a six digit OTP in mocked email').toBeTruthy()
  return code![0]
}

async function sendAndConfirmOtp(user: TestUser, purpose: 'cancel' | 'reschedule') {
  const startIndex = emails.length
  const sent = await asProvider(providerA, { action: 'sendOtp', email: user.email, purpose })
  const sentBody = await sent.json()
  expect(sent.status).toBe(200)
  expect(sentBody.success).toBe(true)
  const code = await otpFromEmails(startIndex, user.email)
  const confirmed = await asProvider(providerA, {
    action: 'confirmOtp',
    email: user.email,
    verificationId: sentBody.verificationId,
    code,
    purpose,
  })
  const confirmation = await confirmed.json()
  expect(confirmed.status).toBe(200)
  expect(confirmation.valid).toBe(true)
  return confirmation.verificationToken as string
}

describe('Stage 1 browser receptionist against isolated DriveBook services', () => {
  beforeAll(async () => {
    otpStore.challenges.clear()
    otpStore.verificationTokens.clear()
    otpStore.serial = 0
    const database = await prisma.$queryRawUnsafe<Array<{ name: string }>>('SELECT current_database() AS name')
    expect(database[0]?.name).toBe('drivebook_test')

    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local_stage1_only')
    vi.stubEnv('OTP_HASH_SECRET', 'stage1-test-secret-not-for-production')
    vi.stubEnv('OPENAI_API_KEY', 'stage1-mocked-openai-only')
    vi.mocked(emailService.sendGenericEmail).mockImplementation(async (message: any) => {
      emails.push(message)
    })

    const browserRoute = await import('@/app/api/voice/browser/route')
    const receptionistServices = await import('@/lib/voice/browser-lesson')
    const cancelRoute = await import('@/app/api/public/bookings/[id]/cancel/route')
    const rescheduleRoute = await import('@/app/api/public/bookings/[id]/reschedule/route')
    const publicBookingRoute = await import('@/app/api/public/bookings/[id]/route')
    const callbackPage = await import('@/app/dashboard/callbacks/page')
    postReceptionist = browserRoute.POST
    readLessonSlots = receptionistServices.readLessonSlots
    cancelPublic = cancelRoute.POST
    reschedulePublic = rescheduleRoute.POST
    getPublicBooking = publicBookingRoute.GET
    callbacksPage = callbackPage.default

    providerA = await createProvider('Provider-A')
    providerB = await createProvider('Provider-B')
    bookingOwner = await createUser('booking-owner')
    rescheduleOwner = await createCustomer(await createUser('reschedule-owner'), providerA)
    cancelOwner = await createCustomer(await createUser('cancel-owner'), providerA)
    isolatedOwner = await createCustomer(await createUser('provider-b-customer'), providerB)
    expiredOwner = await createUser('expired-otp-owner')

    bookedDate = perthDateAfter(14)
    rescheduleDate = perthDateAfter(21)
    cancelDate = perthDateAfter(21)
    isolationDate = perthDateAfter(21)

    const rescheduleBooking = await createBooking(providerA, rescheduleOwner, rescheduleDate, '09:00')
    rescheduleBookingId = rescheduleBooking.id
    const cancelBooking = await createBooking(providerA, cancelOwner, cancelDate, '13:00')
    cancelBookingId = cancelBooking.id
    const retryCancelBooking = await createBooking(providerA, cancelOwner, cancelDate, '14:30')
    retryCancelBookingId = retryCancelBooking.id
    const isolatedBooking = await createBooking(providerB, isolatedOwner, isolationDate, '09:00')
    isolatedBookingId = isolatedBooking.id
  }, 30000)

  afterAll(async () => {
    try {
      if (providerIds.length) {
        await prisma.voiceCallback.deleteMany({ where: { providerId: { in: providerIds } } })
        await prisma.slotReservation.deleteMany({ where: { providerId: { in: providerIds } } })
        await prisma.transaction.deleteMany({ where: { providerId: { in: providerIds } } })
        await prisma.booking.deleteMany({ where: { providerId: { in: providerIds } } })
      }
      if (idempotencyKeys.length) {
        await prisma.bookingIdempotencyKey.deleteMany({ where: { key: { in: idempotencyKeys } } })
      }
      if (userIds.length) {
        await prisma.customer.deleteMany({ where: { userId: { in: userIds } } })
      }
      if (customerIds.length) {
        await prisma.customer.deleteMany({ where: { id: { in: customerIds } } })
      }
      if (providerIds.length) {
        await prisma.provider.deleteMany({ where: { id: { in: providerIds } } })
      }
      if (businessIds.length) {
        await prisma.business.deleteMany({ where: { id: { in: businessIds } } })
      }
      if (userIds.length) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } })
      }
    } finally {
      otpStore.challenges.clear()
      otpStore.verificationTokens.clear()
      vi.unstubAllEnvs()
      await prisma.$disconnect()
    }
  }, 30000)

  it('creates one real booking, pins it to the provider and customer, and removes the slot', async () => {
    const proposal = {
      packageType: 'CUSTOM',
      hours: 1,
      includeTestPackage: false,
      lessons: [{ date: bookedDate, time: '15:00', pickup: '1 Test Street, Perth WA' }],
      name: bookingOwner.name,
      email: bookingOwner.email,
      phone: bookingOwner.phone,
    }
    const availabilityRequest = new NextRequest('http://localhost/')
    const before = await readLessonSlots(availabilityRequest, providerA.id, bookedDate)
    expect(before.slots.some((slot: any) => slot.time === '15:00')).toBe(true)

    const idempotencyId = randomUUID()
    const idempotencyKey = 'browser-receptionist:' + idempotencyId
    idempotencyKeys.push(idempotencyKey)
    const initialEmailCount = emails.length
    const firstAttempt = await asProvider(providerA, {
      action: 'book',
      conversationId: randomUUID(),
      idempotencyId,
      details: proposal,
    })
    const ownershipPrompt = await firstAttempt.json()
    expect(firstAttempt.status, JSON.stringify(ownershipPrompt)).toBe(200)
    expect(ownershipPrompt.requiresOwnershipOtp).toBe(true)

    const ownershipCode = await otpFromEmails(initialEmailCount, bookingOwner.email)
    const ownershipConfirm = await asProvider(providerA, {
      action: 'confirmBookingOtp',
      email: bookingOwner.email,
      code: ownershipCode,
    })
    const ownershipToken = await ownershipConfirm.json()
    expect(ownershipConfirm.status).toBe(200)
    expect(ownershipToken.success).toBe(true)
    expect(typeof ownershipToken.token).toBe('string')

    const created = await asProvider(providerA, {
      action: 'book',
      conversationId: randomUUID(),
      idempotencyId,
      details: proposal,
      emailOwnershipToken: ownershipToken.token,
    })
    const createBody = await created.json()
    expect(created.status).toBe(200)
    expect(createBody.bookingId).toBeTruthy()
    expect(createBody.status).toBe('PENDING_PAYMENT')
    expect(createBody.checkoutUrl).toMatch(/\/booking\/[^/]+\/payment\?token=/)
    browserBookingId = createBody.bookingId

    const persisted = await prisma.booking.findUnique({
      where: { id: browserBookingId },
      include: { customer: true },
    })
    expect(persisted).toMatchObject({
      providerId: providerA.id,
      customerName: bookingOwner.name,
      customerPhone: bookingOwner.phone,
      pickupAddress: '1 Test Street, Perth WA',
      duration: 60,
      status: 'PENDING_PAYMENT',
      isPaid: false,
    })
    expect(persisted?.startTime?.getTime()).toBe(perthTime(bookedDate, '15:00').getTime())
    expect(persisted?.customer?.userId).toBe(bookingOwner.id)
    expect(persisted?.customer?.email).toBe(bookingOwner.email)
    expect(persisted?.isPackageBooking).toBe(false)
    expect(Number(persisted?.packageHours)).toBe(1)

    const replay = await asProvider(providerA, {
      action: 'book',
      conversationId: randomUUID(),
      idempotencyId,
      details: proposal,
    })
    expect(replay.status).toBe(200)
    expect((await replay.json()).bookingId).toBe(browserBookingId)
    expect(await prisma.booking.count({
      where: { providerId: providerA.id, customer: { is: { userId: bookingOwner.id } } },
    })).toBe(1)

    const after = await readLessonSlots(availabilityRequest, providerA.id, bookedDate)
    expect(after.slots.some((slot: any) => slot.time === '15:00')).toBe(false)
    expect(external.stripeCheckoutCreate).not.toHaveBeenCalled()
    expect(external.stripeRefundCreate).not.toHaveBeenCalled()
  }, 60000)

  it('keeps password-reset state intact while verifying OTP and persisting a reschedule once', async () => {
    const resetToken = 'password-reset-test-' + randomUUID()
    const resetTokenExpiry = new Date(Date.now() + 30 * 60 * 1000)
    await prisma.user.update({
      where: { id: rescheduleOwner.id },
      data: { resetToken, resetTokenExpiry },
    })
    const emailCount = emails.length
    const sent = await asProvider(providerA, {
      action: 'sendOtp',
      email: rescheduleOwner.email,
      purpose: 'reschedule',
    })
    const sendBody = await sent.json()
    expect(sent.status).toBe(200)
    expect(sendBody.success).toBe(true)
    expect(await prisma.user.findUnique({
      where: { id: rescheduleOwner.id },
      select: { resetToken: true, resetTokenExpiry: true },
    })).toEqual({ resetToken, resetTokenExpiry })
    const code = await otpFromEmails(emailCount, rescheduleOwner.email)

    const wrongCode = code === '000000' ? '000001' : '000000'
    const rejected = await asProvider(providerA, {
      action: 'confirmOtp',
      email: rescheduleOwner.email,
      verificationId: sendBody.verificationId,
      code: wrongCode,
      purpose: 'reschedule',
    })
    expect(rejected.status).toBe(400)
    expect((await rejected.json()).valid).toBe(false)

    const confirmed = await asProvider(providerA, {
      action: 'confirmOtp',
      email: rescheduleOwner.email,
      verificationId: sendBody.verificationId,
      code,
      purpose: 'reschedule',
    })
    const confirmation = await confirmed.json()
    expect(confirmed.status).toBe(200)
    expect(confirmation.valid).toBe(true)
    expect(otpStore.verificationTokens.has(confirmation.verificationToken)).toBe(true)
    expect(await prisma.user.findUnique({
      where: { id: rescheduleOwner.id },
      select: { resetToken: true, resetTokenExpiry: true },
    })).toEqual({ resetToken, resetTokenExpiry })

    const oldStart = perthTime(rescheduleDate, '09:00')
    const rescheduled = await asProvider(providerA, {
      action: 'reschedule',
      bookingId: rescheduleBookingId,
      newDate: rescheduleDate,
      newTime: '10:30',
      identity: { email: rescheduleOwner.email, verificationToken: confirmation.verificationToken, purpose: 'reschedule' },
    })
    const result = await rescheduled.json()
    expect(rescheduled.status).toBe(200)
    expect(result.success).toBe(true)

    const after = await prisma.booking.findUnique({ where: { id: rescheduleBookingId } })
    expect(after?.startTime?.getTime()).toBe(perthTime(rescheduleDate, '10:30').getTime())
    expect(after?.originalStartTime?.getTime()).toBe(oldStart.getTime())
    expect(after?.rescheduleCount).toBe(1)
    expect(after?.rescheduledFrom).toBeTruthy()
    expect(await prisma.booking.count({
      where: { providerId: providerA.id, customerId: rescheduleOwner.customerId },
    })).toBe(1)
    expect(otpStore.verificationTokens.has(confirmation.verificationToken)).toBe(false)
    expect(await prisma.user.findUnique({
      where: { id: rescheduleOwner.id },
      select: { resetToken: true, resetTokenExpiry: true },
    })).toEqual({ resetToken, resetTokenExpiry })

    const retry = await asProvider(providerA, {
      action: 'reschedule',
      bookingId: rescheduleBookingId,
      newDate: rescheduleDate,
      newTime: '10:30',
      identity: { email: rescheduleOwner.email, verificationToken: confirmation.verificationToken, purpose: 'reschedule' },
    })
    expect(retry.status).toBe(403)
    const unchanged = await prisma.booking.findUnique({ where: { id: rescheduleBookingId } })
    expect(unchanged?.startTime?.getTime()).toBe(perthTime(rescheduleDate, '10:30').getTime())
    expect(unchanged?.rescheduleCount).toBe(1)
    expect(external.stripeRefundCreate).not.toHaveBeenCalled()
  }, 60000)

  it('does not allow Provider A to cancel Provider B customer bookings', async () => {
    const proof = purposeToken('cancel')
    seedVerificationToken(isolatedOwner.id, proof)
    const before = await prisma.booking.findUnique({ where: { id: isolatedBookingId } })
    const response = await asProvider(providerA, {
      action: 'cancel',
      bookingId: isolatedBookingId,
      identity: { email: isolatedOwner.email, verificationToken: proof, purpose: 'cancel' },
    })
    expect(response.status).toBe(404)
    expect((await response.json()).error).toMatch(/does not belong/i)
    const after = await prisma.booking.findUnique({ where: { id: isolatedBookingId } })
    expect(after?.providerId).toBe(providerB.id)
    expect(after?.status).toBe(before?.status)
    expect(after?.startTime?.getTime()).toBe(before?.startTime?.getTime())
  })

  it('does not treat a login OTP as authorization to read full booking details', async () => {
    const loginToken = 'login.' + randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '')
    seedVerificationToken(rescheduleOwner.id, loginToken)
    const loginResponse = await getPublicBooking(new NextRequest(
      'http://localhost/api/public/bookings/' + rescheduleBookingId,
      { headers: { 'x-verification-token': loginToken } },
    ), { params: { id: rescheduleBookingId } })
    expect(loginResponse.status).toBe(401)

    const bookingToken = purposeToken('cancel')
    seedVerificationToken(rescheduleOwner.id, bookingToken)
    const bookingResponse = await getPublicBooking(new NextRequest(
      'http://localhost/api/public/bookings/' + rescheduleBookingId,
      { headers: { 'x-verification-token': bookingToken } },
    ), { params: { id: rescheduleBookingId } })
    expect(bookingResponse.status).toBe(200)
  })

  it('rejects direct cancellation without OTP even when email and phone match', async () => {
    const before = await prisma.booking.findUnique({ where: { id: cancelBookingId } })
    const response = await cancelPublic(lifecycleRequest({
      email: cancelOwner.email,
      phone: cancelOwner.phone,
      reason: 'security test',
    }), { params: { id: cancelBookingId } })
    expect(response.status).toBe(401)
    expect((await prisma.booking.findUnique({ where: { id: cancelBookingId } }))?.status).toBe(before?.status)
  })

  it('rejects invalid, expired, wrong-purpose, and mismatched-owner tokens on the public lifecycle routes', async () => {
    const invalidStored = purposeToken('cancel')
    const invalidPresented = purposeToken('cancel')
    seedVerificationToken(cancelOwner.id, invalidStored)
    const invalid = await cancelPublic(lifecycleRequest({
      email: cancelOwner.email, verificationToken: invalidPresented,
    }), { params: { id: cancelBookingId } })
    expect(invalid.status).toBe(403)

    const rescheduleToken = purposeToken('reschedule')
    seedVerificationToken(cancelOwner.id, rescheduleToken)
    const wrongPurpose = await cancelPublic(lifecycleRequest({
      email: cancelOwner.email, verificationToken: rescheduleToken,
    }), { params: { id: cancelBookingId } })
    expect(wrongPurpose.status).toBe(403)

    const expiredToken = purposeToken('cancel')
    seedVerificationToken(cancelOwner.id, expiredToken, Date.now() - 1000)
    const expired = await cancelPublic(lifecycleRequest({
      email: cancelOwner.email, verificationToken: expiredToken,
    }), { params: { id: cancelBookingId } })
    expect(expired.status).toBe(403)

    const otherOwnerToken = purposeToken('cancel')
    seedVerificationToken(isolatedOwner.id, otherOwnerToken)
    const mismatchedOwner = await cancelPublic(lifecycleRequest({
      email: isolatedOwner.email, verificationToken: otherOwnerToken,
    }), { params: { id: cancelBookingId } })
    expect(mismatchedOwner.status).toBe(403)

    expect((await prisma.booking.findUnique({ where: { id: cancelBookingId } }))?.status).toBe('CONFIRMED')
  })

  it('rejects direct rescheduling without a token and with a cancel-purpose token', async () => {
    const before = await prisma.booking.findUnique({ where: { id: rescheduleBookingId } })
    const noToken = await reschedulePublic(lifecycleRequest({
      email: rescheduleOwner.email,
      phone: rescheduleOwner.phone,
      newDate: rescheduleDate,
      newTime: '11:30',
    }), { params: { id: rescheduleBookingId } })
    expect(noToken.status).toBe(401)

    const cancelToken = purposeToken('cancel')
    seedVerificationToken(rescheduleOwner.id, cancelToken)
    const wrongPurpose = await reschedulePublic(lifecycleRequest({
      email: rescheduleOwner.email,
      verificationToken: cancelToken,
      newDate: rescheduleDate,
      newTime: '11:30',
    }), { params: { id: rescheduleBookingId } })
    expect(wrongPurpose.status).toBe(403)
    expect((await prisma.booking.findUnique({ where: { id: rescheduleBookingId } }))?.startTime?.getTime())
      .toBe(before?.startTime?.getTime())
  })

  it('cancels an unpaid booking once and consumes the verified token without issuing a refund', async () => {
    const verificationToken = await sendAndConfirmOtp(cancelOwner, 'cancel')
    const response = await asProvider(providerA, {
      action: 'cancel',
      bookingId: cancelBookingId,
      identity: { email: cancelOwner.email, verificationToken, purpose: 'cancel' },
    })
    const result = await response.json()
    expect(response.status).toBe(200)
    expect(result.success).toBe(true)
    expect(result.booking.status).toBe('CANCELLED')

    const persisted = await prisma.booking.findUnique({ where: { id: cancelBookingId } })
    expect(persisted?.status).toBe('CANCELLED')
    expect(persisted?.cancelledAt).toBeTruthy()
    expect(persisted?.isPaid).toBe(false)
    expect(otpStore.verificationTokens.has(verificationToken)).toBe(false)

    const reused = await cancelPublic(lifecycleRequest({
      email: cancelOwner.email,
      verificationToken,
      reason: 'reuse test',
    }), { params: { id: retryCancelBookingId } })
    expect(reused.status).toBe(403)
    expect((await prisma.booking.findUnique({ where: { id: retryCancelBookingId } }))?.status).toBe('CONFIRMED')

    const retry = await asProvider(providerA, {
      action: 'cancel',
      bookingId: cancelBookingId,
      identity: { email: cancelOwner.email, verificationToken, purpose: 'cancel' },
    })
    expect(retry.status).toBe(403)
    expect((await prisma.booking.findUnique({ where: { id: cancelBookingId } }))?.status).toBe('CANCELLED')
    expect(external.stripeRefundCreate).not.toHaveBeenCalled()
  }, 60000)

  it('does not allow Provider A to reschedule Provider B customer bookings', async () => {
    const proof = purposeToken('reschedule')
    seedVerificationToken(isolatedOwner.id, proof)
    const before = await prisma.booking.findUnique({ where: { id: isolatedBookingId } })
    const response = await asProvider(providerA, {
      action: 'reschedule',
      bookingId: isolatedBookingId,
      newDate: isolationDate,
      newTime: '11:00',
      identity: { email: isolatedOwner.email, verificationToken: proof, purpose: 'reschedule' },
    })
    expect(response.status).toBe(404)
    const after = await prisma.booking.findUnique({ where: { id: isolatedBookingId } })
    expect(after?.providerId).toBe(providerB.id)
    expect(after?.status).toBe(before?.status)
    expect(after?.startTime?.getTime()).toBe(before?.startTime?.getTime())
  })

  it('does not expose Provider B bookings or customer records through Provider A lookup', async () => {
    const proof = purposeToken('cancel')
    seedVerificationToken(isolatedOwner.id, proof)
    external.openAiCreate
      .mockResolvedValueOnce({
        choices: [{ message: { role: 'assistant', tool_calls: [{
          id: 'lookup-provider-isolation',
          type: 'function',
          function: { name: 'lookupBookings', arguments: '{}' },
        }] } }],
      })
      .mockResolvedValueOnce({ choices: [{ message: { role: 'assistant', content: 'No matching bookings.' } }] })

    const response = await asProvider(providerA, {
      action: 'chat',
      identity: { email: isolatedOwner.email, verificationToken: proof, purpose: 'cancel' },
      messages: [{ role: 'user', content: 'Show my bookings.' }],
    })
    expect(response.status).toBe(200)
    expect((await response.json()).reply).toBe('No matching bookings.')

    const toolMessages = external.openAiCreate.mock.calls[1][0].messages
      .filter((message: any) => message.role === 'tool')
    expect(toolMessages).toHaveLength(1)
    expect(JSON.parse(toolMessages[0].content)).toEqual({ bookings: [] })
  })

  it('isolates real callback creation, inbox reads, and mark-handled updates by provider', async () => {
    const conversationA = randomUUID()
    const conversationB = randomUUID()
    callbackAId = 'browser:' + conversationA
    callbackBId = 'browser:' + conversationB

    const savedA = await asProvider(providerA, {
      action: 'saveCallback',
      conversationId: conversationA,
      details: { callerName: 'Provider A Callback', callbackNumber: '0400111000', reason: 'A request' },
    })
    const savedB = await asProvider(providerB, {
      action: 'saveCallback',
      conversationId: conversationB,
      details: { callerName: 'Provider B Callback', callbackNumber: '0400222000', reason: 'B request' },
    })
    expect(savedA.status).toBe(200)
    expect(savedB.status).toBe(200)
    expect(await prisma.voiceCallback.findUnique({
      where: { providerId_callId: { providerId: providerA.id, callId: callbackAId } },
    })).toMatchObject({ callerName: 'Provider A Callback', handledAt: null })
    expect(await prisma.voiceCallback.findUnique({
      where: { providerId_callId: { providerId: providerB.id, callId: callbackBId } },
    })).toMatchObject({ callerName: 'Provider B Callback', handledAt: null })

    external.getServerSession.mockResolvedValue({ user: { id: providerA.userId, providerId: providerA.id } })
    const page = await callbacksPage()
    const pageText = readText(page)
    expect(pageText).toContain('Provider A Callback')
    expect(pageText).not.toContain('Provider B Callback')

    const form = findForm(page)
    const action = form?.props.action
    expect(typeof action).toBe('function')
    const markForeign = new FormData()
    markForeign.set('callId', callbackBId)
    await (action as (form: FormData) => Promise<void>)(markForeign)
    expect((await prisma.voiceCallback.findUnique({
      where: { providerId_callId: { providerId: providerB.id, callId: callbackBId } },
    }))?.handledAt).toBeNull()

    const markOwn = new FormData()
    markOwn.set('callId', callbackAId)
    await (action as (form: FormData) => Promise<void>)(markOwn)
    expect((await prisma.voiceCallback.findUnique({
      where: { providerId_callId: { providerId: providerA.id, callId: callbackAId } },
    }))?.handledAt).toBeTruthy()
    expect((await prisma.voiceCallback.findUnique({
      where: { providerId_callId: { providerId: providerB.id, callId: callbackBId } },
    }))?.handledAt).toBeNull()
  })

  it('rejects an expired OTP challenge against its stored expiry timestamp', async () => {
    const emailCount = emails.length
    const sent = await asProvider(providerA, {
      action: 'sendOtp',
      email: expiredOwner.email,
      purpose: 'cancel',
    })
    const sendBody = await sent.json()
    expect(sent.status).toBe(200)
    const code = await otpFromEmails(emailCount, expiredOwner.email)
    const challenge = otpStore.challenges.get(sendBody.verificationId)
    otpStore.challenges.set(sendBody.verificationId, { ...challenge, expiresAt: Date.now() - 1000 })

    const expired = await asProvider(providerA, {
      action: 'confirmOtp',
      email: expiredOwner.email,
      verificationId: sendBody.verificationId,
      code,
      purpose: 'cancel',
    })
    const result = await expired.json()
    expect(expired.status).toBe(400)
    expect(result.expired).toBe(true)
    expect(result.valid).toBe(false)
  }, 60000)
})
