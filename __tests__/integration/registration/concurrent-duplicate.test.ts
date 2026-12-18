import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as tradieRegister } from '@/app/api/register/tradies/route'
import { prisma } from '@/lib/prisma'

/**
 * Concurrent duplicate race — exactly one winner. Asserts single-success
 * semantics (one 201, one duplicate 400) and transactional atomicity: the
 * losing request leaves no partial User/Provider/trial rows.
 */
const EMAIL = `race-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`

function request(): NextRequest {
  return new NextRequest('http://localhost:3000/api/register/tradies', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.53.113.9' },
    body: JSON.stringify({
      name: 'Race Tradie',
      email: EMAIL,
      password: 'Sup3rSecret!',
      phone: '0412345678',
      businessType: 'electrician',
      organisationType: 'SOLE_TRADER',
      privacyAccepted: true,
    }),
  })
}

describe.skipIf(process.env.VITEST_SKIP_DB === '1')('concurrent duplicate tradie submissions', () => {
  it('yields exactly one created account with no partial rows', async () => {
    const [a, b] = await Promise.all([tradieRegister(request()), tradieRegister(request())])
    const statuses = [a.status, b.status].sort()
    // Exact race contract: one success, one mapped duplicate 400 — never 500.
    expect(statuses).toEqual([201, 400])

    const users = await prisma.user.findMany({ where: { email: EMAIL }, select: { id: true, providerId: true, role: true } })
    expect(users.length).toBe(1)

    const providers = await prisma.provider.findMany({
      where: { user: { email: EMAIL } },
      select: { id: true, businessModel: true, paymentMode: true, industry: true },
    })
    expect(providers.length).toBe(1)
    expect(providers[0].businessModel).toBe('SAAS')
    expect(providers[0].paymentMode).toBe('PLATFORM')
    expect(providers[0].industry).toBe('electrician')

    // Exactly one trial subscription — no catch-suppression; a query failure
    // must fail the suite, and zero subscriptions must fail it too.
    const subscriptions = await prisma.subscription.findMany({
      where: { providerId: providers[0].id },
      select: { id: true },
    })
    expect(subscriptions.length).toBe(1)

    // Cleanup.
    await prisma.provider.delete({ where: { id: providers[0].id } }).catch(() => {})
    await prisma.user.delete({ where: { id: users[0].id } }).catch(() => {})
  })
})
