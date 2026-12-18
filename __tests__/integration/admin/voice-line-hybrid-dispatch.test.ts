/**
 * Hybrid tool dispatch — requestCallback wiring and callback persistence
 *
 * Correction 1 of the final code review: the dynamic assistant exposes the
 * requestCallback function tool, and the drivebook-hybrid TOOL_DISPATCH
 * registry must dispatch it to the existing callback implementation. This
 * suite verifies both halves without duplicating any callback workflow:
 *
 *   Contract half — reads the committed hybrid server source and asserts:
 *     - TOOL_DISPATCH contains requestCallback targeting POST /api/voice/callbacks
 *     - dispatchToolCall is registry-guarded and returns the unknown-tool error
 *     - the tool-calls handler maps requestCallback onto providerId + callId
 *       before dispatching, and rejects callbacks without an active line
 *     - non-driving tool gating is preserved (no authorisation weakening)
 *
 *   Functional half — invokes the real POST /api/voice/callbacks route with the
 *     voice service API key and proves:
 *     - the callback persists through the existing saveCallback service
 *     - a repeated Vapi tool result for the same provider/call id stays a
 *       single row (idempotent ON CONFLICT) — matching the hybrid's
 *       tool-result retry semantics
 *     - auth and validation failures are rejected
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { POST as callbackPOST } from '@/app/api/voice/callbacks/route'

const P = `hyb_${Date.now()}`

function hybridServerSource(): string {
  return readFileSync(join(process.cwd(), 'drivebook-hybrid', 'server.js'), 'utf8')
}

function makeCallbackReq(body: unknown, apiKey: string | null): NextRequest {
  return new NextRequest('http://localhost/api/voice/callbacks', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { 'x-api-key': apiKey } : {}),
    },
    body: JSON.stringify(body),
  })
}

describe('Hybrid requestCallback dispatch and callback persistence', () => {
  let source: string
  const goodKey = `${P}_voice_key`

  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? ''
    if (!dbUrl.includes('drivebook_test') && !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1')) {
      throw new Error(`SAFETY: DATABASE_URL must target test database. Got: ${dbUrl.slice(0, 60)}`)
    }
    process.env.VOICE_SERVICE_API_KEY = goodKey
    source = hybridServerSource()

    // VoiceCallback.providerId is FK-constrained to Provider — create the
    // provider rows the dispatch target will attribute callbacks to.
    await prisma.provider.create({
      data: { id: `${P}_provider`, name: `${P} Provider`, phone: '0400000101', hourlyRate: 60 },
    })
    await prisma.provider.create({
      data: { id: `${P}_provider_dup`, name: `${P} Provider Dup`, phone: '0400000102', hourlyRate: 60 },
    })
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "VoiceCallback" WHERE "providerId" LIKE ${P + '%'}`
    await prisma.$executeRaw`DELETE FROM "Provider" WHERE id LIKE ${P + '%'}`
    delete process.env.VOICE_SERVICE_API_KEY
  })

  // ── Hybrid registry and handler contract ──────────────────────────────────

  it('HYB-01: TOOL_DISPATCH routes requestCallback to the existing callback API', () => {
    const entry = source.match(/requestCallback:\s*\{\s*method:\s*'POST',\s*targetPath:\s*'([^']+)'\s*\}/)
    expect(entry).not.toBeNull()
    expect(entry![1]).toBe('/api/voice/callbacks')
  })

  it('HYB-02: dispatchToolCall guards the registry and returns the unknown-tool error', () => {
    // Registry membership is checked with hasOwn — unknown names cannot
    // dispatch through prototype pollution or inherited keys.
    expect(source).toContain('Object.hasOwn(TOOL_DISPATCH, toolName)')
    // Unknown tools yield a structured error result for the tool result list.
    expect(source).toContain("return { error: 'Unknown tool' }")
  })

  it('HYB-03: tool-calls handler maps requestCallback onto provider and call identity', () => {
    expect(source).toContain("name === 'requestCallback'")
    // Dispatch payload carries providerId from the resolved line and the Vapi
    // call id — the callback service keys on exactly these values.
    expect(source).toContain('providerId: line.id')
    expect(source).toContain('callId,')
    // Caller-confirmed details are forwarded from the tool arguments.
    expect(source).toContain('callerName: args.callerName')
    expect(source).toContain('callbackNumber: args.callbackNumber')
    expect(source).toContain('reason: args.reason')
  })

  it('HYB-04: requestCallback requires an active dedicated line — authorisation preserved', () => {
    expect(source).toContain('Callback requests require an active dedicated line')
    // Non-driving lines keep their restricted tool set.
    expect(source).toContain('dedicatedDrivingTools')
    expect(source).toContain('This action is unavailable on this line')
  })

  it('HYB-05: tool results are returned per toolCallId for Vapi consumption', () => {
    expect(source).toContain('message?.type === \'tool-calls\'')
    expect(source).toContain('toolCallId: call.id')
    expect(source).toContain('results')
  })

  // ── Existing callback endpoint behaviour (dispatch target) ─────────────────

  it('HYB-06: callback route persists through the existing service', async () => {
    const providerId = `${P}_provider`
    const callId = `${P}_call_1`
    const body = {
      providerId,
      callId,
      callerName: 'Caller One',
      callbackNumber: '+61400001111',
      reason: 'Wants a quote for a ten-hour package.',
      preferredTime: 'tomorrow morning',
    }

    const res = await callbackPOST(makeCallbackReq(body, goodKey))
    expect(res.status).toBe(200)
    const payload = await res.json()
    expect(payload.saved).toBe(true)

    const rows = await prisma.$queryRaw<Array<{ providerId: string; callId: string }>>`
      SELECT "providerId", "callId" FROM "VoiceCallback"
       WHERE "providerId" = ${providerId} AND "callId" = ${callId}`
    expect(rows.length).toBe(1)
    expect(rows[0].providerId).toBe(providerId)
    expect(rows[0].callId).toBe(callId)
  })

  it('HYB-07: repeated tool result for the same provider/call id stays one row', async () => {
    const providerId = `${P}_provider_dup`
    const callId = `${P}_call_dup`
    const body = {
      providerId,
      callId,
      callerName: 'Caller Two',
      callbackNumber: '+61400002222',
      reason: 'Second transmission of the same tool call.',
    }

    const first = await callbackPOST(makeCallbackReq(body, goodKey))
    const second = await callbackPOST(makeCallbackReq(body, goodKey))
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect((await second.json()).saved).toBe(true)

    const rows = await prisma.$queryRaw<Array<{ callId: string }>>`
      SELECT "callId" FROM "VoiceCallback"
       WHERE "providerId" = ${providerId} AND "callId" = ${callId}`
    expect(rows.length).toBe(1)
  })

  it('HYB-08: callback route rejects unauthenticated dispatch', async () => {
    const res = await callbackPOST(makeCallbackReq({
      providerId: `${P}_provider`,
      callId: `${P}_call_auth`,
      callerName: 'No Auth',
      callbackNumber: '+61400003333',
      reason: 'Should be rejected.',
    }, null))
    expect(res.status).toBe(401)
  })

  it('HYB-09: callback route rejects invalid tool arguments', async () => {
    const res = await callbackPOST(makeCallbackReq({
      providerId: `${P}_provider}`,
      callId: '',
      callerName: '',
      callbackNumber: 'not-a-number',
      reason: '',
    }, goodKey))
    expect(res.status).toBe(400)
  })
})
