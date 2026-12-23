import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  subscription: vi.fn(),
  resolveBusinessId: vi.fn(),
  phoneContext: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/middleware/subscriptionValidation', () => ({
  requireActiveSubscription: (...args: unknown[]) => mocks.subscription(...args),
}))
vi.mock('@/lib/branding/resolution', () => ({
  resolveBusinessId: (...args: unknown[]) => mocks.resolveBusinessId(...args),
}))
vi.mock('@/lib/voice/receptionist-provider-context', () => ({
  resolvePhoneReceptionistProviderContext: (...args: unknown[]) => mocks.phoneContext(...args),
}))

import {
  attachBrowserReceptionistIdentity,
  authorizeBrowserReceptionistIdentity,
  authorizeFinalReceptionistProvider,
  authorizeFinalReceptionistAction,
} from '../final-receptionist-authorization'

function database(overrides: { provider?: Record<string, unknown>; business?: Record<string, unknown> } = {}) {
  return {
    provider: {
      findUnique: vi.fn().mockResolvedValue(overrides.provider ?? {
        id: 'provider-1', userId: 'provider-user-1', subscriptionTier: 'PRO',
        approvalStatus: 'APPROVED', isActive: true,
      }),
    },
    business: {
      findUnique: vi.fn().mockResolvedValue(overrides.business ?? {
        id: 'business-1', isActive: true, templateSlug: 'driving',
        capabilities: { aiReceptionist: true }, aiConfig: { allowedActions: ['book', 'cancel'] },
      }),
    },
  }
}

describe('final receptionist provider authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.subscription.mockResolvedValue({ valid: true })
    mocks.resolveBusinessId.mockResolvedValue('business-1')
  })

  it('binds browser authorization to the authenticated provider and user identity', async () => {
    const db = database()
    const result = await authorizeBrowserReceptionistIdentity({
      providerId: 'provider-1', userId: 'provider-user-1',
    }, 'book', db)

    expect(result).toEqual({ ok: true, providerId: 'provider-1' })
    expect(db.provider.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'provider-1' },
    }))
    expect(mocks.subscription).toHaveBeenCalledWith('provider-user-1', db)
  })

  it('fails closed when current provider ownership no longer matches the session', async () => {
    const db = database({ provider: {
      id: 'provider-1', userId: 'different-user', subscriptionTier: 'PRO',
      approvalStatus: 'APPROVED', isActive: true,
    } })
    const result = await authorizeBrowserReceptionistIdentity({
      providerId: 'provider-1', userId: 'provider-user-1',
    }, 'book', db)

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(mocks.subscription).not.toHaveBeenCalled()
  })

  it('does not let request headers override attached browser identity', async () => {
    const db = database()
    const request = attachBrowserReceptionistIdentity(new Request('http://localhost', {
      headers: {
        'x-api-key': 'untrusted-model-value',
        'x-receptionist-called-number': '+61400000000',
      },
    }), { providerId: 'provider-1', userId: 'provider-user-1' })

    const result = await authorizeFinalReceptionistAction(request, 'book', db)
    expect(result).toEqual({ ok: true, providerId: 'provider-1' })
    expect(mocks.phoneContext).not.toHaveBeenCalled()
  })

  it('rejects a booking owned by a different provider', async () => {
    const request = attachBrowserReceptionistIdentity(new Request('http://localhost'), {
      providerId: 'provider-1', userId: 'provider-user-1',
    })
    const result = await authorizeFinalReceptionistProvider(request, { providerId: 'provider-2' }, 'cancel', database())

    expect(result).toMatchObject({ ok: false, status: 403 })
  })

  it('requires the internal service key for phone-side authorization', async () => {
    vi.stubEnv('VOICE_SERVICE_API_KEY', 'service-key')
    mocks.phoneContext.mockResolvedValue({ providerId: 'provider-1', allowedActions: ['book'] })
    const missingKey = new Request('http://localhost', {
      headers: { 'x-receptionist-called-number': '+61400000000' },
    })

    await expect(authorizeFinalReceptionistAction(missingKey, 'book', database()))
      .resolves.toMatchObject({ ok: false, status: 401 })
    expect(mocks.phoneContext).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })
})
