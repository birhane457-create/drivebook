import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const {
  createPhoneCallbackOrchestrator,
  createPhoneCallbackFingerprint,
} = require('../drivebook-hybrid/services/phone-callback-orchestrator') as {
  createPhoneCallbackOrchestrator: (authority: { submitCallback: (request: any) => Promise<any> }) => {
    dispatchToolCall: (args: any, message: any, toolCallId: string) => Promise<any>
  }
  createPhoneCallbackFingerprint: (details: Record<string, unknown>) => string
}
const {
  createCorePhoneCallbackClient,
  CORE_PHONE_CALLBACK_PATH,
} = require('../drivebook-hybrid/services/core-phone-callback-client') as {
  createCorePhoneCallbackClient: (options: any) => { submitCallback: (request: any) => Promise<any> }
  CORE_PHONE_CALLBACK_PATH: string
}

const calledNumber = '+61412345678'
const callId = 'vapi-call-00001'
const toolCallId = 'tool-call-00001'
const details = {
  callerName: 'Sam Customer',
  callbackNumber: '0400 (123) 456',
  reason: 'Ask about lesson availability',
  preferredTime: 'Weekday afternoon',
  callerAgreed: true,
}
const message = { call: { id: callId }, phoneNumber: { number: calledNumber } }

function normalizedDetails() {
  return {
    callerName: 'Sam Customer',
    callbackNumber: '0400123456',
    reason: 'Ask about lesson availability',
    preferredTime: 'Weekday afternoon',
  }
}

function receipt(request: any, overrides: Record<string, unknown> = {}) {
  return {
    status: 'persisted',
    receiptId: 'receipt-00001',
    providerId: 'core-resolved-provider',
    callId: request.callId,
    calledNumber: request.calledNumber,
    requestFingerprint: request.requestFingerprint,
    savedAt: '2026-12-21T10:00:00.000Z',
    ...overrides,
  }
}

function parseToolResult(result: any) {
  return result?.result ? JSON.parse(result.result) : null
}

