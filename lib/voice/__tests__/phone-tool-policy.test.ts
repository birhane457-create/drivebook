import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import phoneToolPolicy from '../phone-tool-policy.json'
import {
  filterPhoneToolManifest,
  getPhoneToolDecision,
  isDisabledPhoneProxyRequest,
  preparePhoneToolCall,
} from '../phone-tool-policy.js'

describe('phone tool safety policy', () => {
  it('keeps booking mutations disabled even with a trusted line', () => {
    for (const name of ['createBooking', 'cancelBooking', 'rescheduleBooking']) {
      expect(getPhoneToolDecision(name, 'provider-1')).toMatchObject({ allowed: false, code: 'PHONE_TOOL_DISABLED' })
    }
  })

  it('keeps customer and payment detail reads disabled until verification is integrated', () => {
    for (const name of [
      'lookupBookings', 'getPublicBooking', 'getBookingTimeline', 'getPaymentStatus', 'getPaymentSummary',
      'sendOtp', 'confirmOtp', 'getInstructorRecommendations', 'findInstructors',
      'searchInstructorsByLocation', 'lookupInstructor',
    ]) {
      expect(getPhoneToolDecision(name, 'provider-1')).toMatchObject({ allowed: false, code: 'PHONE_TOOL_DISABLED' })
    }
  })

  it('rejects provider-scoped calls without a trusted line even when model arguments contain IDs', () => {
    const result = preparePhoneToolCall('getAvailableSlots', {
      providerId: 'model-provider',
      instructorId: 'model-instructor',
      date: '2026-12-24',
    }, null)

    expect(result).toMatchObject({ allowed: false, code: 'TRUSTED_PROVIDER_CONTEXT_REQUIRED', args: null })
  })

  it('rejects tools outside the explicit phone allowlist', () => {
    expect(getPhoneToolDecision('healthCheck', 'trusted-provider')).toMatchObject({
      allowed: false,
      code: 'PHONE_TOOL_NOT_ALLOWLISTED',
    })
    expect(getPhoneToolDecision('unregisteredTool', 'trusted-provider')).toMatchObject({
      allowed: false,
      code: 'PHONE_TOOL_NOT_ALLOWLISTED',
    })
  })

  it('replaces model-supplied identity with the trusted line identity', () => {
    const result = preparePhoneToolCall('getAvailableSlots', {
      providerId: 'model-provider',
      instructorId: 'model-instructor',
      businessId: 'model-business',
      date: '2026-12-24',
    }, 'trusted-provider')

    expect(result.allowed).toBe(true)
    expect(result.args).toEqual({
      providerId: 'trusted-provider',
      instructorId: 'trusted-provider',
      date: '2026-12-24',
    })
  })

  it('allows the provider-scoped callback tool only with a trusted line and scrubs model identity', () => {
    expect(getPhoneToolDecision('requestCallback', null)).toMatchObject({
      allowed: false,
      code: 'TRUSTED_PROVIDER_CONTEXT_REQUIRED',
    })
    expect(getPhoneToolDecision('requestCallback', 'trusted-provider')).toMatchObject({ allowed: true })

    const result = preparePhoneToolCall('requestCallback', {
      providerId: 'model-provider',
      callerName: 'Jane',
      callbackNumber: '+61 8 9400 0000',
      reason: 'Quote for 10 lesson package',
    }, 'trusted-provider')

    expect(result.allowed).toBe(true)
    expect(result.args).toEqual({
      providerId: 'trusted-provider',
      instructorId: 'trusted-provider',
      callerName: 'Jane',
      callbackNumber: '+61 8 9400 0000',
      reason: 'Quote for 10 lesson package',
    })
  })

  it('filters assistant manifests down to the provider-scoped phone toolset', () => {
    const manifest = [
      'requestCallback',
      'createBooking',
      'lookupBookings',
      'cancelBooking',
      'rescheduleBooking',
      'getPaymentStatus',
      'getCancellationPolicy',
      'getAvailableSlots',
    ].map(name => ({ type: 'function' as const, function: { name } }))

    expect(filterPhoneToolManifest(manifest, null)).toEqual([])

    const exposed = filterPhoneToolManifest(manifest, 'trusted-provider')
    expect(exposed.map(t => t.function.name)).toEqual(['requestCallback', 'getAvailableSlots'])
  })

  it('filters disabled tools out of assistant manifests', () => {
    const manifest = phoneToolPolicy.disabledTools.map(name => ({ type: 'function' as const, function: { name } }))
    expect(filterPhoneToolManifest(manifest, 'trusted-provider')).toEqual([])
  })

  it('blocks direct Hybrid proxy mutation and callback paths', () => {
    expect(isDisabledPhoneProxyRequest('POST', '/api/bookings')).toBe(true)
    expect(isDisabledPhoneProxyRequest('GET', '/api/bookings')).toBe(false)
    expect(isDisabledPhoneProxyRequest('POST', '/api/public/bookings/bulk')).toBe(true)
    expect(isDisabledPhoneProxyRequest('POST', '/api/public/bookings/booking-1/cancel')).toBe(true)
    expect(isDisabledPhoneProxyRequest('POST', '/api/public/bookings/booking-1/reschedule?x=1')).toBe(true)
    expect(isDisabledPhoneProxyRequest('POST', '/api/voice/callbacks')).toBe(true)
    expect(isDisabledPhoneProxyRequest('GET', '/api/public/bookings/booking-1/cancel')).toBe(false)
    expect(isDisabledPhoneProxyRequest('POST', '/api/public/bookings/booking-1/payment-status')).toBe(false)
  })

  it('checks the custom bulk-booking route before any upstream request', () => {
    const source = readFileSync(path.join(process.cwd(), 'drivebook-hybrid/routes/main-app-proxy.js'), 'utf8')
    const start = source.indexOf("router.post('/public/bookings/bulk'")
    const end = source.indexOf("router.get('/bookings/lookup'", start)
    const route = source.slice(start, end)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(route).toContain("isDisabledPhoneProxyRequest(req.method, '/api/public/bookings/bulk')")
    expect(route.indexOf('isDisabledPhoneProxyRequest')).toBeLessThan(route.indexOf('axios({'))
  })

  it('checks the shared Hybrid dispatcher before sending tool arguments upstream', () => {
    const source = readFileSync(path.join(process.cwd(), 'drivebook-hybrid/server.js'), 'utf8')
    const start = source.indexOf('async function dispatchToolCall(')
    const end = source.indexOf('\nasync function resolveDedicatedLine', start)
    const dispatch = source.slice(start, end)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(dispatch).toContain('preparePhoneToolCall(toolName, args, trustedProviderId)')
    expect(dispatch.indexOf('preparePhoneToolCall')).toBeLessThan(dispatch.indexOf('await axios('))
  })

  it('blocks the legacy Hybrid booking writer before its local-route allowlist', () => {
    const source = readFileSync(path.join(process.cwd(), 'drivebook-hybrid/middleware/auth.js'), 'utf8')
    const start = source.indexOf('function restrictAccess(')
    const end = source.indexOf('function hideApiDocs(', start)
    const middleware = source.slice(start, end)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(middleware).toContain('isDisabledPhoneProxyRequest(req.method, req.path)')
    expect(middleware.indexOf('isDisabledPhoneProxyRequest')).toBeLessThan(
      middleware.indexOf("req.path.startsWith('/api/bookings')"),
    )
  })
})
