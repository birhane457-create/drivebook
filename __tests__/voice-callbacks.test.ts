import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: mocks.queryRaw } }))

import { findCallbackReplay, saveCallback } from '@/lib/voice/callbacks'

const details = {
  callerName: 'Sam Customer',
  callbackNumber: '0400 123 456',
  reason: 'Ask about lesson availability',
  preferredTime: 'Weekday afternoon',
}

describe('saveCallback persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.queryRaw.mockResolvedValue([])
  })

  it('returns the stored callback when the provider and call ID insert succeeds', async () => {
    const stored = { callId: 'browser:conversation-1', ...details, preferredTime: details.preferredTime }
    mocks.queryRaw.mockResolvedValueOnce([stored])

    await expect(saveCallback('provider-a', 'browser:conversation-1', details)).resolves.toEqual({
      status: 'saved',
      callback: stored,
    })

    const [query, ...values] = mocks.queryRaw.mock.calls[0]
    expect(Array.from(query).join('')).toContain('ON CONFLICT ("providerId", "callId") DO NOTHING')
    expect(Array.from(query).join('')).toContain('RETURNING "callId"')
    expect(values).toContain('provider-a')
    expect(values).toContain('browser:conversation-1')
  })

  it('returns the original stored result for an exact same-provider retry', async () => {
    const stored = { callId: 'browser:conversation-1', ...details, preferredTime: details.preferredTime }
    mocks.queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([stored])

    await expect(saveCallback('provider-a', 'browser:conversation-1', details)).resolves.toEqual({
      status: 'saved',
      callback: stored,
    })

    expect(mocks.queryRaw).toHaveBeenCalledTimes(2)
    expect(Array.from(mocks.queryRaw.mock.calls[1][0]).join('')).toContain('FROM "VoiceCallback"')
    expect(mocks.queryRaw.mock.calls[1].slice(1)).toContain('provider-a')
    expect(mocks.queryRaw.mock.calls[1].slice(1)).toContain('browser:conversation-1')
  })

  it('finds and returns an exact callback replay before a new write is rate-limited', async () => {
    const stored = { callId: 'browser:conversation-1', ...details, preferredTime: details.preferredTime }
    mocks.queryRaw.mockResolvedValueOnce([stored])

    await expect(findCallbackReplay('provider-a', 'browser:conversation-1', details)).resolves.toEqual({
      status: 'saved',
      callback: stored,
    })
    expect(mocks.queryRaw.mock.calls[0].slice(1)).toContain('provider-a')
  })

  it('identifies a callback replay conflict without changing the stored record', async () => {
    const stored = { callId: 'browser:conversation-1', ...details, reason: 'Original reason' }
    mocks.queryRaw.mockResolvedValueOnce([stored])

    await expect(findCallbackReplay('provider-a', 'browser:conversation-1', details)).resolves.toEqual({
      status: 'conflict',
    })
    expect(mocks.queryRaw).toHaveBeenCalledOnce()
    expect(Array.from(mocks.queryRaw.mock.calls[0][0]).join('')).toContain('SELECT')
  })

  it('reports no replay when the provider and call ID have no stored callback', async () => {
    mocks.queryRaw.mockResolvedValueOnce([])

    await expect(findCallbackReplay('provider-a', 'browser:conversation-1', details)).resolves.toBeNull()
  })

  it.each([
    ['caller name', { callerName: 'Original Caller' }],
    ['callback number', { callbackNumber: '0400999888' }],
    ['reason', { reason: 'Original reason' }],
    ['preferred time', { preferredTime: 'Another time' }],
  ])('reports a conflict when the stored %s differs for the same provider and call ID', async (_field, change) => {
    const stored = { callId: 'browser:conversation-1', ...details, ...change }
    mocks.queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([stored])

    await expect(saveCallback('provider-a', 'browser:conversation-1', details)).resolves.toEqual({
      status: 'conflict',
    })
  })

  it('keeps identical call IDs isolated by provider identity', async () => {
    const stored = { callId: 'browser:conversation-1', ...details, preferredTime: details.preferredTime }
    mocks.queryRaw.mockResolvedValueOnce([stored])

    await saveCallback('provider-b', 'browser:conversation-1', details)

    expect(mocks.queryRaw.mock.calls[0].slice(1)).toContain('provider-b')
  })

  it('fails instead of acknowledging a conflict when its stored row cannot be read', async () => {
    mocks.queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([])

    await expect(saveCallback('provider-a', 'browser:conversation-1', details))
      .rejects.toThrow('Callback conflict row could not be read.')
  })
})
