import { test, expect, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { encode } from 'next-auth/jwt'
import { randomUUID } from 'crypto'

const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3010'
const testSecret = process.env.NEXTAUTH_SECRET || 'local-receptionist-e2e-secret-only'
const db = new PrismaClient()
const fixture = {
  userA: `e2e-user-a-${randomUUID()}`,
  providerA: `e2e-provider-a-${randomUUID()}`,
  businessA: `e2e-business-a-${randomUUID()}`,
  userB: `e2e-user-b-${randomUUID()}`,
  providerB: `e2e-provider-b-${randomUUID()}`,
  businessB: `e2e-business-b-${randomUUID()}`,
}

async function createProvider(userId: string, providerId: string, businessId: string, label: string) {
  const email = `${userId}@example.test`
  await db.user.create({ data: { id: userId, email, name: label, role: 'provider' } })
  await db.business.create({
    data: {
      id: businessId,
      name: `${label} Driving`,
      supportEmail: email,
      templateSlug: 'driving',
      subscriptionTier: 'PRO',
      paymentModel: 'marketplace',
      aiConfig: {
        create: {
          businessDescription: 'Local browser receptionist test fixture',
          allowedActions: ['book', 'cancel', 'reschedule', 'message'],
        },
      },
    },
  })
  await db.provider.create({
    data: {
      id: providerId,
      userId,
      businessId,
      name: label,
      phone: '0400000000',
      hourlyRate: 80,
      subscriptionTier: 'PRO',
      subscriptionStatus: 'ACTIVE',
      businessModel: 'MARKETPLACE',
      paymentMode: 'PLATFORM',
      approvalStatus: 'APPROVED',
      isActive: true,
    },
  })
  await db.user.update({ where: { id: userId }, data: { providerId } })
}

async function signInAsProvider(page: Page, userId: string, providerId: string) {
  const token = await encode({
    secret: testSecret,
    token: {
      sub: userId,
      role: 'provider',
      providerId,
      customerId: null,
      businessType: 'driving',
      paymentModel: 'marketplace',
      lastActivity: Math.floor(Date.now() / 1000),
    },
  })
  await page.context().addCookies([{
    name: 'next-auth.session-token',
    value: token,
    url: baseURL,
    httpOnly: true,
    sameSite: 'Lax',
  }])
  await page.goto('/dashboard/callbacks/receptionist')
  await expect(page.getByRole('heading', { name: 'Test receptionist' })).toBeVisible()
}

function receptionistApi(page: Page, persistCallbacks = false) {
  return page.route('**/api/voice/browser', async route => {
    const body = route.request().postDataJSON() as Record<string, any>
    if (persistCallbacks && body.action === 'saveCallback') return route.continue()
    if (body.action === 'chat') {
      const message = body.messages.at(-1).content.toLowerCase()
      if (message.includes('cancel') && !body.identity) {
        return route.fulfill({ json: { reply: 'Verify your booking email first.', card: { type: 'verification', email: 'customer@example.test', purpose: 'cancel' } } })
      }
      if (message.includes('reschedule') && !body.identity) {
        return route.fulfill({ json: { reply: 'Verify your booking email first.', card: { type: 'verification', email: 'customer@example.test', purpose: 'reschedule' } } })
      }
      if (message.includes('cancel')) {
        return route.fulfill({ json: { reply: 'Review cancellation.', card: { type: 'cancellation', booking: { id: 'e2e-booking', status: 'CONFIRMED', startTime: '2027-02-11T01:00:00Z', duration: 60, pickupAddress: '10 Lake Street' } } } })
      }
      if (message.includes('reschedule')) {
        return route.fulfill({ json: { reply: 'Review new time.', card: { type: 'reschedule', booking: { id: 'e2e-booking', status: 'CONFIRMED', startTime: '2027-02-11T01:00:00Z', duration: 60, pickupAddress: '10 Lake Street' }, newDate: '2027-02-12', newTime: '11:00' } } })
      }
      if (message.includes('callback')) {
        return route.fulfill({ json: { reply: 'Review callback.', card: { type: 'callback', details: { callerName: 'Sam Client', callbackNumber: '0400123456', reason: 'Ask about lesson availability' } } } })
      }
      return route.fulfill({ json: { reply: 'Review booking.', card: {
        type: 'booking', idempotencyId: '00000000-0000-4000-8000-000000000001',
        details: { packageType: 'CUSTOM', hours: 1, lessons: [{ date: '2027-02-10', time: '09:00', pickup: '10 Lake Street, Perth' }], name: 'Alex Client', email: 'alex@example.test', phone: '0400123456' },
        package: { name: 'Single lesson', hours: 1, priceWithFee: 80 },
      } } })
    }
    if (body.action === 'book') return route.fulfill({ json: { status: 'PENDING_PAYMENT', bookingId: 'e2e-booking', total: 80, message: 'Booking accepted.' } })
    if (body.action === 'saveCallback') return route.fulfill({ json: { saved: true } })
    if (body.action === 'sendOtp') return route.fulfill({ json: { success: true, verificationId: '00000000-0000-4000-8000-000000000002' } })
    if (body.action === 'confirmOtp') {
      const purpose = body.purpose === 'reschedule' ? 'reschedule.' : 'cancel.'
      return route.fulfill({ json: { valid: true, purpose: body.purpose, verificationToken: purpose + 'e'.repeat(64) } })
    }
    if (body.action === 'cancel') return route.fulfill({ json: { success: true, refund: { percentage: 50, amount: 40 } } })
    if (body.action === 'reschedule') return route.fulfill({ json: { success: true } })
    return route.fulfill({ status: 400, json: { error: 'Unexpected receptionist action.' } })
  })
}

test.beforeAll(async () => {
  await createProvider(fixture.userA, fixture.providerA, fixture.businessA, 'E2E Provider A')
  await createProvider(fixture.userB, fixture.providerB, fixture.businessB, 'E2E Provider B')
  await db.voiceCallback.createMany({
    data: [
      { providerId: fixture.providerA, callId: 'e2e-callback-a', callerName: 'Customer A', callbackNumber: '0400000001', reason: 'Provider A request' },
      { providerId: fixture.providerB, callId: 'e2e-callback-b', callerName: 'Customer B', callbackNumber: '0400000002', reason: 'Provider B private request' },
    ],
  })
})

test.afterAll(async () => {
  await db.provider.deleteMany({ where: { id: { in: [fixture.providerA, fixture.providerB] } } })
  await db.business.deleteMany({ where: { id: { in: [fixture.businessA, fixture.businessB] } } })
  await db.user.deleteMany({ where: { id: { in: [fixture.userA, fixture.userB] } } })
  await db.$disconnect()
})

test('provider dashboard completes the browser receptionist booking, callback, cancellation OTP and reschedule flows', async ({ page }) => {
  await receptionistApi(page, true)
  await signInAsProvider(page, fixture.userA, fixture.providerA)

  await page.getByLabel('Your reply').fill('Book a driving lesson')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByRole('heading', { name: 'Confirm lesson booking' })).toBeVisible()
  await page.getByRole('button', { name: 'Submit booking' }).click()
  await expect(page.getByText('Booking reference: e2e-booking')).toBeVisible()

  await page.reload()
  await page.getByLabel('Your reply').fill('I need a callback')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByRole('heading', { name: 'Confirm callback request' })).toBeVisible()
  const saveResponse = page.waitForResponse(response =>
    response.url().endsWith('/api/voice/browser') && response.request().postDataJSON()?.action === 'saveCallback',
  )
  await page.getByRole('button', { name: 'Save callback' }).click()
  const saved = await saveResponse
  expect(saved.status(), await saved.text()).toBe(200)
  await expect(page.getByText('The callback request was saved.')).toBeVisible()
  await page.getByRole('link', { name: 'View callback inbox' }).click()
  await expect(page.getByText('Ask about lesson availability')).toBeVisible()
  await expect(page.getByText('Provider B private request')).toHaveCount(0)

  for (const action of ['cancel', 'reschedule'] as const) {
    await page.goto('/dashboard/callbacks/receptionist')
    await page.getByLabel('Your reply').fill(`I need to ${action} my lesson`)
    await page.getByRole('button', { name: 'Send' }).click()
    await page.getByRole('button', { name: 'Send code' }).click()
    await page.getByLabel('Verification code').fill('123456')
    await page.getByRole('button', { name: 'Verify email' }).click()
    await page.getByLabel('Your reply').fill(`Please ${action} my booking`)
    await page.getByRole('button', { name: 'Send' }).click()
    const confirmButton = action === 'cancel' ? 'Cancel booking' : 'Confirm reschedule'
    await page.getByRole('button', { name: confirmButton }).click()
    await expect(page.getByRole('status')).toContainText(action === 'cancel' ? 'Booking cancelled' : 'Booking rescheduled successfully')
  }
})

test('callback inbox shows only the signed-in provider’s callbacks', async ({ page }) => {
  await signInAsProvider(page, fixture.userA, fixture.providerA)
  await page.goto('/dashboard/callbacks')
  await expect(page.getByText('Provider A request')).toBeVisible()
  await expect(page.getByText('Provider B private request')).toHaveCount(0)
})
