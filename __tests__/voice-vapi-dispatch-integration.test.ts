import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const serverPath = path.resolve(process.cwd(), 'drivebook-hybrid/server.js')
const { createVerifyVapiSecret } = require('../drivebook-hybrid/utils/vapi-webhook-auth') as {
  createVerifyVapiSecret: (config: { NODE_ENV?: string; VAPI_WEBHOOK_SECRET?: string }) =>
    (req: any, res: any, next: () => void) => unknown
}
const { PHONE_TOOL_POLICIES } = require('../drivebook-hybrid/utils/phone-tool-policy') as {
  PHONE_TOOL_POLICIES: Record<string, unknown>
}
const { createPhoneCallbackFingerprint } = require('../drivebook-hybrid/services/phone-callback-orchestrator') as {
  createPhoneCallbackFingerprint: (details: Record<string, unknown>) => string
}

const LINE = '+61412345678'
const PROVIDER_ID = 'provider-resolved-from-line'
const WEBHOOK_SECRET = 'mock-vapi-secret'
const PROMPT_PATH = path.resolve(process.cwd(), 'drivebook-hybrid/VAPI_SYSTEM_PROMPT.md')

function noopMiddleware() {
  return (_request: unknown, _response: unknown, next?: () => void) => next?.()
}

function loadMockServer(options: {
  authorizationResponse?: { status: number; data: Record<string, unknown> }
  searchResponse?: Record<string, unknown>
  callbackResponse?: { status: number; data: Record<string, unknown> }
} = {}) {
  const handlers = new Map<string, (...args: any[]) => unknown>()
  const middleware: unknown[][] = []
  const axiosCalls: any[] = []
  const logEntries: Array<{ level: string; message: unknown; context: unknown }> = []
  const app = {
    disable() { return this },
    set() { return this },
    use(...args: unknown[]) { middleware.push(args); return this },
    get(route: string, ...callbacks: Array<(...args: any[]) => unknown>) {
      handlers.set(`GET ${route}`, callbacks.at(-1)!)
      return this
    },
    post(route: string, ...callbacks: Array<(...args: any[]) => unknown>) {
      handlers.set(`POST ${route}`, callbacks.at(-1)!)
      return this
    },
    listen() { throw new Error('The mocked server must never listen on a network port.') },
  }
  const express = Object.assign(() => app, {
    json: noopMiddleware,
    urlencoded: noopMiddleware,
    static: noopMiddleware,
  })
  const config = {
    ALLOWED_ORIGINS: [],
    NODE_ENV: 'production',
    REQUEST_TIMEOUT: 1000,
    DRIVEBOOK_BASE_URL: 'https://drivebook.test',
    DRIVEBOOK_API_KEY: 'mock-drivebook-service-key',
    PROXY_TIMEOUT_MS: 1000,
    VAPI_WEBHOOK_SECRET: WEBHOOK_SECRET,
    VAPI_ASSISTANT_ID: 'mock-assistant',
    PORT: 0,
  }
  const guard = createVerifyVapiSecret(config)
  const axios = async (request: any) => {
    axiosCalls.push(request)
    if (request.url.split('?')[0].endsWith('/api/voice/instructors/lookup')) {
      if (request.method === 'GET') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          data: {
            providerName: 'Trusted Provider',
            businessName: 'Trusted Driving School',
            businessContext: {
              businessName: 'Trusted Driving School',
              description: 'Mocked provider-specific context',
              openingHours: 'Weekdays',
              greeting: 'Welcome',
              faq: [],
              services: [{ name: 'Driving lesson', canBook: true, canQuote: true }],
              packages: { packages: [] },
              allowedActions: ['book', 'cancel', 'reschedule', 'message'],
              availability: { timezone: 'Australia/Perth', requiresLiveLookup: true },
            },
            allowedActions: ['book', 'cancel', 'reschedule', 'message'],
          },
        }
      }
      return options.authorizationResponse ?? {
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: { providerId: PROVIDER_ID },
      }
    }
    if (request.url.split('?')[0].endsWith('/api/voice/receptionist/callbacks')) {
      return options.callbackResponse ?? {
        status: 503,
        headers: { 'content-type': 'application/json' },
        data: { error: 'Core callback contract is unavailable.' },
      }
    }
    if (options.searchResponse && /\/api\/instructors\/(recommendations|search)/.test(request.url)) {
      return { status: 200, headers: { 'content-type': 'application/json' }, data: options.searchResponse }
    }
    if (request.url.split('?')[0].endsWith('/api/bookings/lookup')) {
      const hasPhone = new URL(request.url).searchParams.has('phone')
      return hasPhone
        ? { status: 200, headers: { 'content-type': 'application/json' }, data: { bookings: [] } }
        : { status: 400, headers: { 'content-type': 'application/json' }, data: { error: 'Phone number is required' } }
    }
    if (request.url.split('?')[0].endsWith('/api/public/bookings/booking-summary-1/payment-summary')) {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: { bookingId: 'booking-summary-1', paymentSummary: { total: 120, paid: 60, due: 60 } },
      }
    }
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: { success: true, bookingId: 'booking-created' },
    }
  }
  const stubs: Record<string, unknown> = {
    express,
    helmet: noopMiddleware,
    cors: noopMiddleware,
    morgan: noopMiddleware,
    axios,
    './utils/config': config,
    './utils/logger': {
      logInfo(message: unknown, context: unknown) { logEntries.push({ level: 'info', message, context }) },
      logWarning(message: unknown, context: unknown) { logEntries.push({ level: 'warning', message, context }) },
      logError(message: unknown, context: unknown) { logEntries.push({ level: 'error', message, context }) },
    },
    './utils/prisma': { $queryRaw: async () => 1, $disconnect: async () => {} },
    './utils/agents': { httpAgent: {}, httpsAgent: {} },
    './routes/booking-api': noopMiddleware(),
    './routes/instructor-api': noopMiddleware(),
    './routes/main-app-proxy': noopMiddleware(),
    './middleware/auth': {
      verifyVapiSecret: guard,
      hideApiDocs: noopMiddleware(),
      ipRateLimit: noopMiddleware(),
      restrictAccess: noopMiddleware(),
    },
    './services/voice-session-service': { getMetrics: () => ({ count: 0 }) },
  }

  const Module = require('node:module') as any
  const originalLoad = Module._load
  const originalVercel = process.env.VERCEL
  const previousCachedServer = require.cache[serverPath]
  delete require.cache[serverPath]
  process.env.VERCEL = '1'
  Module._load = function(request: string, parent: { filename?: string } | null, isMain: boolean) {
    if (parent?.filename === serverPath && Object.prototype.hasOwnProperty.call(stubs, request)) {
      return stubs[request]
    }
    return originalLoad.call(this, request, parent, isMain)
  }

  try {
    require(serverPath)
  } finally {
    Module._load = originalLoad
    if (originalVercel === undefined) delete process.env.VERCEL
    else process.env.VERCEL = originalVercel
    if (previousCachedServer) require.cache[serverPath] = previousCachedServer
    else delete require.cache[serverPath]
  }

  return { handlers, middleware, axiosCalls, guard, logEntries }
}

