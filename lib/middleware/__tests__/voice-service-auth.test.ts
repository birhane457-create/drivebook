import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { authenticateVoiceService } from '../voiceServiceAuth'

function request(headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/voice/assistant-request', { headers })
}

describe('voice-service shared-secret authentication', () => {
  beforeEach(() => vi.unstubAllEnvs())
  afterEach(() => vi.unstubAllEnvs())

  it('rejects requests without credentials', () => {
    vi.stubEnv('VOICE_SERVICE_API_KEY', '')
    vi.stubEnv('VAPI_WEBHOOK_SECRET', '')
    const result = authenticateVoiceService(request())
    expect(result.authenticated).toBe(false)
    expect(result.response?.status).toBe(401)
  })

  it('rejects incorrect internal and forwarded Vapi secrets', () => {
    vi.stubEnv('VOICE_SERVICE_API_KEY', 'expected-internal-key')
    vi.stubEnv('VAPI_WEBHOOK_SECRET', 'expected-vapi-secret')
    expect(authenticateVoiceService(request({ 'x-api-key': 'wrong' })).response?.status).toBe(403)
    expect(authenticateVoiceService(request({ 'x-vapi-secret': 'wrong' })).response?.status).toBe(403)
  })

  it('accepts the configured internal shared key', () => {
    vi.stubEnv('VOICE_SERVICE_API_KEY', 'expected-internal-key')
    expect(authenticateVoiceService(request({ 'x-api-key': 'expected-internal-key' })).authenticated).toBe(true)
  })

  it('accepts the configured forwarded Vapi shared secret', () => {
    vi.stubEnv('VAPI_WEBHOOK_SECRET', 'expected-vapi-secret')
    expect(authenticateVoiceService(request({ 'x-vapi-secret': 'expected-vapi-secret' })).authenticated).toBe(true)
  })
})
