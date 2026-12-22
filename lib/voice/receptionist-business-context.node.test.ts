import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildReceptionistBusinessContext,
  resolveReceptionistBusinessContextForProvider,
} from './receptionist-business-context-data.ts'

const business = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `${id} Driving`,
  timezone: 'Australia/Perth',
  templateSlug: 'driving',
  isActive: true,
  capabilities: { aiReceptionist: true, voiceLine: true },
  aiConfig: {
    businessDescription: `About ${id}`,
    openingHours: 'Mon-Fri 9am-5pm',
    greetingScript: `Hello from ${id}`,
    faq: [{ question: 'Hours?', answer: 'Weekdays' }],
    allowedActions: ['book', 'cancel', 'invalid-action'],
  },
  services: [{
    name: 'Driving lesson',
    description: 'One-on-one lesson',
    duration: 60,
    price: 80,
    aiCanBook: true,
    aiCanQuote: false,
  }],
  ...overrides,
})

test('browser and phone callers receive the identical shared business projection', async () => {
  const source = business('business-a')
  const dependencies = {
    resolveBusinessId: async (providerId: string) => providerId === 'provider-a' ? 'business-a' : null,
    findBusiness: async (businessId: string) => businessId === 'business-a' ? source : null,
    loadPackages: async () => ({
      provider: { id: 'provider-a', name: 'Provider A', hourlyRate: 80 },
      packages: [{ type: 'PACKAGE_6', hours: 6, priceWithFee: 456 }],
      testPackage: { available: false },
      notes: ['Package terms'],
    }),
  }

  const browser = await resolveReceptionistBusinessContextForProvider('provider-a', dependencies)
  const phone = await resolveReceptionistBusinessContextForProvider('provider-a', dependencies)

  assert.ok(browser)
  assert.ok(phone)
  assert.deepEqual(browser.receptionistContext, phone.receptionistContext)
  assert.equal(browser.receptionistContext.description, 'About business-a')
  assert.equal(browser.receptionistContext.openingHours, 'Mon-Fri 9am-5pm')
  assert.equal(browser.receptionistContext.greeting, 'Hello from business-a')
  assert.deepEqual(browser.receptionistContext.allowedActions, ['book', 'cancel'])
  assert.equal(browser.receptionistContext.services[0].name, 'Driving lesson')
  assert.equal(browser.receptionistContext.packages?.provider instanceof Object, true)
  assert.equal(JSON.stringify(browser.receptionistContext).includes('provider-a'), false)
  assert.equal('businessId' in browser.receptionistContext, false)
  assert.equal(browser.receptionistContext.availability.requiresLiveLookup, true)
})

test('a provider identity resolves only its own business context', async () => {
  const calls: string[] = []
  const dependencies = {
    resolveBusinessId: async (providerId: string) => {
      calls.push(`resolve:${providerId}`)
      return providerId === 'provider-a' ? 'business-a' : 'business-b'
    },
    findBusiness: async (businessId: string) => {
      calls.push(`find:${businessId}`)
      return business(businessId)
    },
    loadPackages: async (providerId: string) => ({ provider: { id: providerId }, packages: [] }),
  }

  const [providerA, providerB] = await Promise.all([
    resolveReceptionistBusinessContextForProvider('provider-a', dependencies),
    resolveReceptionistBusinessContextForProvider('provider-b', dependencies),
  ])

  assert.equal(providerA?.receptionistContext.businessName, 'business-a Driving')
  assert.equal(providerB?.receptionistContext.businessName, 'business-b Driving')
  assert.deepEqual(calls, ['resolve:provider-a', 'resolve:provider-b', 'find:business-a', 'find:business-b'])
})

test('missing, inactive or disabled AI business configuration fails closed', () => {
  assert.equal(buildReceptionistBusinessContext(null), null)
  assert.equal(buildReceptionistBusinessContext(business('business-a', { aiConfig: null })), null)
  assert.equal(buildReceptionistBusinessContext(business('business-a', { isActive: false })), null)
  assert.equal(buildReceptionistBusinessContext(business('business-a', {
    capabilities: { aiReceptionist: false, voiceLine: true },
  })), null)
})

test('package context excludes database identity fields', () => {
  const result = buildReceptionistBusinessContext(business('business-a'), {
    provider: { id: 'provider-secret', userId: 'user-secret', name: 'Provider', hourlyRate: '80' },
    packages: [],
  })
  assert.ok(result)
  assert.deepEqual(result.packages?.provider, { name: 'Provider', hourlyRate: 80 })
  assert.equal(JSON.stringify(result).includes('provider-secret'), false)
  assert.equal(JSON.stringify(result).includes('user-secret'), false)
})
