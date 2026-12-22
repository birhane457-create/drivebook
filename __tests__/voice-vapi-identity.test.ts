import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { getTrustedInboundNumber } = require('../drivebook-hybrid/utils/trusted-inbound-number') as {
  getTrustedInboundNumber: (message: unknown) => string | null
}
const {
  getPhoneToolPolicy,
  sanitizePhoneToolArgs,
  buildPhoneAuthorizationPayload,
} = require('../drivebook-hybrid/utils/phone-tool-policy') as {
  getPhoneToolPolicy: (name: string, args: Record<string, unknown>) => Record<string, unknown> | null
  sanitizePhoneToolArgs: (name: string, args: Record<string, unknown>, providerId: string | null) => Record<string, unknown> | null
  buildPhoneAuthorizationPayload: (
    name: string,
    policy: Record<string, unknown>,
    args: Record<string, unknown>,
    calledNumber: string,
  ) => Record<string, unknown>
}
const { createVerifyVapiSecret } = require('../drivebook-hybrid/utils/vapi-webhook-auth') as {
  createVerifyVapiSecret: (config: Record<string, string | undefined>) => (req: any, res: any, next: () => void) => unknown
}

const TRUSTED_LINE = '+61412345678'

function runVapiGuard(config: { NODE_ENV?: string; VAPI_WEBHOOK_SECRET?: string }, providedSecret?: string) {
  const guard = createVerifyVapiSecret(config)
  const state: { status?: number; body?: unknown; nextCalls: number } = { nextCalls: 0 }
  const response = {
    status(code: number) { state.status = code; return this },
    json(body: unknown) { state.body = body; return this },
  }
  guard({ path: '/', headers: providedSecret ? { 'x-vapi-secret': providedSecret } : {} }, response, () => {
    state.nextCalls += 1
  })
  return state
}

describe('Vapi telephone identity boundary', () => {
  it('takes the destination only from authenticated Vapi message metadata', () => {
    const message = {
      phoneNumber: { number: TRUSTED_LINE },
      toolCallList: [{
        id: 'call-1',
        function: { name: 'createBooking', arguments: JSON.stringify({
          providerId: 'attacker-provider',
          calledNumber: '+61499999999',
          phone: '+61488888888',
        }) },
      }],
    }

    expect(getTrustedInboundNumber(message)).toBe(TRUSTED_LINE)
    expect(getTrustedInboundNumber({
      toolCallList: message.toolCallList,
    })).toBeNull()
  })

  it('authenticates Vapi before the root webhook handler is registered for dispatch', () => {
    const source = readFileSync(new URL('../drivebook-hybrid/server.js', import.meta.url), 'utf8')
    const authentication = source.indexOf('app.use(verifyVapiSecret)')
    const webhook = source.indexOf("app.post('/', async (req, res) =>")

    expect(authentication).toBeGreaterThanOrEqual(0)
    expect(webhook).toBeGreaterThan(authentication)
    expect(source).toContain('getTrustedInboundNumber(message)')
  })

  it('blocks unauthenticated events before dispatch and accepts only the configured secret', () => {
    for (const NODE_ENV of ['development', 'production']) {
      const missing = runVapiGuard({ NODE_ENV, VAPI_WEBHOOK_SECRET: 'mock-vapi-secret' })
      expect(missing.status).toBe(401)
      expect(missing.nextCalls).toBe(0)
      expect(JSON.stringify(missing.body)).not.toContain('mock-vapi-secret')

      const incorrect = runVapiGuard({ NODE_ENV, VAPI_WEBHOOK_SECRET: 'mock-vapi-secret' }, 'wrong-secret')
      expect(incorrect.status).toBe(401)
      expect(incorrect.nextCalls).toBe(0)
      expect(JSON.stringify(incorrect.body)).not.toContain('mock-vapi-secret')
      expect(incorrect.body).toEqual(missing.body)

      const valid = runVapiGuard({ NODE_ENV, VAPI_WEBHOOK_SECRET: 'mock-vapi-secret' }, 'mock-vapi-secret')
      expect(valid.status).toBeUndefined()
      expect(valid.nextCalls).toBe(1)
    }
  })

  it('fails closed when VAPI_WEBHOOK_SECRET is missing in every environment', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      const missingSecret = runVapiGuard({ NODE_ENV })
      expect(missingSecret.status).toBe(401)
      expect(missingSecret.body).toEqual({ error: 'Unauthorized' })
      expect(missingSecret.nextCalls).toBe(0)

      const blankSecret = runVapiGuard({ NODE_ENV, VAPI_WEBHOOK_SECRET: '   ' }, ' ')
      expect(blankSecret.status).toBe(401)
      expect(blankSecret.nextCalls).toBe(0)
    }
  })

  it('accepts only supported availability purposes and preserves cancellation/rescheduling policy', () => {
    for (const purpose of ['book', 'cancel', 'reschedule']) {
      expect(getPhoneToolPolicy('getAvailableSlots', { purpose })).toMatchObject({ action: purpose })
    }
    expect(getPhoneToolPolicy('getAvailableSlots', { purpose: 'message' })).toBeNull()
    expect(getPhoneToolPolicy('getPackages', { purpose: 'book' })).toBeNull()
  })

  it('replaces model-supplied provider identity with the provider resolved from the trusted line', () => {
    const args = {
      providerId: 'attacker-provider',
      businessId: 'attacker-business',
      calledNumber: '+61499999999',
      packageType: 'PACKAGE_6',
      serviceName: 'Driving lesson',
      customerEmail: 'customer@example.test',
    }
    const clean = sanitizePhoneToolArgs('createBooking', args, 'provider-from-assigned-line')

    expect(clean).toMatchObject({
      providerId: 'provider-from-assigned-line',
      packageType: 'PACKAGE_6',
      serviceName: 'Driving lesson',
      customerEmail: 'customer@example.test',
    })
    expect(clean).not.toHaveProperty('businessId')
    expect(clean).not.toHaveProperty('calledNumber')

    const cancelArgs = {
      id: 'booking-1',
      verificationToken: `cancel.${'a'.repeat(64)}`,
      providerId: 'attacker-provider',
      calledNumber: '+61499999999',
    }
    const policy = getPhoneToolPolicy('cancelBooking', cancelArgs)
    expect(policy).not.toBeNull()
    expect(buildPhoneAuthorizationPayload('cancelBooking', policy!, cancelArgs, TRUSTED_LINE))
      .toMatchObject({ calledNumber: TRUSTED_LINE, bookingId: 'booking-1', action: 'cancel' })
  })
})
