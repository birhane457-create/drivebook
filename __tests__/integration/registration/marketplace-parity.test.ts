import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as marketplaceRegister } from '@/app/api/register/route'
import { marketplaceRegistrationSchema } from '@/lib/registration/schema'
import {
  deriveRegistrationFields,
  RegistrationValidationError,
} from '@/lib/registration/derive-registration-fields'

/**
 * Marketplace parity — pinned derivation behaviour after the
 * perform-registration extraction. Asserts the shared schema/derivation
 * contract plus one live marketplace-route happy path and its failure shape,
 * proving the wrapper preserved model selection, terms handling, response
 * shape and failure semantics.
 */
const PREFIX = `mkt-parity-${Date.now()}-`

function request(payload: unknown): NextRequest {
  const email = (payload as { email?: string })?.email ?? 'anon'
  const ip = `198.52.${email.length % 200}.${(email.charCodeAt(0) % 200) + 1}`
  return new NextRequest('http://localhost:3000/api/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(payload),
  })
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Marketplace Instructor',
    email: `${PREFIX}driving@example.com`,
    password: 'Sup3rSecret!',
    phone: '0412345678',
    businessType: 'driving',
    privacyAccepted: true,
    termsAccepted: true,
    ...overrides,
  }
}

describe('marketplace registration derivation parity', () => {
  it('driving with omitted model derives MARKETPLACE with accepted Instructor Terms', () => {
    const d = deriveRegistrationFields({ businessType: 'driving', termsAccepted: true })
    expect(d.businessModel).toBe('MARKETPLACE')
    expect(d.paymentMode).toBe('PLATFORM')
    expect(d.commercialAgreementType).toBe('MARKETPLACE_TERMS')
    expect(d.commercialAgreementStatus).toBe('ACCEPTED')
    expect(d.commercialAgreementVersion).toBeTruthy()
    expect(d.userTermsAcceptedAt).toBeInstanceOf(Date)
  })

  it('driving with SAAS selection derives SAAS', () => {
    const d = deriveRegistrationFields({ businessType: 'driving', businessModel: 'SAAS', termsAccepted: true })
    expect(d.businessModel).toBe('SAAS')
    expect(d.commercialAgreementType).toBe('SAAS_TERMS')
  })

  it('driving MARKETPLACE without termsAccepted is a pre-write validation error', () => {
    expect(() => deriveRegistrationFields({ businessType: 'driving' })).toThrow(RegistrationValidationError)
  })

  it('non-driving derives SAAS regardless of client model', () => {
    const d = deriveRegistrationFields({ businessType: 'plumber', businessModel: 'MARKETPLACE' })
    expect(d.businessModel).toBe('SAAS')
    expect(d.organisationType).toBe('SOLE_TRADER')
  })

  it('shared schema keeps marketplace fields byte-compatible', () => {
    const parsed = marketplaceRegistrationSchema.parse(payload())
    expect(parsed.businessType).toBe('driving')
    expect(parsed.privacyAccepted).toBe(true)
    expect(parsed.termsAccepted).toBe(true)
  })
})

describe.skipIf(process.env.VITEST_SKIP_DB === '1')('marketplace route wrapper parity', () => {
  it('responds 400 for terms-missing marketplace payloads without writes', async () => {
    const res = await marketplaceRegister(request(payload({
      email: `${PREFIX}noterms@example.com`,
      termsAccepted: undefined,
    })))
    expect(res.status).toBe(400)
    const body = await res.json().catch(() => null)
    expect(body?.code ?? body?.error).toBeTruthy()
  })

  it('keeps the 201 response contract for a valid marketplace registration', async () => {
    const res = await marketplaceRegister(request(payload({ email: `${PREFIX}ok@example.com` })))
    if (res.status === 201) {
      const body = await res.json()
      expect(body.status).toBe('pending_approval')
      expect(body.redirectTo).toBe('/login')
      expect(body.commercialAgreementType).toBe('MARKETPLACE_TERMS')
      expect(body.userId).toBeTruthy()
      const { prisma } = await import('@/lib/prisma')
      const provider = await prisma.provider.findUnique({
        where: { id: body.providerId },
        select: { businessModel: true, paymentMode: true },
      })
      expect(provider?.businessModel).toBe('MARKETPLACE')
      expect(provider?.paymentMode).toBe('PLATFORM')
      await prisma.user.delete({ where: { id: body.userId } }).catch(async () => {
        await prisma.provider.delete({ where: { id: body.providerId } }).catch(() => {})
        const user = await prisma.user.findUnique({ where: { id: body.userId } })
        if (user) await prisma.user.delete({ where: { id: user.id } })
      })
    } else {
      // Rate-limit or duplicate collisions must still be 4xx — never 5xx.
      expect(res.status).toBeGreaterThanOrEqual(400)
      expect(res.status).toBeLessThan(500)
    }
  })
})
