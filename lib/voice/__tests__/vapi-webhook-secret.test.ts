import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isValidVapiWebhookSecret } from '../vapi-webhook-secret.js'

describe('Vapi shared-secret request guard', () => {
  it('rejects a missing configured secret regardless of runtime environment', () => {
    expect(isValidVapiWebhookSecret('provided-secret', undefined)).toBe(false)
    expect(isValidVapiWebhookSecret('provided-secret', '')).toBe(false)
    expect(isValidVapiWebhookSecret('provided-secret', '   ')).toBe(false)
  })

  it('rejects missing, non-string and incorrect credentials', () => {
    expect(isValidVapiWebhookSecret(undefined, 'configured-secret')).toBe(false)
    expect(isValidVapiWebhookSecret(['configured-secret'], 'configured-secret')).toBe(false)
    expect(isValidVapiWebhookSecret('incorrect-secret', 'configured-secret')).toBe(false)
  })

  it('accepts the exact configured credential', () => {
    expect(isValidVapiWebhookSecret('configured-secret', 'configured-secret')).toBe(true)
  })

  it('uses fail-closed secret validation in the Hybrid middleware', () => {
    const source = readFileSync(path.join(process.cwd(), 'drivebook-hybrid/middleware/auth.js'), 'utf8')
    const start = source.indexOf('function verifyVapiSecret(')
    const end = source.indexOf('function ipRateLimit(', start)
    const middleware = source.slice(start, end)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(middleware).toContain('isValidVapiWebhookSecret(provided, secret)')
    expect(middleware).toContain("return res.status(401).json({")
    expect(middleware).not.toContain('config.NODE_ENV')
  })
})