function vapiCall(id: string | undefined, name: string, args: Record<string, unknown> | string = {}) {
  return {
    ...(id !== undefined ? { id } : {}),
    type: 'function',
    function: { name, arguments: typeof args === 'string' ? args : args },
  }
}

async function invokeMessage(
  state: ReturnType<typeof loadMockServer>,
  message: Record<string, unknown>,
  webhookSecret: string | undefined = WEBHOOK_SECRET,
) {
  const handler = state.handlers.get('POST /')!
  const request: any = {
    path: '/',
    requestId: 'mock-request-1',
    socket: { remoteAddress: '127.0.0.1' },
    body: { message },
    headers: webhookSecret ? { 'x-vapi-secret': webhookSecret } : {},
  }
  const result: { status?: number; body?: any } = { status: 200 }
  const response: any = {
    status(code: number) { result.status = code; return this },
    json(body: unknown) { result.body = body; return this },
  }
  let authenticated = false
  state.guard(request, response, () => { authenticated = true })
  if (authenticated) await handler(request, response)
  return { ...result, authenticated }
}

async function invokeTool(
  state: ReturnType<typeof loadMockServer>,
  name: string,
  args: Record<string, unknown>,
  id = 'tool-call-1',
  webhookSecret: string | undefined = WEBHOOK_SECRET,
) {
  return invokeMessage(state, {
    type: 'tool-calls',
    call: { id: 'mock-vapi-call-1' },
    phoneNumber: { number: LINE },
    toolCallList: [vapiCall(id, name, JSON.stringify(args))],
  }, webhookSecret)
}

