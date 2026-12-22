import { describe, expect, it } from 'vitest'
import {
  bookingProposalSchema,
  buildBulkBookingPayload,
  hasAvailableSlot,
  onlyProviderBookings,
  providerActionEnabled,
} from '@/lib/voice/browser-workflows'

describe('provider browser receptionist workflow guards', () => {
  const proposal = {
    packageType: 'PACKAGE_6' as const,
    hours: 6,
    includeTestPackage: false,
    lessons: [
      { date: '2027-01-12', time: '09:00', pickup: '10 Lake Street, Perth' },
      { date: '2027-01-14', time: '10:30', pickup: '10 Lake Street, Perth' },
    ],
    name: 'Alex Client',
    email: 'alex@example.test',
    phone: '0400 123 456',
  }

  it('builds bulk bookings with only the server selected provider and exact lesson details', () => {
    expect(buildBulkBookingPayload('provider-session-id', proposal)).toEqual({
      providerId: 'provider-session-id',
      packageType: 'PACKAGE_6',
      hours: 6,
      includeTestPackage: false,
      bookingType: 'now',
      registrationType: 'myself',
      accountHolderName: 'Alex Client',
      accountHolderEmail: 'alex@example.test',
      accountHolderPhone: '0400123456',
      scheduledBookings: [
        { date: '2027-01-12', time: '09:00', duration: 60, pickupLocation: '10 Lake Street, Perth', pickupValidated: false },
        { date: '2027-01-14', time: '10:30', duration: 60, pickupLocation: '10 Lake Street, Perth', pickupValidated: false },
      ],
    })
  })

  it('rejects schedules exceeding purchased hours, mismatched packages, and duplicate slots', () => {
    expect(bookingProposalSchema.safeParse({
      ...proposal,
      hours: 1,
      packageType: 'CUSTOM',
    }).success).toBe(false)
    expect(bookingProposalSchema.safeParse({ ...proposal, hours: 10 }).success).toBe(false)
    expect(bookingProposalSchema.safeParse({
      ...proposal,
      lessons: [proposal.lessons[0], proposal.lessons[0]],
    }).success).toBe(false)
  })

  it('checks exact live slot times and filters lookups to the logged-in provider', () => {
    expect(hasAvailableSlot([{ time: '09:00' }, { time: '10:30' }], '10:30')).toBe(true)
    expect(hasAvailableSlot([{ time: '09:00' }], '9:00')).toBe(false)
    expect(hasAvailableSlot(undefined, '09:00')).toBe(false)

    const results = onlyProviderBookings([
      { id: 'same-provider', provider: { id: 'provider-session-id' } },
      { id: 'other-provider', provider: { id: 'unrelated-provider' } },
    ], 'provider-session-id')
    expect(results.map(item => item.id)).toEqual(['same-provider'])
  })

  it('allows only actions configured for the provider business', () => {
    expect(providerActionEnabled(['book', 'cancel'], 'cancel')).toBe(true)
    expect(providerActionEnabled(['book'], 'cancel')).toBe(false)
    expect(providerActionEnabled(null, 'book')).toBe(false)
  })
})
