import { describe, expect, it, vi } from 'vitest'
import { assertSessionBookingMutationAccess } from '@/lib/booking/session-booking-authorization'

function transactionUser(user: unknown) {
  return { user: { findUnique: vi.fn().mockResolvedValue(user) } }
}

describe('session booking authorization at the mutation boundary', () => {
  it('allows a provider only while the user and provider still own the booking', async () => {
    const tx = transactionUser({ id: 'provider-user', role: 'provider', providerId: 'provider-a' })
    await expect(assertSessionBookingMutationAccess(tx, {
      providerId: 'provider-a', provider: { userId: 'provider-user' },
    }, { userId: 'provider-user', mode: 'provider', expectedProviderId: 'provider-a' })).resolves.toBeUndefined()
  })

  it('rejects a provider whose assignment or booking ownership changed', async () => {
    const tx = transactionUser({ id: 'provider-user', role: 'provider', providerId: 'provider-b' })
    await expect(assertSessionBookingMutationAccess(tx, {
      providerId: 'provider-a', provider: { userId: 'provider-user' },
    }, { userId: 'provider-user', mode: 'provider', expectedProviderId: 'provider-a' }))
      .rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })

  it('allows customer self-service based on current customer ownership without receptionist entitlement', async () => {
    const tx = transactionUser({ id: 'customer-user', role: 'CLIENT', providerId: null })
    await expect(assertSessionBookingMutationAccess(tx, {
      providerId: 'provider-a', customer: { userId: 'customer-user' },
    }, { userId: 'customer-user', mode: 'customer' })).resolves.toBeUndefined()
  })

  it('rejects customer access after ownership is removed', async () => {
    const tx = transactionUser({ id: 'customer-user', role: 'CLIENT', providerId: null })
    await expect(assertSessionBookingMutationAccess(tx, {
      providerId: 'provider-a', customer: { userId: 'another-customer' },
    }, { userId: 'customer-user', mode: 'customer' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })

  it('keeps administrator authority role-bound and rejects a revoked administrator role', async () => {
    const tx = transactionUser({ id: 'admin-user', role: 'ADMIN', providerId: null })
    await expect(assertSessionBookingMutationAccess(tx, {}, {
      userId: 'admin-user', mode: 'administrator',
    })).resolves.toBeUndefined()

    tx.user.findUnique.mockResolvedValueOnce({ id: 'admin-user', role: 'CLIENT', providerId: null })
    await expect(assertSessionBookingMutationAccess(tx, {}, {
      userId: 'admin-user', mode: 'administrator',
    })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })
})