describe('authenticated Vapi-to-DriveBook route integration', () => {
  it('rejects an unauthenticated webhook before any tool dispatch', () => {
    const state = loadMockServer()
    const guard = state.middleware.flat().find(item => item === state.guard) as typeof state.guard
    const responseState: { status?: number; body?: unknown } = {}
    const response: any = {
      status(code: number) { responseState.status = code; return this },
      json(body: unknown) { responseState.body = body; return this },
    }

    guard({ path: '/', headers: {} }, response, () => {
      throw new Error('Unauthenticated Vapi event reached the dispatcher.')
    })

    expect(responseState.status).toBe(401)
    expect(state.axiosCalls).toHaveLength(0)
  })

  it('submits a phone callback only with authenticated event identity and validates the Core receipt before success', async () => {
    const callbackDetails = {
      callerName: 'Sam Customer',
      callbackNumber: '0400 123 456',
      reason: 'Ask about lesson availability',
      preferredTime: 'Weekday afternoon',
    }
    const requestFingerprint = createPhoneCallbackFingerprint({ ...callbackDetails, callbackNumber: '0400123456' })
    const state = loadMockServer({
      callbackResponse: {
        status: 201,
        data: {
          status: 'persisted',
          receiptId: 'receipt-vapi-0001',
          providerId: PROVIDER_ID,
          callId: 'mock-vapi-call-1',
          calledNumber: LINE,
          requestFingerprint,
          savedAt: '2026-12-21T10:00:00.000Z',
        },
      },
    })

    const result = await invokeTool(state, 'submitPhoneCallback', { ...callbackDetails, callerAgreed: true })

    expect(result.status).toBe(200)
    expect(JSON.parse(result.body.results[0].result)).toMatchObject({ saved: true })
    const callbackRequest = state.axiosCalls.find(call => call.url === 'https://drivebook.test/api/voice/receptionist/callbacks')
    expect(callbackRequest).toBeDefined()
    expect(callbackRequest.data).toMatchObject({ callId: 'mock-vapi-call-1', calledNumber: LINE })
    expect(callbackRequest.data).not.toHaveProperty('providerId')
    expect(callbackRequest.data).not.toHaveProperty('businessId')
    expect(callbackRequest.headers['x-api-key']).toBe('mock-drivebook-service-key')
  })

  it('does not call Core or acknowledge a callback when webhook authentication fails', async () => {
    const state = loadMockServer()
    const result = await invokeTool(state, 'submitPhoneCallback', {
      callerName: 'Sam Customer',
      callbackNumber: '0400123456',
      reason: 'Ask about lesson availability',
      callerAgreed: true,
    }, 'tool-call-callback', '')

    expect(result.authenticated).toBe(false)
    expect(result.status).toBe(401)
    expect(state.axiosCalls).toHaveLength(0)
  })

  it('does not submit a callback with a model-supplied provider override', async () => {
    const state = loadMockServer()
    const result = await invokeTool(state, 'submitPhoneCallback', {
      callerName: 'Sam Customer',
      callbackNumber: '0400123456',
      reason: 'Ask about lesson availability',
      callerAgreed: true,
      providerId: 'model-provider',
    })

    expect(result.status).toBe(200)
    expect(result.body.results[0].error).toContain('authenticated phone event')
    expect(state.axiosCalls).toHaveLength(0)
  })

  it('blocks the legacy direct booking tool even when the model supplies provider and booking details', async () => {
    const state = loadMockServer()
    const result = await invokeTool(state, 'createBooking', {
      providerId: 'model-selected-provider',
      businessId: 'model-selected-business',
      calledNumber: '+61499999999',
      packageType: 'PACKAGE_6',
      serviceName: 'Driving lesson',
      customerEmail: 'customer@example.test',
    })

    expect(result.status).toBe(200)
    expect(result.body.results).toMatchObject([{
      toolCallId: 'tool-call-1',
      error: expect.stringContaining('Direct booking changes are disabled'),
    }])
    expect(state.axiosCalls).toHaveLength(0)
  })

  it('routes proposal preparation only to the proposed core interface and rejects non-authoritative responses', async () => {
    const state = loadMockServer()
    const result = await invokeTool(state, 'prepareBookingProposal', {
      providerId: 'model-provider',
      calledNumber: '+61499999999',
      packageType: 'PACKAGE_6',
      customerEmail: 'customer@example.test',
    }, 'prepare-booking')

    expect(result.status).toBe(200)
    expect(result.body.results[0]).toMatchObject({
      toolCallId: 'prepare-booking',
      error: expect.stringContaining('invalid or mismatched proposal'),
    })
    expect(state.axiosCalls).toHaveLength(1)
    expect(state.axiosCalls[0].url).toBe('https://drivebook.test/api/voice/receptionist/proposals/prepare')
    expect(state.axiosCalls[0].data).toMatchObject({
      action: 'book',
      callId: expect.any(String),
      calledNumber: LINE,
      details: { packageType: 'PACKAGE_6', customerEmail: 'customer@example.test' },
    })
    expect(state.axiosCalls[0].data.details).not.toHaveProperty('providerId')
    expect(state.axiosCalls[0].data.details).not.toHaveProperty('calledNumber')
    expect(state.axiosCalls[0].url).not.toContain('/api/public/bookings/bulk')
  })

  it('uses the current Vapi toolCallList shape and correlates every batch result to its original ID', async () => {
    const state = loadMockServer()
    const result = await invokeMessage(state, {
      type: 'tool-calls',
      call: { id: 'vapi-call-prepare-1' },
      phoneNumber: { number: LINE },
      toolCallList: [
        vapiCall('vapi-call-one', 'getPackages', { providerId: 'model-provider' }),
        vapiCall('vapi-call-two', 'getAvailableSlots', { date: '2027-02-11' }),
      ],
    })

    expect(result.status).toBe(200)
    expect(result.body.results).toHaveLength(2)
    expect(result.body.results.map((item: any) => item.toolCallId)).toEqual(['vapi-call-one', 'vapi-call-two'])
    expect(state.axiosCalls).toHaveLength(4)
    expect(state.axiosCalls[0].data).toMatchObject({ calledNumber: LINE, action: 'book' })
    expect(state.axiosCalls[1].url).toContain('providerId=provider-resolved-from-line')
    expect(state.axiosCalls[1].url).not.toContain('model-provider')
  })

  it.each(['book', 'cancel', 'reschedule'])('dispatches getAvailableSlots with the explicit %s purpose', async purpose => {
    const state = loadMockServer()
    const result = await invokeTool(state, 'getAvailableSlots', { date: '2027-02-11', purpose })

    expect(result.status).toBe(200)
    expect(state.axiosCalls[0].data).toMatchObject({ calledNumber: LINE, action: purpose })
    expect(state.axiosCalls[1].url).toContain(`purpose=${purpose}`)
    expect(state.axiosCalls[1].url).toContain(`providerId=${PROVIDER_ID}`)
  })

  it('rejects a missing lookupBookings phone and forwards a valid customer phone', async () => {
    const verificationToken = `cancel.${'a'.repeat(64)}`
    const missingPhone = loadMockServer()
    const missing = await invokeTool(missingPhone, 'lookupBookings', {
      purpose: 'cancel',
      verificationToken,
    })
    expect(missing.status).toBe(200)
    expect(missing.body.results[0].error).toContain('Phone number is required')
    expect(missingPhone.axiosCalls[1].url).not.toContain('phone=')

    const withPhone = loadMockServer()
    const valid = await invokeTool(withPhone, 'lookupBookings', {
      phone: '+61412345678',
      purpose: 'cancel',
      verificationToken,
    })
    expect(valid.status).toBe(200)
    expect(valid.body.results[0].result).toContain('"bookings":[]')
    expect(withPhone.axiosCalls[1].url).toContain('phone=%2B61412345678')
    expect(withPhone.axiosCalls[1].headers['x-verification-token']).toBe(verificationToken)
  })

  it('dispatches getPaymentSummary to the existing summary endpoint and returns summary data', async () => {
    const state = loadMockServer()
    const result = await invokeTool(state, 'getPaymentSummary', {
      id: 'booking-summary-1',
      paymentToken: 'mock-payment-token',
    })

    expect(result.status).toBe(200)
    expect(state.axiosCalls).toHaveLength(2)
    expect(state.axiosCalls[1].url).toBe(
      'https://drivebook.test/api/public/bookings/booking-summary-1/payment-summary?token=mock-payment-token',
    )
    expect(state.axiosCalls[1].headers['x-payment-token']).toBe('mock-payment-token')
    expect(result.body.results[0].result).toContain('"paymentSummary"')
    expect(JSON.stringify(state.logEntries)).not.toContain('mock-payment-token')
    expect(JSON.stringify(state.logEntries)).toContain('?[params]')
  })

  it('keeps the legacy toolCalls alias working with JSON-string arguments', async () => {
    const state = loadMockServer()
    const result = await invokeMessage(state, {
      type: 'tool-calls',
      phoneNumber: { number: LINE },
      toolCalls: [vapiCall('legacy-call-1', 'getPackages', JSON.stringify({ providerId: 'model-provider' }))],
    })

    expect(result.status).toBe(200)
    expect(result.body.results).toMatchObject([{ toolCallId: 'legacy-call-1', result: expect.any(String) }])
    expect(state.axiosCalls[0].data.calledNumber).toBe(LINE)
    expect(state.axiosCalls[1].url).toContain(`providerId=${PROVIDER_ID}`)
  })

  it('keeps successful siblings when one call has malformed arguments or an unsupported tool', async () => {
    const state = loadMockServer()
    const result = await invokeMessage(state, {
      type: 'tool-calls',
      phoneNumber: { number: LINE },
      toolCallList: [
        vapiCall('valid-call', 'getPackages', {}),
        vapiCall('bad-arguments', 'getPackages', '{not-json'),
        vapiCall('unknown-tool', 'notAReceptionistTool', {}),
      ],
    })

    expect(result.status).toBe(200)
    expect(result.body.results).toEqual([
      expect.objectContaining({ toolCallId: 'valid-call', result: expect.any(String) }),
      expect.objectContaining({ toolCallId: 'bad-arguments', error: expect.stringContaining('valid JSON') }),
      expect.objectContaining({ toolCallId: 'unknown-tool', error: expect.stringContaining('Unsupported tool') }),
    ])
    expect(state.axiosCalls).toHaveLength(2)
  })

  it('never dispatches calls with duplicate or missing IDs and still processes a uniquely correlated sibling', async () => {
    const state = loadMockServer()
    const result = await invokeMessage(state, {
      type: 'tool-calls',
      phoneNumber: { number: LINE },
      toolCallList: [
        vapiCall('duplicate-id', 'createBooking', {}),
        vapiCall('duplicate-id', 'cancelBooking', { verificationToken: `cancel.${'a'.repeat(64)}` }),
        vapiCall(undefined, 'createBooking', {}),
        vapiCall('unique-id', 'getPackages', {}),
      ],
    })

    expect(result.status).toBe(200)
    expect(result.body.results).toEqual([
      expect.objectContaining({ toolCallId: 'unique-id', result: expect.any(String) }),
    ])
    expect(result.body.results.filter((item: any) => item.toolCallId === 'duplicate-id')).toHaveLength(0)
    expect(state.axiosCalls).toHaveLength(2)
  })

  it('never submits duplicate callback tool-call IDs for one authenticated event', async () => {
    const state = loadMockServer()
    const result = await invokeMessage(state, {
      type: 'tool-calls',
      call: { id: 'mock-vapi-call-1' },
      phoneNumber: { number: LINE },
      toolCallList: [
        vapiCall('callback-duplicate-id', 'submitPhoneCallback', {
          callerName: 'Sam Customer', callbackNumber: '0400123456', reason: 'Ask about lessons', callerAgreed: true,
        }),
        vapiCall('callback-duplicate-id', 'submitPhoneCallback', {
          callerName: 'Sam Customer', callbackNumber: '0400123456', reason: 'Ask about lessons', callerAgreed: true,
        }),
      ],
    })

    expect(result.status).toBe(200)
    expect(result.body.results).toEqual([])
    expect(state.axiosCalls).toHaveLength(0)
  })

  it('rejects malformed envelopes before any operation is dispatched', async () => {
    const state = loadMockServer()
    const result = await invokeMessage(state, {
      type: 'tool-calls',
      phoneNumber: { number: LINE },
      toolCallList: { id: 'not-an-array' },
    })

    expect(result.status).toBe(400)
    expect(result.body).toHaveProperty('error')
    expect(state.axiosCalls).toHaveLength(0)
  })

  it('resolves model-facing phone business context only from the trusted inbound line', async () => {
    const state = loadMockServer()
    const result = await invokeMessage(state, {
      type: 'tool-calls',
      phoneNumber: { number: LINE },
      toolCallList: [vapiCall('context-call', 'lookupInstructor', {
        calledNumber: '+61499999999',
        providerId: 'model-provider',
        businessId: 'model-business',
      })],
    })

    expect(result.status).toBe(200)
    expect(state.axiosCalls).toHaveLength(1)
    expect(state.axiosCalls[0].method).toBe('GET')
    expect(state.axiosCalls[0].url).toContain(encodeURIComponent(LINE))
    expect(state.axiosCalls[0].url).not.toContain('model-provider')
    expect(state.axiosCalls[0].url).not.toContain('model-business')
    const projected = JSON.parse(result.body.results[0].result)
    expect(projected.businessContext).toMatchObject({
      businessName: 'Trusted Driving School',
      openingHours: 'Weekdays',
      allowedActions: ['book', 'cancel', 'reschedule', 'message'],
    })
  })

  it('scopes legacy instructor-search results to the provider resolved from the assigned line', async () => {
    const state = loadMockServer({
      searchResponse: {
        recommendations: [{ id: PROVIDER_ID }, { id: 'other-provider' }],
        count: 2,
      },
    })
    const result = await invokeTool(state, 'findInstructors', { location: 'Perth' }, 'search-call')

    expect(result.status).toBe(200)
    expect(state.axiosCalls).toHaveLength(2)
    expect(state.axiosCalls[0].data).toMatchObject({ calledNumber: LINE, action: 'book' })
    const scoped = JSON.parse(result.body.results[0].result)
    expect(scoped.recommendations).toEqual([{ id: PROVIDER_ID }])
    expect(scoped.recommendations).not.toContainEqual({ id: 'other-provider' })
  })

  it('keeps every phone-dispatched tool behind an explicit phone policy', () => {
    const source = readFileSync(serverPath, 'utf8')
    const dispatch = source.match(/const TOOL_DISPATCH = \{([\s\S]*?)\n\};/)
    expect(dispatch).not.toBeNull()
    const names = [...dispatch![1].matchAll(/^\s*([A-Za-z][A-Za-z0-9]*):\s*\{/gm)]
      .map(match => match[1])
      .sort()

    expect(names).toEqual(Object.keys(PHONE_TOOL_POLICIES).sort())
    expect(names).toContain('lookupInstructor')
    expect(names).toContain('createBooking')
    expect(names).toContain('cancelBooking')
    expect(names).toContain('rescheduleBooking')
  })

  it('fails closed when the trusted line is missing and never invokes the legacy booking route', async () => {
    const noLine = loadMockServer()
    const missingLineResult = await invokeMessage(noLine, {
      type: 'tool-calls',
      toolCallList: [vapiCall('no-line', 'createBooking', {})],
    })
    expect(missingLineResult.status).toBe(200)
    expect(missingLineResult.body.results[0]).toMatchObject({ toolCallId: 'no-line', error: expect.any(String) })
    expect(noLine.axiosCalls).toHaveLength(0)

    expect(noLine.axiosCalls).toHaveLength(0)
  })

  it('rejects cancellation and rescheduling tool calls without matching customer verification before dispatch', async () => {
    for (const [name, args] of [
      ['cancelBooking', {}],
      ['cancelBooking', { verificationToken: `reschedule.${'b'.repeat(64)}` }],
      ['rescheduleBooking', { verificationToken: `cancel.${'c'.repeat(64)}` }],
    ] as const) {
      const state = loadMockServer()
      const result = await invokeTool(state, name, { id: 'booking-1', ...args })
      expect(result.status).toBe(200)
      expect(result.body.results[0].error).toBeDefined()
      expect(state.axiosCalls).toHaveLength(0)
    }
  })

  it('keeps the phone prompt aligned with shared context and requires direct keypad confirmation', () => {
    const prompt = readFileSync(PROMPT_PATH, 'utf8')

    expect(prompt).toContain('lookupInstructor')
    expect(prompt).toContain('allowedActions')
    expect(prompt).toContain('opening hours')
    expect(prompt).toContain('FAQs')
    expect(prompt).toContain('services')
    expect(prompt).toContain('packages')
    expect(prompt).toContain('timezone')
    expect(prompt).toContain('assigned provider only')
    expect(prompt).toContain('press 1 to confirm or 2 to decline')
    expect(prompt).toContain('model-generated `confirmed` argument')
    expect(prompt).toContain('check current availability')
    expect(prompt).toContain('purpose-bound verification token')
    expect(prompt).toContain('getCancellationPolicy')
    expect(prompt).toContain('prepareCancellationProposal')
    expect(prompt).toContain('prepareRescheduleProposal')
    expect(prompt).toContain('executeConfirmedProposal')
    expect(prompt).toContain('fresh keypad confirmation')
    expect(prompt).toContain('submitPhoneCallback')
    expect(prompt).toContain('clear affirmative answer')
    expect(prompt).toContain('silence, uncertainty, or ambiguous answer')
    expect(prompt).toContain('Do not supply or rely on a provider, business, instructor')
    expect(prompt).not.toContain('The current year is 2026')
    expect(prompt).not.toContain('Which instructor would you like?')
  })

  it.each([
    ['cancelBooking', `cancel.${'a'.repeat(64)}`],
    ['rescheduleBooking', `reschedule.${'b'.repeat(64)}`],
  ])('blocks direct %s even when customer verification is supplied', async (toolName, token) => {
    const state = loadMockServer()
    const result = await invokeTool(state, toolName, {
      id: 'booking-1',
      verificationToken: token,
      providerId: 'model-selected-provider',
      calledNumber: '+61499999999',
      ...(toolName === 'rescheduleBooking' ? { newDate: '2027-02-11', newTime: '11:00' } : {}),
    })

    expect(result.status).toBe(200)
    expect(result.body.results[0].error).toContain('Direct booking changes are disabled')
    expect(state.axiosCalls).toHaveLength(0)
  })

  it('returns no successful lifecycle mutation when the customer token is wrong for the action', async () => {
    const state = loadMockServer()
    const result = await invokeTool(state, 'cancelBooking', {
      id: 'booking-1',
      verificationToken: `reschedule.${'d'.repeat(64)}`,
    })

    expect(result.status).toBe(200)
    expect(result.body.results[0]).toMatchObject({ toolCallId: 'tool-call-1', error: expect.any(String) })
    expect(state.axiosCalls).toHaveLength(0)
  })

  it('authenticates keypad events before forwarding them and fails closed on an invalid core receipt', async () => {
    const state = loadMockServer()
    const unauthenticated = await invokeMessage(state, {
      type: 'conversation-update',
      timestamp: new Date().toISOString(),
      call: { id: 'call-confirm-1' },
      phoneNumber: { number: LINE },
      messages: [{ role: 'user', message: "User's Keypad Entry: 1", metadata: { keypadEntry: true } }],
    }, '')
    expect(unauthenticated.authenticated).toBe(false)
    expect(unauthenticated.status).toBe(401)
    expect(state.axiosCalls).toHaveLength(0)

    const authenticated = await invokeMessage(state, {
      type: 'conversation-update',
      timestamp: new Date().toISOString(),
      call: { id: 'call-confirm-1' },
      phoneNumber: { number: LINE },
      messages: [{ role: 'user', message: "User's Keypad Entry: 1", metadata: { keypadEntry: true } }],
    })
    expect(authenticated.status).toBe(200)
    expect(authenticated.body).toEqual({ received: true })
    expect(state.axiosCalls).toHaveLength(1)
    expect(state.axiosCalls[0].url).toBe('https://drivebook.test/api/voice/receptionist/proposals/keypad-decision')
  })
})
