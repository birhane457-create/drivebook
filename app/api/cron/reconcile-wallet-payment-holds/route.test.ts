import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  processBatch: vi.fn(),
  sendAlert: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock('stripe', () => ({
  default: class StripeMock {
    constructor() {}
  },
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/logger', () => ({ logger: { error: mocks.loggerError } }))
vi.mock('@/lib/services/wallet-payment-hold-worker', () => ({
  processWalletPaymentHoldBatch: mocks.processBatch,
}))
vi.mock('@/lib/services/alert-service', () => ({ sendAlert: mocks.sendAlert }))

import { GET, RECONCILIATION_ALERT_WAIT_TIMEOUT_MS } from './route'

describe('wallet payment hold cron alert handling', () => {
  beforeEach(() => {
    vi.stubEnv('CRON_SECRET', 'cron-test-secret')
    mocks.processBatch.mockReset().mockResolvedValue({
      claimed: 0, resolved: 0, manualReview: [], retryWaiting: [], staleLeases: [],
    })
    mocks.sendAlert.mockReset().mockResolvedValue(undefined)
    mocks.loggerError.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  function request() {
    return { headers: { get: (name: string) => name.toLowerCase() === 'authorization' ? 'Bearer cron-test-secret' : null } } as any
  }

  it('awaits and logs a failed manual-review alert without dropping the persisted result', async () => {
    mocks.processBatch.mockResolvedValue({
      claimed: 1, resolved: 0, manualReview: ['hold-1'], retryWaiting: [], staleLeases: [],
    })
    mocks.sendAlert.mockRejectedValue(new Error('notification unavailable'))

    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, manualReview: ['hold-1'] })
    expect(mocks.sendAlert).toHaveBeenCalledTimes(1)
    expect(mocks.loggerError).toHaveBeenCalledWith(
      'Wallet payment hold manual-review alert delivery failed',
      { error: 'notification unavailable' },
    )
  })

  it('preserves the original reconciliation failure when its alert also fails', async () => {
    mocks.processBatch.mockRejectedValue(new Error('database transaction unavailable'))
    mocks.sendAlert.mockRejectedValue(new Error('notification unavailable'))

    const response = await GET(request())
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Wallet payment reconciliation failed' })
    expect(mocks.loggerError).toHaveBeenCalledWith(
      'Wallet payment hold reconciliation failed',
      { error: 'database transaction unavailable' },
    )
    expect(mocks.loggerError).toHaveBeenCalledWith(
      'Wallet payment hold failure alert delivery failed',
      { error: 'notification unavailable' },
    )
  })

  it('returns the original reconciliation failure when alert delivery never settles', async () => {
    vi.useFakeTimers()
    mocks.processBatch.mockRejectedValue(new Error('database transaction unavailable'))
    mocks.sendAlert.mockReturnValue(new Promise(() => undefined))

    const pendingResponse = GET(request())
    await vi.advanceTimersByTimeAsync(RECONCILIATION_ALERT_WAIT_TIMEOUT_MS)
    const response = await pendingResponse

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Wallet payment reconciliation failed' })
    expect(mocks.loggerError).toHaveBeenCalledWith(
      'Wallet payment hold failure alert delivery failed',
      { error: `Reconciliation alert wait timed out after ${RECONCILIATION_ALERT_WAIT_TIMEOUT_MS}ms` },
    )
  })
})
