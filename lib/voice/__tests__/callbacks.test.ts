import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { callbackDetails, saveCallback } from '../callbacks'

const details = callbackDetails.parse({
  callerName: '  Alex Example  ', callbackNumber: '+61 400 000 000',
  reason: 'Ask about a lesson', preferredTime: 'After 3 pm',
})

describe('phone callback persistence contract', () => {
  it('returns the committed inserted callback', async () => {
    const stored = {
      callId: 'call-1', callerName: 'Alex Example', callbackNumber: '+61 400 000 000',
      reason: 'Ask about a lesson', preferredTime: 'After 3 pm',
    }
    const db = { $queryRaw: vi.fn().mockResolvedValue([stored]) }
    await expect(saveCallback('provider-1', 'call-1', details, db)).resolves.toEqual({ status: 'saved', callback: stored })
    expect(db.$queryRaw).toHaveBeenCalledTimes(1)
    const [template, ...parameters] = db.$queryRaw.mock.calls[0]
    expect(template.join(' ')).toContain('"providerId"')
    expect(parameters).toContain('provider-1')
  })

  it('returns the original result for an exact provider-and-call retry', async () => {
    const stored = {
      callId: 'call-1', callerName: 'Alex Example', callbackNumber: '+61 400 000 000',
      reason: 'Ask about a lesson', preferredTime: 'After 3 pm',
    }
    const db = { $queryRaw: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([stored]) }
    await expect(saveCallback('provider-1', 'call-1', details, db)).resolves.toEqual({ status: 'saved', callback: stored })
    expect(db.$queryRaw).toHaveBeenCalledTimes(2)
    expect(db.$queryRaw.mock.calls[1][0].join(' ')).toContain('WHERE "providerId" =')
    expect(db.$queryRaw.mock.calls[1].slice(1)).toContain('provider-1')
  })

  it('returns conflict when a retry changes callback details', async () => {
    const stored = {
      callId: 'call-1', callerName: 'Alex Example', callbackNumber: '+61 400 000 000',
      reason: 'Ask about a lesson', preferredTime: 'After 3 pm',
    }
    const changed = callbackDetails.parse({ ...details, reason: 'A different request' })
    const db = { $queryRaw: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([stored]) }
    await expect(saveCallback('provider-1', 'call-1', changed, db)).resolves.toEqual({ status: 'conflict' })
  })

  it('does not report saved when the unavailable VoiceCallback table rejects the write', async () => {
    const db = { $queryRaw: vi.fn().mockRejectedValue(new Error('relation VoiceCallback does not exist')) }
    await expect(saveCallback('provider-1', 'call-1', details, db))
      .rejects.toThrow('relation VoiceCallback does not exist')
  })
})
