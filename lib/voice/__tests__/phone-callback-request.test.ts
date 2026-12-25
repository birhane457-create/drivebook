import { describe, expect, it } from 'vitest'
import { lodgePhoneCallbackRequest, phoneCallbackRequestInput } from '../phone-callback-request'

type Row = {
  id: string
  isActive: boolean
  voiceLine: { phoneNumber: string | null; voiceLineStatus: string } | null
  business: {
    isActive: boolean
    aiConfig: { allowedActions: string[] | null } | null
    capabilities: { aiReceptionist: boolean; voiceLine: boolean } | null
  } | null
}

function eligibleRow(overrides: Partial<Row> = {}): Row {
  return {
    id: 'provider-1',
    isActive: true,
    voiceLine: { phoneNumber: '+61400000000', voiceLineStatus: 'ACTIVE' },
    business: {
      isActive: true,
      aiConfig: { allowedActions: ['book', 'quote', 'message'] },
      capabilities: { aiReceptionist: true, voiceLine: true },
    },
    ...overrides,
  } as Row
}

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    providerId: 'provider-1',
    callId: 'call-1',
    details: {
      callerName: 'Jane Caller',
      callbackNumber: '+61 8 9400 1234',
      reason: 'Quote request for a 10 lesson package',
      preferredTime: 'weekday mornings',
    },
    ...overrides,
  }
}

function fakeDb(row: Row | null) {
  const inserts: { key: string; vals: unknown[] }[] = []
  const store = new Map<string, { fields: string[]; vals: unknown[] }>()
  return {
    inserts,
    store,
    provider: {
      findUnique: async () => row,
    },
    async $queryRaw(strings: TemplateStringsArray, ...vals: unknown[]) {
      const sql = strings.join('?')
      if (sql.includes('INSERT INTO')) {
        const key = String(vals[0]) + '|' + String(vals[1])
        inserts.push({ key, vals })
        if (store.has(key)) return []
        const fields = {
          callId: String(vals[1]),
          callerName: String(vals[2]),
          callbackNumber: String(vals[3]),
          reason: String(vals[4]),
          preferredTime: vals[5] === null ? null : String(vals[5]),
        }
        store.set(key, { fields: Object.values(fields), vals })
        return [fields]
      }
      // Replay SELECT used after an ON CONFLICT no-op.
      const rows: any[] = []
      return rows
    },
  }
}

// Stateful fake: the first INSERT persists and returns the row; later INSERTs
// no-op (ON CONFLICT DO NOTHING) and the replay SELECT returns the stored row.
function replayDb(row: Row | null, seeded?: Record<string, string | null>) {
  const base: any = fakeDb(row)
  let saved: Record<string, unknown> | null = seeded
    ? {
        callId: 'phone:call-1',
        callerName: seeded.callerName ?? 'Jane Caller',
        callbackNumber: seeded.callbackNumber ?? '+61 8 9400 1234',
        reason: seeded.reason ?? 'Quote request for a 10 lesson package',
        preferredTime: seeded.preferredTime ?? null,
      }
    : null
  base.$queryRaw = async (strings: TemplateStringsArray, ...vals: unknown[]) => {
    const sql = strings.join('?')
    if (sql.includes('INSERT INTO')) {
      base.inserts.push({ key: `${String(vals[0])}|${String(vals[1])}`, vals })
      if (saved) return []
      saved = {
        callId: String(vals[1]),
        callerName: String(vals[2]),
        callbackNumber: String(vals[3]),
        reason: String(vals[4]),
        preferredTime: vals[5] === null ? null : String(vals[5]),
      }
      return [saved]
    }
    return saved ? [saved] : []
  }
  return base
}

