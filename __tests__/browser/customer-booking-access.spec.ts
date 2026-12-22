import { expect, test } from '@playwright/test'

const readToken = 'login.' + 'r'.repeat(64)
const cancelToken = 'cancel.' + 'c'.repeat(64)

test('manage booking verifies the customer before requesting booking details', async ({ page }) => {
  let detailRequests = 0
  await page.route('**/api/verifications/otp', async route => {
    expect(route.request().postDataJSON()).toMatchObject({ email: 'customer@example.test', purpose: 'login' })
    await route.fulfill({ json: { success: true, verificationId: '00000000-0000-4000-8000-000000000001' } })
  })
  await page.route('**/api/verifications/otp/confirm', async route => {
    expect(route.request().postDataJSON()).toMatchObject({
      email: 'customer@example.test',
      purpose: 'login',
      verificationId: '00000000-0000-4000-8000-000000000001',
      code: '123456',
    })
    await route.fulfill({ json: { valid: true, verificationToken: readToken } })
  })
  await page.route('**/api/public/bookings/booking-e2e', async route => {
    detailRequests += 1
    expect(route.request().headers()['x-verification-token']).toBe(readToken)
    await route.fulfill({ json: {
      bookingId: 'booking-e2e',
      status: 'CONFIRMED',
      startTime: '2027-02-11T01:00:00.000Z',
      endTime: '2027-02-11T02:00:00.000Z',
      pickupLocation: '1 Customer Street',
      price: 80,
      isPackageBooking: false,
      customer: { name: 'Verified Customer', email: 'customer@example.test', phone: '0400111222' },
      provider: { name: 'Instructor One', email: 'instructor@example.test', phone: '0400999888' },
    } })
  })

  await page.goto('/manage-booking?id=booking-e2e')
  await expect(page.getByText('Booking Details')).toHaveCount(0)
  expect(detailRequests).toBe(0)

  await page.getByLabel('Email or phone used for this booking').fill('customer@example.test')
  await page.getByRole('button', { name: 'Send verification code' }).click()
  await expect(page.getByRole('status')).toContainText('If the contact belongs')
  await page.getByLabel('Verification code').fill('123456')
  await page.getByRole('button', { name: 'Verify and view booking' }).click()

  await expect(page.getByText('Booking Details')).toBeVisible()
  await expect(page.getByText('1 Customer Street')).toBeVisible()
  await expect(page.getByText('Verified Customer')).toBeVisible()
  expect(detailRequests).toBe(1)
})

test('cancellation page hides booking and refund details until OTP verification', async ({ page }) => {
  let cancellationRequests = 0
  await page.route('**/api/verifications/otp', async route => {
    expect(route.request().postDataJSON()).toMatchObject({ email: 'customer@example.test', purpose: 'cancel' })
    await route.fulfill({ json: { success: true, verificationId: '00000000-0000-4000-8000-000000000002' } })
  })
  await page.route('**/api/verifications/otp/confirm', async route => {
    await route.fulfill({ json: { valid: true, verificationToken: cancelToken } })
  })
  await page.route('**/api/public/bookings/booking-cancel/cancellation-policy', async route => {
    expect(route.request().headers()['x-verification-token']).toBe(cancelToken)
    await route.fulfill({ json: {
      bookingId: 'booking-cancel',
      eligible: true,
      canCancel: true,
      isPendingPayment: true,
      refundPercentage: 0,
      refundAmount: 0,
      reason: 'No payment captured — booking can be released immediately',
      status: 'PENDING_PAYMENT',
    } })
  })
  await page.route('**/api/public/bookings/booking-cancel/cancel', async route => {
    cancellationRequests += 1
    expect(route.request().postDataJSON()).toMatchObject({ verificationToken: cancelToken })
    await route.fulfill({ json: { success: true, refund: { amount: 0, percentage: 0 } } })
  })

  page.on('dialog', dialog => dialog.accept())
  await page.goto('/cancel-booking/booking-cancel')
  await expect(page.getByText('Instructor One')).toHaveCount(0)
  await expect(page.getByText('Refund amount:')).toHaveCount(0)
  expect(cancellationRequests).toBe(0)

  await page.getByLabel('Email or phone').fill('customer@example.test')
  await page.getByRole('button', { name: 'Send verification code' }).click()
  await page.getByLabel('Verification code').fill('123456')
  await page.getByRole('button', { name: 'Verify and view cancellation policy' }).click()
  await expect(page.getByText('No payment has been captured for this booking.')).toBeVisible()
  expect(cancellationRequests).toBe(0)

  await page.getByRole('button', { name: 'Cancel booking' }).click()
  await expect.poll(() => cancellationRequests).toBe(1)
})
