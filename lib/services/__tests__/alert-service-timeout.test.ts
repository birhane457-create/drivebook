import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  create: vi.fn(),
  sendGenericEmail: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { auditLog: { findFirst: mocks.findFirst, create: mocks.create } } }))
vi.mock('@/lib/services/email', () => ({ emailService: { sendGenericEmail: mocks.sendGenericEmail } }))

import { ALERT_WEBHOOK_TIMEOUT_MS, sendAlert } from '@/lib/services/alert-service'

describe('alert webhook timeout and failure handling', () => {
  let consoleError: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.stubEnv('ADMIN_EMAIL', '')
    vi.stubEnv('ALERT_WEBHOOK_URL', 'https://alerts.example.test/webhook')
    mocks.findFirst.mockReset().mockResolvedValue(null)
    mocks.create.mockReset().mockResolvedValue({})
    mocks.sendGenericEmail.mockReset().mockResolvedValue(undefined)
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    consoleError.mockRestore()
  })

  it('aborts a stalled webhook request after the bounded timeout and logs the failure', async () => {
    vi.useFakeTimers()
    let requestSignal: AbortSignal | undefined
    const fetchMock = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      requestSignal = init.signal as AbortSignal
      requestSignal.addEventListener('abort', () => reject(new Error('request aborted')), { once: true })
    }))
    vi.stubGlobal('fetch', fetchMock)

    const pending = sendAlert({ type: 'RECONCILIATION_ISSUES', severity: 'CRITICAL', message: 'reconciliation failed' })
    await vi.advanceTimersByTimeAsync(ALERT_WEBHOOK_TIMEOUT_MS)
    await pending

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(requestSignal?.aborted).toBe(true)
    expect(consoleError).toHaveBeenCalledWith(
      '[ALERT WEBHOOK FAILED]',
      expect.objectContaining({ message: `Alert webhook timed out after ${ALERT_WEBHOOK_TIMEOUT_MS}ms` }),
    )
    expect(consoleError).toHaveBeenCalledWith(
      '[ALERT FAILED] Could not send alert RECONCILIATION_ISSUES:',
      expect.objectContaining({ message: `Alert webhook timed out after ${ALERT_WEBHOOK_TIMEOUT_MS}ms` }),
    )
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('logs a rejected webhook delivery and resolves without replacing the caller result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('connection refused')))

    await expect(sendAlert({
      type: 'RECONCILIATION_ISSUES',
      severity: 'CRITICAL',
      message: 'original reconciliation failure',
    })).resolves.toBeUndefined()

    expect(consoleError).toHaveBeenCalledWith(
      '[ALERT WEBHOOK FAILED]',
      expect.objectContaining({ message: 'connection refused' }),
    )
    expect(consoleError).toHaveBeenCalledWith(
      '[ALERT FAILED] Could not send alert RECONCILIATION_ISSUES:',
      expect.objectContaining({ message: 'connection refused' }),
    )
    expect(mocks.create).not.toHaveBeenCalled()
  })
})