describe('lodgePhoneCallbackRequest', () => {
  it('rejects malformed payloads without touching the database', async () => {
    const db = fakeDb(eligibleRow())
    const bad = await lodgePhoneCallbackRequest(db, {
      providerId: 'provider-1',
      callId: 'call-1',
      details: { callerName: 'Jane', callbackNumber: '12', reason: 'x' },
    })
    expect(bad).toMatchObject({ status: 'rejected', httpStatus: 400, code: 'INVALID_CALLBACK_REQUEST' })
    expect(db.inserts).toHaveLength(0)
  })

  it('rejects unknown, inactive, suspended, unconfigured, capability-disabled, and action-disabled providers', async () => {
    const cases: Array<[Row | null, string]> = [
      [null, 'PROVIDER_NOT_FOUND'],
      [eligibleRow({ isActive: false }), 'PROVIDER_INACTIVE'],
      [eligibleRow({ voiceLine: { phoneNumber: null, voiceLineStatus: 'NONE' } }), 'VOICE_LINE_NOT_ACTIVE'],
      [eligibleRow({ voiceLine: { phoneNumber: '+61400000000', voiceLineStatus: 'SUSPENDED' } }), 'VOICE_LINE_NOT_ACTIVE'],
      [eligibleRow({ business: null }), 'BUSINESS_UNAVAILABLE'],
      [eligibleRow({ business: { isActive: false, aiConfig: { allowedActions: ['quote'] }, capabilities: { aiReceptionist: true, voiceLine: true } } }), 'BUSINESS_UNAVAILABLE'],
      [eligibleRow({ business: { isActive: true, aiConfig: null, capabilities: { aiReceptionist: true, voiceLine: true } } }), 'BUSINESS_UNAVAILABLE'],
      [eligibleRow({ business: { isActive: true, aiConfig: { allowedActions: ['quote'] }, capabilities: { aiReceptionist: false, voiceLine: true } } }), 'CAPABILITIES_DISABLED'],
      [eligibleRow({ business: { isActive: true, aiConfig: { allowedActions: ['book'] }, capabilities: { aiReceptionist: true, voiceLine: true } } }), 'CALLBACK_ACTION_NOT_ALLOWED'],
    ]
    for (const [row, code] of cases) {
      const db = fakeDb(row)
      const result = await lodgePhoneCallbackRequest(db, validPayload())
      expect(result).toMatchObject({ status: 'rejected', code })
      expect(db.inserts).toHaveLength(0)
    }
  })

  it('saves exactly one callback keyed by provider and phone call id', async () => {
    const db = fakeDb(eligibleRow())
    const result = await lodgePhoneCallbackRequest(db, validPayload())
    expect(result.status).toBe('saved')
    if (result.status !== 'saved') throw new Error('unreachable')
    expect(result.callback).toMatchObject({
      callId: 'phone:call-1',
      callerName: 'Jane Caller',
      callbackNumber: '+61 8 9400 1234',
      reason: 'Quote request for a 10 lesson package',
    })
    expect(db.inserts).toHaveLength(1)
    expect(db.inserts[0].key).toBe('provider-1|phone:call-1')
  })

  it('treats identical tool-call replay as the same saved record without a second insert', async () => {
    const db = replayDb(eligibleRow())
    const first = await lodgePhoneCallbackRequest(db, validPayload())
    const second = await lodgePhoneCallbackRequest(db, validPayload())
    expect(first.status).toBe('saved')
    expect(second.status).toBe('saved')
    expect(db.inserts).toHaveLength(2) // second insert no-ops onto the stored row
    if (second.status !== 'saved') throw new Error('unreachable')
    expect(second.callback.callId).toBe('phone:call-1')
  })

  it('surfaces a conflict when a different callback already exists for the call', async () => {
    const db = replayDb(eligibleRow(), { reason: 'Different earlier request', preferredTime: null })
    const result = await lodgePhoneCallbackRequest(db, validPayload())
    expect(result).toMatchObject({ status: 'conflict', httpStatus: 409, code: 'CALLBACK_IDEMPOTENCY_CONFLICT' })
  })

  it('never reads provider identity from model arguments: input schema is closed', () => {
    const parsed = phoneCallbackRequestInput.safeParse({
      providerId: 'trusted-provider',
      callId: 'call-1',
      details: {
        callerName: 'Jane Caller',
        callbackNumber: '+61 8 9400 1234',
        reason: 'Quote request',
      },
      instructorId: 'model-instructor',
    })
    expect(parsed.success).toBe(false)
  })
})
