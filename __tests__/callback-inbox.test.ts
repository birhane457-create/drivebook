import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  providerFindUnique: vi.fn(),
  businessFindUnique: vi.fn(),
  requireActiveSubscription: vi.fn(),
  resolveBusinessId: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((path: string) => { throw new Error('REDIRECT:' + path) }),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    provider: { findUnique: mocks.providerFindUnique },
    business: { findUnique: mocks.businessFindUnique },
    voiceCallback: { findMany: mocks.findMany, updateMany: mocks.updateMany },
  },
}))
vi.mock('@/lib/branding/resolution', () => ({ resolveBusinessId: mocks.resolveBusinessId }))
vi.mock('@/lib/middleware/subscriptionValidation', () => ({
  requireActiveSubscription: mocks.requireActiveSubscription,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('next/navigation', () => ({ redirect: mocks.redirect }))
vi.mock('next/link', () => ({ default: ({ children }: { children: ReactNode }) => children }))

import CallbacksPage from '@/app/dashboard/callbacks/page'

function findForm(node: unknown): ReactElement<any> | undefined {
  if (Array.isArray(node)) return node.map(findForm).find(Boolean)
  if (!isValidElement(node)) return undefined
  const element = node as ReactElement<{ children?: ReactNode }>
  if (element.type === 'form') return element
  return findForm(element.props.children)
}

describe('provider callback inbox authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getServerSession.mockResolvedValue({ user: { id: 'user-session', providerId: 'provider-session' } })
    mocks.providerFindUnique.mockResolvedValue({
      id: 'provider-session',
      userId: 'user-session',
      approvalStatus: 'APPROVED',
      isActive: true,
      subscriptionTier: 'PRO',
    })
    mocks.requireActiveSubscription.mockResolvedValue({ valid: true })
    mocks.resolveBusinessId.mockResolvedValue('business-session')
    mocks.businessFindUnique.mockResolvedValue({
      templateSlug: 'driving',
      isActive: true,
      aiConfig: { allowedActions: ['message', 'cancel'] },
    })
    mocks.findMany.mockResolvedValue([{
      callId: 'callback-1',
      providerId: 'provider-session',
      callerName: 'Sam Client',
      callbackNumber: '0400123456',
      reason: 'Lesson enquiry',
      preferredTime: null,
      createdAt: new Date('2027-01-01T00:00:00Z'),
      handledAt: null,
    }])
    mocks.updateMany.mockResolvedValue({ count: 1 })
  })

  it('rejects a malformed provider session before reading callback records', async () => {
    mocks.getServerSession.mockResolvedValueOnce({ user: { id: 'user-session' } })

    await expect(CallbacksPage()).rejects.toThrow('REDIRECT:/login')

    expect(mocks.providerFindUnique).not.toHaveBeenCalled()
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('loads only the eligible signed-in provider’s pending callbacks', async () => {
    await CallbacksPage()
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { providerId: 'provider-session', handledAt: null },
    }))
  })

  it('marks a callback handled only within the provider revalidated by the server action', async () => {
    const tree = await CallbacksPage()
    const form = findForm(tree)
    expect(form).toBeDefined()
    const action = form?.props.action
    expect(typeof action).toBe('function')
    const data = new FormData()
    data.set('callId', 'callback-1')
    await (action as (form: FormData) => Promise<void>)(data)
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { providerId: 'provider-session', callId: 'callback-1', handledAt: null },
    }))
    expect(mocks.requireActiveSubscription).toHaveBeenCalledTimes(2)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/dashboard/callbacks')
  })

  it('lists and marks callbacks only for the provider in the current authenticated session', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: 'user-b', providerId: 'provider-b' },
    })
    mocks.providerFindUnique.mockResolvedValue({
      id: 'provider-b',
      userId: 'user-b',
      approvalStatus: 'APPROVED',
      isActive: true,
      subscriptionTier: 'PRO',
    })
    mocks.findMany.mockResolvedValueOnce([{
      callId: 'provider-b-callback',
      providerId: 'provider-b',
      callerName: 'Customer B',
      callbackNumber: '0400123456',
      reason: 'Provider B enquiry',
      preferredTime: null,
      createdAt: new Date('2027-01-02T00:00:00Z'),
      handledAt: null,
    }])

    const tree = await CallbacksPage()
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { providerId: 'provider-b', handledAt: null },
    }))

    const form = findForm(tree)
    const action = form?.props.action
    expect(typeof action).toBe('function')
    const data = new FormData()
    data.set('callId', 'provider-a-callback')
    await (action as (form: FormData) => Promise<void>)(data)

    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { providerId: 'provider-b', callId: 'provider-a-callback', handledAt: null },
    }))
  })

  it('rejects a session whose provider belongs to another user', async () => {
    mocks.providerFindUnique.mockResolvedValueOnce({
      id: 'provider-session',
      userId: 'different-user',
      approvalStatus: 'APPROVED',
      isActive: true,
      subscriptionTier: 'PRO',
    })
    await expect(CallbacksPage()).rejects.toThrow('REDIRECT:/dashboard')
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it.each([
    ['suspended provider', { approvalStatus: 'SUSPENDED' }],
    ['inactive subscription tier', { subscriptionTier: 'FREE' }],
    ['unapproved provider', { approvalStatus: 'PENDING' }],
  ])('rejects an ineligible %s', async (_label, override) => {
    mocks.providerFindUnique.mockResolvedValueOnce({
      id: 'provider-session',
      userId: 'user-session',
      approvalStatus: 'APPROVED',
      isActive: true,
      subscriptionTier: 'PRO',
      ...override,
    })
    await expect(CallbacksPage()).rejects.toThrow('REDIRECT:/dashboard')
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('rejects when subscription validation fails', async () => {
    mocks.requireActiveSubscription.mockResolvedValueOnce({ valid: false, message: 'Inactive subscription' })
    await expect(CallbacksPage()).rejects.toThrow('REDIRECT:/dashboard')
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('rejects when callback receptionist entitlement is disabled', async () => {
    mocks.businessFindUnique.mockResolvedValueOnce({
      templateSlug: 'driving',
      isActive: true,
      aiConfig: { allowedActions: ['cancel'] },
    })
    await expect(CallbacksPage()).rejects.toThrow('REDIRECT:/dashboard')
    expect(mocks.findMany).not.toHaveBeenCalled()
  })
})