describe('phone callback orchestrator', () => {
  it('submits the read-back and explicitly agreed details to Core, then reports saved only for a matching durable receipt', async () => {
    const submitCallback = vi.fn(async (request: any) => receipt(request))
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const result = await orchestrator.dispatchToolCall(details, message, toolCallId)

    expect(parseToolResult(result)).toEqual({ saved: true, message: 'Your callback request was saved.' })
    expect(submitCallback).toHaveBeenCalledOnce()
    const request = submitCallback.mock.calls[0][0]
    expect(request).toEqual({
      callId,
      calledNumber,
      callbackDetails: normalizedDetails(),
      callerAgreement: { status: 'affirmative', source: 'assistant-reported-spoken-affirmative-after-readback' },
      requestFingerprint: createPhoneCallbackFingerprint(normalizedDetails()),
    })
    expect(request).not.toHaveProperty('providerId')
    expect(request).not.toHaveProperty('businessId')
  })

  it('does not submit after the caller declines', async () => {
    const submitCallback = vi.fn()
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const result = await orchestrator.dispatchToolCall({ ...details, callerAgreed: false }, message, toolCallId)

    expect(parseToolResult(result)).toEqual({
      saved: false,
      message: 'The caller did not agree to the callback request. Nothing was submitted.',
    })
    expect(submitCallback).not.toHaveBeenCalled()
  })

  it('does not infer consent from a missing answer or silence', async () => {
    const submitCallback = vi.fn()
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const result = await orchestrator.dispatchToolCall({ ...details, callerAgreed: undefined }, message, toolCallId)

    expect(result.error).toContain('Clear caller agreement is required')
    expect(result.error).toContain('No callback was submitted')
    expect(submitCallback).not.toHaveBeenCalled()
  })

  it.each([
    ['missing caller name', { ...details, callerName: '  ' }],
    ['invalid callback number', { ...details, callbackNumber: '12' }],
    ['missing reason', { ...details, reason: '' }],
    ['oversized preferred time', { ...details, preferredTime: 'x'.repeat(121) }],
  ])('rejects %s before calling Core', async (_label, invalidDetails) => {
    const submitCallback = vi.fn()
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const result = await orchestrator.dispatchToolCall(invalidDetails, message, toolCallId)

    expect(result.error).toBeDefined()
    expect(submitCallback).not.toHaveBeenCalled()
  })

  it.each([
    ['providerId', { ...details, providerId: 'model-provider' }],
    ['businessId', { ...details, businessId: 'model-business' }],
    ['callId', { ...details, callId: 'model-call-00001' }],
    ['calledNumber', { ...details, calledNumber: '+61499999999' }],
  ])('rejects model-supplied %s identity instead of treating it as authority', async (_label, overridden) => {
    const submitCallback = vi.fn()
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const result = await orchestrator.dispatchToolCall(overridden, message, toolCallId)

    expect(result.error).toContain('authenticated phone event')
    expect(submitCallback).not.toHaveBeenCalled()
  })

  it.each([
    ['missing Vapi call ID', { ...message, call: {} }],
    ['invalid trusted destination number', { ...message, phoneNumber: { number: '0400123456' } }],
  ])('fails closed for %s', async (_label, invalidMessage) => {
    const submitCallback = vi.fn()
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const result = await orchestrator.dispatchToolCall(details, invalidMessage, toolCallId)

    expect(result.error).toContain('Trusted phone call identity')
    expect(submitCallback).not.toHaveBeenCalled()
  })

  it('returns the same original receipt on exact retries without local persistence', async () => {
    let invocationCount = 0
    const submitCallback = vi.fn(async (request: any) => {
      invocationCount += 1
      return receipt(request, { status: invocationCount === 1 ? 'persisted' : 'replayed' })
    })
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const first = await orchestrator.dispatchToolCall(details, message, toolCallId)
    const retry = await orchestrator.dispatchToolCall(details, message, 'tool-call-00002')

    expect(parseToolResult(first)?.saved).toBe(true)
    expect(parseToolResult(retry)).toEqual({ saved: true, message: 'This callback request was already saved.' })
    expect(submitCallback).toHaveBeenCalledTimes(2)
    expect(submitCallback.mock.calls[0][0].requestFingerprint).toBe(submitCallback.mock.calls[1][0].requestFingerprint)
  })

  it('returns a conflict when the same provider/call id is retried with changed details', async () => {
    const submitCallback = vi.fn().mockResolvedValue({ status: 'conflict' })
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const result = await orchestrator.dispatchToolCall({ ...details, reason: 'Different reason' }, message, toolCallId)

    expect(result.error).toContain('different details')
    expect(result.error).toContain('not changed')
  })

  it('sends duplicate tool invocations to Core with the same idempotency fingerprint', async () => {
    let invocationCount = 0
    const submitCallback = vi.fn(async (request: any) => {
      invocationCount += 1
      return receipt(request, { status: invocationCount === 1 ? 'persisted' : 'replayed' })
    })
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const results = await Promise.all([
      orchestrator.dispatchToolCall(details, message, 'tool-call-00001'),
      orchestrator.dispatchToolCall(details, message, 'tool-call-00002'),
    ])

    expect(results.every(result => parseToolResult(result)?.saved === true)).toBe(true)
    expect(submitCallback).toHaveBeenCalledTimes(2)
    expect(submitCallback.mock.calls[0][0].callId).toBe(submitCallback.mock.calls[1][0].callId)
    expect(submitCallback.mock.calls[0][0].requestFingerprint).toBe(submitCallback.mock.calls[1][0].requestFingerprint)
  })

  it('reports provider authorization failure without claiming the request was recorded', async () => {
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback: vi.fn().mockResolvedValue({ status: 'unauthorized' }) })

    const result = await orchestrator.dispatchToolCall(details, message, toolCallId)

    expect(result.error).toContain('not authorized')
    expect(result.error).toContain('No callback was recorded')
  })

  it('reports Core unavailability without a local success fallback', async () => {
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback: vi.fn().mockRejectedValue(new Error('offline')) })

    const result = await orchestrator.dispatchToolCall(details, message, toolCallId)

    expect(result.error).toContain('unavailable')
    expect(result.error).toContain('not recorded')
  })

  it.each([
    ['wrong call', { callId: 'other-call-00001' }],
    ['wrong called number', { calledNumber: '+61499999999' }],
    ['wrong fingerprint', { requestFingerprint: 'f'.repeat(64) }],
    ['missing provider resolution', { providerId: '' }],
    ['missing receipt ID', { receiptId: '' }],
    ['invalid save timestamp', { savedAt: 'not-a-date' }],
  ])('does not claim persistence for a receipt with %s', async (_label, mismatch) => {
    const submitCallback = vi.fn(async (request: any) => receipt(request, mismatch))
    const orchestrator = createPhoneCallbackOrchestrator({ submitCallback })

    const result = await orchestrator.dispatchToolCall(details, message, toolCallId)

    expect(result.error).toContain('not recorded')
  })
})

describe('Core phone callback client', () => {
  it('posts only to the proposed Core endpoint using the service credential', async () => {
    const axios = vi.fn().mockResolvedValue({ status: 201, data: { status: 'persisted' } })
    const client = createCorePhoneCallbackClient({
      axios,
      baseUrl: 'https://drivebook.test/',
      apiKey: 'mock-service-key',
      timeoutMs: 1000,
    })

    await client.submitCallback({ callId, calledNumber, callbackDetails: normalizedDetails() })

    expect(CORE_PHONE_CALLBACK_PATH).toBe('/api/voice/receptionist/callbacks')
    expect(axios).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST',
      url: 'https://drivebook.test/api/voice/receptionist/callbacks',
      headers: expect.objectContaining({ 'x-api-key': 'mock-service-key' }),
      timeout: 1000,
    }))
  })

  it('fails closed when Core configuration is missing', async () => {
    const axios = vi.fn()
    const client = createCorePhoneCallbackClient({ axios, baseUrl: '', apiKey: '' })

    await expect(client.submitCallback({})).rejects.toThrow('not configured')
    expect(axios).not.toHaveBeenCalled()
  })

  it.each([
    [403, 'unauthorized'],
    [409, 'conflict'],
  ])('maps Core HTTP %s to %s without success', async (status, expected) => {
    const axios = vi.fn().mockResolvedValue({ status, data: { ignored: true } })
    const client = createCorePhoneCallbackClient({ axios, baseUrl: 'https://drivebook.test', apiKey: 'mock-key' })

    await expect(client.submitCallback({})).resolves.toEqual({ status: expected })
  })
})
