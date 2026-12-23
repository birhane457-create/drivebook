import { describe, expect, it, vi } from 'vitest'
import {
  buildReceptionistBusinessContext,
  resolveReceptionistBusinessContextForProvider,
} from '../receptionist-business-context-data'

const business = {
  id: 'business-internal-1',
  name: 'Northside Driving',
  timezone: 'Australia/Perth',
  templateSlug: 'driving',
  isActive: true,
  capabilities: { aiReceptionist: true, voiceLine: true },
  aiConfig: {
    businessDescription: 'Local driving lessons',
    openingHours: 'Mon-Fri 09:00-17:00',
    greetingScript: 'Welcome to Northside Driving',
    faq: [{ question: 'Where?', answer: 'Perth' }],
    allowedActions: ['book', 'cancel', 'unknown'],
  },
  services: [{ name: 'Driving lesson', description: 'One hour', duration: 60, price: '85.00', aiCanBook: true, aiCanQuote: false }],
}

describe('shared receptionist business context', () => {
  it('projects business facts and approved actions without top-level identity fields', () => {
    const context = buildReceptionistBusinessContext(business, {
      provider: { id: 'provider-secret', name: 'Northside Driving', hourlyRate: 85 },
      packages: [{ name: 'Five lessons', price: 400 }],
    })
    expect(context).toMatchObject({
      businessName: 'Northside Driving', description: 'Local driving lessons',
      openingHours: 'Mon-Fri 09:00-17:00', greeting: 'Welcome to Northside Driving',
      faq: [{ question: 'Where?', answer: 'Perth' }],
      services: [{ name: 'Driving lesson', durationMinutes: 60, price: 85, canBook: true }],
      allowedActions: ['book', 'cancel'],
      availability: { timezone: 'Australia/Perth', requiresLiveLookup: true },
    })
    expect(context).not.toHaveProperty('providerId')
    expect(context).not.toHaveProperty('businessId')
    expect(context?.packages?.provider).toEqual({ name: 'Northside Driving', hourlyRate: 85 })
    expect(context?.packages?.provider).not.toHaveProperty('id')
  })

  it.each([
    ['missing business', null],
    ['inactive business', { ...business, isActive: false }],
    ['disabled receptionist', { ...business, capabilities: { aiReceptionist: false, voiceLine: true } }],
    ['missing AI config', { ...business, aiConfig: null }],
    ['invalid timezone', { ...business, timezone: 'Mars/Olympus' }],
  ])('fails closed for %s configuration', (_name, source) => {
    expect(buildReceptionistBusinessContext(source as any)).toBeNull()
  })

  it('resolves context only for the supplied trusted provider and loads its packages', async () => {
    const calls: string[] = []
    const context = await resolveReceptionistBusinessContextForProvider('provider-1', {
      resolveBusinessId: async providerId => {
        calls.push(`resolve:${providerId}`)
        return 'business-1'
      },
      findBusiness: async businessId => {
        calls.push(`business:${businessId}`)
        return { ...business, id: businessId }
      },
      loadPackages: async providerId => {
        calls.push(`packages:${providerId}`)
        return { packages: [{ name: 'One package' }] }
      },
    })
    expect(calls).toEqual(['resolve:provider-1', 'business:business-1', 'packages:provider-1'])
    expect(context?.businessId).toBe('business-1')
    expect(context?.receptionistContext.businessName).toBe('Northside Driving')
    expect(context?.receptionistContext.allowedActions).toEqual(['book', 'cancel'])
  })

  it('rejects a mismatched business identity and does not load packages', async () => {
    const loadPackages = vi.fn()
    const result = await resolveReceptionistBusinessContextForProvider('provider-1', {
      resolveBusinessId: async () => 'business-expected',
      findBusiness: async () => ({ ...business, id: 'business-other' }),
      loadPackages,
    })
    expect(result).toBeNull()
    expect(loadPackages).not.toHaveBeenCalled()
  })
})
