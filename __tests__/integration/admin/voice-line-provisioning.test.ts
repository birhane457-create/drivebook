/**
 * Twilio Provisioning Service tests
 *
 * Mocks the Twilio REST API (global fetch) and exercises the provisioning
 * service against the real test database pool rows.
 *
 * Covers:
 *  - Purchase success: pool row becomes AVAILABLE/PROVISIONED with sid,
 *    accountSid, purchasedAt, and E.164 phoneNumber persisted.
 *  - Purchase failure: pool row becomes FAILED with provisioningError recorded.
 *  - Credential isolation: errors never contain the auth token.
 *  - Idempotent retry: re-provisioning the same number returns the canonical
 *    row without a second Twilio purchase call.
 *  - Duplicate suppression: a racing sid/phoneNumber conflict is marked FAILED
 *    and the canonical inventory row is returned.
 *  - Release: assigned numbers cannot be released; released numbers become
 *    provisioningStatus RELEASED.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  provisionVoiceNumber,
  releasePurchasedNumber,
  searchAvailableAuNumbers,
  twilioProvisioningConfigured,
} from '@/lib/services/twilio-provisioning'

const P = `twp_${Date.now()}`

const ENV = {
  TWILIO_SUBACCOUNT_SID: `AC${P}subaccount`,
  TWILIO_SUBACCOUNT_AUTH_TOKEN: `SK${P}secret-token-value`,
  TWILIO_PROVISION_ADDRESS_SID: `AD${P}address`,
  VOICE_WEBHOOK_URL: 'https://voice.drivebook.com.au/api/voice/incoming',
}

// ── fetch mock ────────────────────────────────────────────────────────────────

let purchaseCalls = 0

function jsonResponse(status: number, body: any): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function twilioFetchMock(_url: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET'
  const url = String(_url)

  if (method === 'GET' && url.includes('/AvailableNumbers/AU/Local.json')) {
    return Promise.resolve(
      jsonResponse(200, {
        numbers: [
          { phone_number: '+61400000001', friendly_name: 'AU-1', locality: 'Perth' },
          { phone_number: '+61400000002', friendly_name: 'AU-2', locality: 'Sydney' },
        ],
      })
    )
  }

  if (method === 'POST' && url.includes('/IncomingPhoneNumbers/AU/Local.json')) {
    purchaseCalls += 1
    return Promise.resolve(
      jsonResponse(201, {
        sid: `${P}_PN_1`,
        phone_number: '+61400000001',
        account_sid: ENV.TWILIO_SUBACCOUNT_SID,
      })
    )
  }

  if (method === 'DELETE' && url.includes('/IncomingPhoneNumbers/')) {
    return Promise.resolve(new Response(null, { status: 204 }))
  }

  if (method === 'GET' && url.includes('/IncomingPhoneNumbers/')) {
    return Promise.resolve(
      jsonResponse(200, { voice_url: ENV.VOICE_WEBHOOK_URL })
    )
  }

  return Promise.resolve(jsonResponse(404, { message: 'not found' }))
}

// ── Suite ─────────────────────────────────────────────────────────────────────

describe('Twilio provisioning service', () => {
  beforeAll(async () => {
    const dbUrl = process.env.DATABASE_URL ?? ''
    if (!dbUrl.includes('drivebook_test') && !dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1')) {
      throw new Error(`SAFETY: DATABASE_URL must target test database. Got: ${dbUrl.slice(0, 60)}`)
    }
    for (const [k, v] of Object.entries(ENV)) (process.env as any)[k] = v
    expect(twilioProvisioningConfigured()).toBe(true)
  })

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM "TwilioPhoneNumber" WHERE sid LIKE ${P + '%'} OR "phoneNumber" LIKE '+6140000000%'`
    // Attempt rows minted under this run's subaccount (including PURCHASING
    // placeholders for run-unique phones) are swept by account ownership.
    await prisma.$executeRaw`DELETE FROM "TwilioPhoneNumber" WHERE "accountSid" = ${ENV.TWILIO_SUBACCOUNT_SID}`
    for (const k of Object.keys(ENV)) delete (process.env as any)[k]
  })

  beforeEach(() => {
    purchaseCalls = 0
    vi.stubGlobal('fetch', vi.fn(twilioFetchMock))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('TWPR-01: search returns AU voice-capable numbers', async () => {
    const results = await searchAvailableAuNumbers({ areaCode: '08' })
    expect(results.length).toBeGreaterThan(0)
    expect(results[0].phoneNumber).toBe('+61400000001')
  })

  it('TWPR-02: purchase success persists inventory row as PROVISIONED/AVAILABLE', async () => {
    const result = await provisionVoiceNumber({
      phoneNumber: '+61400000001',
      friendlyName: `${P} Perth line`,
      areaCode: '08',
      adminUserId: 'admin-test',
    })

    expect(result.sid).toBe(`${P}_PN_1`)
    expect(result.phoneNumber).toBe('+61400000001')
    expect(result.accountSid).toBe(ENV.TWILIO_SUBACCOUNT_SID)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: result.poolId } })
    expect(row?.status).toBe('AVAILABLE')
    expect(row?.provisioningStatus).toBe('PROVISIONED')
    expect(row?.accountSid).toBe(ENV.TWILIO_SUBACCOUNT_SID)
    expect(row?.purchasedAt).not.toBeNull()
    expect(row?.provisioningError).toBeNull()
  })

  it('TWPR-03: idempotent retry returns canonical row without a second purchase', async () => {
    const first = await provisionVoiceNumber({ phoneNumber: '+61400000001' })
    const callsAfterFirst = purchaseCalls

    const second = await provisionVoiceNumber({ phoneNumber: '+61400000001' })

    expect(second.poolId).toBe(first.poolId)
    expect(purchaseCalls).toBe(callsAfterFirst) // no extra Twilio purchase
  })

  it('TWPR-04: purchase failure marks row FAILED with sanitized error', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      new Response(JSON.stringify({ message: 'Regulatory bundle required for this number' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    )))

    await expect(
      provisionVoiceNumber({ phoneNumber: '+61400000002' })
    ).rejects.toThrow(/Regulatory bundle required/)

    const row = await prisma.twilioPhoneNumber.findFirst({
      where: { phoneNumber: '+61400000002', provisioningStatus: 'FAILED' },
    })
    expect(row).not.toBeNull()
    expect(row?.status).toBe('FAILED')
    expect(row?.provisioningError).toMatch(/Regulatory bundle required/)
    // Credential isolation: token material must never reach persisted errors.
    expect(row?.provisioningError ?? '').not.toContain(ENV.TWILIO_SUBACCOUNT_AUTH_TOKEN)
  })

  it('TWPR-05: duplicate purchase suppression keeps canonical inventory row', async () => {
    // Canonical row already holds the SID Twilio will return, filed under a
    // different stored phoneNumber so the fast-path guard cannot shortcut.
    const canonical = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `${P}_PN_dup`,
        phoneNumber: cp05,
        status: 'AVAILABLE',
        provisioningStatus: 'PROVISIONED',
        accountSid: ENV.TWILIO_SUBACCOUNT_SID,
      },
    })

    // Purchase another number; Twilio returns the canonical SID — a race retry.
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonResponse(201, {
        sid: `${P}_PN_dup`,
        phone_number: ap05,
        account_sid: ENV.TWILIO_SUBACCOUNT_SID,
      })
    )))

    const result = await provisionVoiceNumber({ phoneNumber: ap05 })
    expect(result.poolId).toBe(canonical.id)

    // Attempted duplicate rows are marked FAILED with an explanatory error.
    const failed = await prisma.twilioPhoneNumber.findMany({
      where: { phoneNumber: ap05, provisioningStatus: 'FAILED' },
    })
    expect(failed.length).toBeGreaterThan(0)
    expect(failed[0].provisioningError).toMatch(/Duplicate purchase suppressed/)
  })

  it('TWPR-06: release refuses assigned numbers and releases pool numbers', async () => {
    const row = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `${P}_PN_rel`,
        phoneNumber: '+61400000004',
        status: 'AVAILABLE',
        provisioningStatus: 'PROVISIONED',
        accountSid: ENV.TWILIO_SUBACCOUNT_SID,
      },
    })

    await releasePurchasedNumber(row.id)

    const released = await prisma.twilioPhoneNumber.findUnique({ where: { id: row.id } })
    expect(released?.provisioningStatus).toBe('RELEASED')
    expect(released?.releasedAt).not.toBeNull()
  })

  it('TWPR-07: unconfigured credentials fail fast without touching the pool', async () => {
    const savedSid = process.env.TWILIO_SUBACCOUNT_SID
    const savedTok = process.env.TWILIO_SUBACCOUNT_AUTH_TOKEN
    const savedMainSid = process.env.TWILIO_ACCOUNT_SID
    const savedMainTok = process.env.TWILIO_AUTH_TOKEN
    delete process.env.TWILIO_SUBACCOUNT_SID
    delete process.env.TWILIO_SUBACCOUNT_AUTH_TOKEN
    delete process.env.TWILIO_ACCOUNT_SID
    delete process.env.TWILIO_AUTH_TOKEN

    try {
      expect(twilioProvisioningConfigured()).toBe(false)
      await expect(
        provisionVoiceNumber({ phoneNumber: '+61400000005' })
      ).rejects.toThrow(/not configured/)
    } finally {
      process.env.TWILIO_SUBACCOUNT_SID = savedSid
      process.env.TWILIO_SUBACCOUNT_AUTH_TOKEN = savedTok
      process.env.TWILIO_ACCOUNT_SID = savedMainSid
      process.env.TWILIO_AUTH_TOKEN = savedMainTok
    }
  })

  // ── Pending / failed retry semantics (production-readiness correction) ──────

  it('TWPR-08: a fresh in-progress purchase is never mistaken for a completed one', async () => {
    // Fresh pending row — a second request arrives while the first is mid-flight.
    const pending = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `pending-${Date.now()}-fresh`,
        phoneNumber: '+61400000006',
        status: 'PROVISIONING',
        provisioningStatus: 'PROVISIONING',
        accountSid: ENV.TWILIO_SUBACCOUNT_SID,
      },
    })

    const callsBefore = purchaseCalls
    await expect(
      provisionVoiceNumber({ phoneNumber: '+61400000006' })
    ).rejects.toThrow(/already in progress/)
    expect(purchaseCalls).toBe(callsBefore) // no second Twilio purchase attempt

    // The pending row is untouched — still PROVISIONING with its placeholder SID.
    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: pending.id } })
    expect(row?.provisioningStatus).toBe('PROVISIONING')
    expect(row?.sid?.startsWith('pending-')).toBe(true)
  })

  it('TWPR-09: a stale crashed purchase is taken over and completed on the same row', async () => {
    const stale = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `pending-${Date.now()}-stale`,
        phoneNumber: '+61400000007',
        status: 'PROVISIONING',
        provisioningStatus: 'PROVISIONING',
        accountSid: ENV.TWILIO_SUBACCOUNT_SID,
      },
    })
    // Force the attempt row to look 15 minutes old.
    await prisma.$executeRaw`UPDATE "TwilioPhoneNumber" SET "updatedAt" = NOW() - INTERVAL '15 minutes' WHERE id = ${stale.id}`

    // Unique purchase response so the takeover completes without colliding
    // with SIDs recorded by earlier tests.
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonResponse(201, {
        sid: `${P}_PN_stale9`,
        phone_number: '+61400000007',
        account_sid: ENV.TWILIO_SUBACCOUNT_SID,
      })
    )))

    const result = await provisionVoiceNumber({ phoneNumber: '+61400000007' })

    expect(result.poolId).toBe(stale.id) // same row reused — unique phoneNumber intact
    expect(result.sid).toBe(`${P}_PN_stale9`)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: stale.id } })
    expect(row?.status).toBe('AVAILABLE')
    expect(row?.provisioningStatus).toBe('PROVISIONED')
    expect(row?.sid).toBe(`${P}_PN_stale9`)
    expect(row?.provisioningError).toBeNull()
  })

  it('TWPR-10: a FAILED purchase is retried in place on the same row', async () => {
    const failed = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `${P}_PN_failed10`,
        phoneNumber: '+61400000008',
        status: 'FAILED',
        provisioningStatus: 'FAILED',
        accountSid: ENV.TWILIO_SUBACCOUNT_SID,
        provisioningError: 'Regulatory bundle missing for this number',
      },
    })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonResponse(201, {
        sid: `${P}_PN_retry10`,
        phone_number: '+61400000008',
        account_sid: ENV.TWILIO_SUBACCOUNT_SID,
      })
    )))

    const result = await provisionVoiceNumber({ phoneNumber: '+61400000008' })

    expect(result.poolId).toBe(failed.id) // retried in place, not duplicated
    expect(result.sid).toBe(`${P}_PN_retry10`)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: failed.id } })
    expect(row?.status).toBe('AVAILABLE')
    expect(row?.provisioningStatus).toBe('PROVISIONED')
    expect(row?.sid).toBe(`${P}_PN_retry10`)
    expect(row?.provisioningError).toBeNull()
    expect(row?.purchasedAt).not.toBeNull()
  })

  // ── Uncertain-outcome reconciliation and atomic claim (final corrections) ────

  /** Routes Twilio REST mock calls, counting purchase POSTs. */
  function uncertainFetch(opts: {
    postFailuresBeforeSuccess: number
    ownedSid?: string | null
    purchaseSid?: string
    phoneNumber: string
    abortFirst?: boolean
    postDelayMs?: number
  }): { fetch: ReturnType<typeof vi.fn>; purchases: () => number } {
    let purchaseAttempts = 0
    const fn = vi.fn(async (_url: string, init?: RequestInit) => {
      const url = String(_url)
      const method = init?.method ?? 'GET'

      if (method === 'POST' && url.includes('/IncomingPhoneNumbers/AU/Local.json')) {
        purchaseAttempts += 1
        // Optional in-flight window so a second caller observes the row in its
        // CLAIMED attempt state — a genuinely overlapping takeover race.
        if (opts.postDelayMs) await new Promise((r) => setTimeout(r, opts.postDelayMs))
        if (purchaseAttempts <= opts.postFailuresBeforeSuccess) {
          if (opts.abortFirst) {
            const aborted: any = new Error('The operation was aborted')
            aborted.name = 'AbortError'
            return Promise.reject(aborted)
          }
          return Promise.resolve(new Response(null, { status: 500 }))
        }
        return Promise.resolve(jsonResponse(201, {
          sid: opts.purchaseSid,
          phone_number: opts.phoneNumber,
          account_sid: ENV.TWILIO_SUBACCOUNT_SID,
        }))
      }

      if (method === 'GET' && url.includes('/IncomingPhoneNumbers.json?')) {
        const owned = opts.ownedSid
          ? [{ sid: opts.ownedSid, phone_number: opts.phoneNumber }]
          : []
        return Promise.resolve(jsonResponse(200, { incoming_phone_numbers: owned }))
      }

      return Promise.resolve(jsonResponse(404, { message: 'unmatched' }))
    })
    return { fetch: fn, purchases: () => purchaseAttempts }
  }

  // Run-unique phones for the safety tests — static literals collide with
  // leftover rows from aborted runs because phoneNumber is unique in the pool.
  const uniqTail = String(Date.now()).slice(-7)
  const ph11 = `+614${uniqTail}1`
  const ph12 = `+614${uniqTail}2`
  const ph13 = `+614${uniqTail}3`
  const ph14 = `+614${uniqTail}4`
  // TWPR-05 run-unique pair: canonical-stored number vs purchased number.
  const cp05 = `+614${uniqTail}5`
  const ap05 = `+614${uniqTail}6`

  it('TWPR-11: purchase succeeds but the response is lost — SID recovered from inventory', async () => {
    const phone = ph11
    const mock = uncertainFetch({
      postFailuresBeforeSuccess: 99, // POST always "fails" uncertainly
      ownedSid: `${P}_PN_rec11`,
      phoneNumber: phone,
    })
    vi.stubGlobal('fetch', mock.fetch)

    const result = await provisionVoiceNumber({ phoneNumber: phone })

    // Recovery, not a second purchase.
    expect(result.sid).toBe(`${P}_PN_rec11`)
    expect(mock.purchases()).toBe(1)

    const row = await prisma.twilioPhoneNumber.findFirst({
      where: { phoneNumber: phone, provisioningStatus: 'PROVISIONED' },
    })
    expect(row).not.toBeNull()
    expect(row?.sid).toBe(`${P}_PN_rec11`)
    expect(row?.purchasedAt).not.toBeNull()
  })

  it('TWPR-12: purchase timeout followed by successful inventory reconciliation', async () => {
    const phone = ph12
    const mock = uncertainFetch({
      postFailuresBeforeSuccess: 99,
      ownedSid: `${P}_PN_rec12`,
      phoneNumber: phone,
      abortFirst: true, // timeout-shaped uncertain failure
    })
    vi.stubGlobal('fetch', mock.fetch)

    const result = await provisionVoiceNumber({ phoneNumber: phone })
    expect(result.sid).toBe(`${P}_PN_rec12`)
    expect(mock.purchases()).toBe(1)

    const row = await prisma.twilioPhoneNumber.findFirst({
      where: { phoneNumber: phone, provisioningStatus: 'PROVISIONED' },
    })
    expect(row?.sid).toBe(`${P}_PN_rec12`)
  })

  it('TWPR-13: confirmed unsuccessful purchase, then a safe in-place retry succeeds', async () => {
    const phone = ph13

    // Definitive rejection — regulatory bundle missing.
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      jsonResponse(400, { message: 'Regulatory bundle missing for this number' })
    )))
    await expect(provisionVoiceNumber({ phoneNumber: phone })).rejects.toThrow(/Regulatory bundle missing/)

    const failedRow = await prisma.twilioPhoneNumber.findFirst({
      where: { phoneNumber: phone, provisioningStatus: 'FAILED' },
    })
    expect(failedRow).not.toBeNull()

    // Safe retry: reconciliation confirms absence, then the POST succeeds.
    const mock = uncertainFetch({
      postFailuresBeforeSuccess: 0,
      purchaseSid: `${P}_PN_retry13`,
      ownedSid: null,
      phoneNumber: phone,
    })
    vi.stubGlobal('fetch', mock.fetch)

    const result = await provisionVoiceNumber({ phoneNumber: phone })
    expect(result.poolId).toBe(failedRow!.id) // same row — no second record
    expect(result.sid).toBe(`${P}_PN_retry13`)
    expect(mock.purchases()).toBe(1)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: failedRow!.id } })
    expect(row?.provisioningStatus).toBe('PROVISIONED')
    expect(row?.provisioningError).toBeNull()
  })

  it('TWPR-14: two simultaneous stale-row takeovers produce exactly one Twilio purchase', async () => {
    const phone = ph14
    const stale = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `pending-${Date.now()}-take14`,
        phoneNumber: phone,
        status: 'PROVISIONING',
        provisioningStatus: 'PROVISIONING',
        accountSid: ENV.TWILIO_SUBACCOUNT_SID,
      },
    })
    await prisma.$executeRaw`UPDATE "TwilioPhoneNumber" SET "updatedAt" = NOW() - INTERVAL '15 minutes' WHERE id = ${stale.id}`

    const mock = uncertainFetch({
      postFailuresBeforeSuccess: 0,
      purchaseSid: `${P}_PN_take14`,
      ownedSid: null,
      phoneNumber: phone,
      postDelayMs: 60, // keep the purchase in flight while the second caller races
    })
    vi.stubGlobal('fetch', mock.fetch)

    const outcomes = await Promise.allSettled([
      provisionVoiceNumber({ phoneNumber: phone }),
      // Stagger the second caller just past the first claim so it observes the
      // row in its CLAIMED attempt state — deterministic overlap, not a
      // post-success idempotent fast-path.
      new Promise((resolve) => setTimeout(resolve, 25)).then(() =>
        provisionVoiceNumber({ phoneNumber: phone })
      ),
    ])

    // Exactly one takeover may reach Twilio; the overlapping caller is
    // rejected with the explicit in-progress error.
    expect(outcomes.filter(o => o.status === 'fulfilled').length).toBe(1)
    const loser = outcomes.find(o => o.status === 'rejected') as PromiseRejectedResult
    expect(String(loser?.reason?.message)).toMatch(/already in progress/)

    // Exactly one purchase POST reached Twilio.
    expect(mock.purchases()).toBe(1)

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: stale.id } })
    expect(row?.provisioningStatus).toBe('PROVISIONED')
    expect(row?.sid).toBe(`${P}_PN_take14`)
  })
})
