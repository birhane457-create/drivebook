import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const state = vi.hoisted(() => ({
  event: null as any,
  rows: new Map<string, any>(),
  create: vi.fn(),
  findUnique: vi.fn(),
  retrieveCurrent: vi.fn(),
  paymentIntentRetrieve: vi.fn(),
  checkRateLimitStrict: vi.fn(),
}))

vi.mock('stripe', () => ({
  default: class StripeMock {
    webhooks = { constructEvent: () => state.event }
    accounts = { retrieveCurrent: (...args: any[]) => state.retrieveCurrent(...args) }
    paymentIntents = { retrieve: (...args: any[]) => state.paymentIntentRetrieve(...args) }
    constructor() {}
  },
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    webhookEvent: {
      create: (...args: any[]) => state.create(...args),
      findUnique: (...args: any[]) => state.findUnique(...args),
    },
  },
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/ratelimit', () => ({
  webhookRateLimit: {},
  checkRateLimitStrict: (...args: any[]) => state.checkRateLimitStrict(...args),
  getRateLimitIdentifier: vi.fn(),
}))
vi.mock('@/lib/services/email', () => ({ emailService: { sendGenericEmail: vi.fn() } }))
vi.mock('@/lib/services/receipt-email', () => ({
  sendSingleLessonReceipt: vi.fn(), sendPackagePurchaseReceipt: vi.fn(), sendWalletTopUpReceipt: vi.fn(),
}))
vi.mock('@/lib/config/subscriptions', () => ({ SUBSCRIPTION_PLANS: {} }))
vi.mock('@/lib/services/auditLogger', () => ({ logSubscriptionAction: vi.fn(), AuditAction: {} }))
vi.mock('@/lib/services/audit', () => ({ writeAuditLogSafe: vi.fn() }))
vi.mock('@/lib/services/notifications', () => ({ notifyPaymentReceived: vi.fn() }))
vi.mock('@/lib/config/platform-settings', () => ({ getNotifChannels: vi.fn() }))
vi.mock('@/lib/services/payout-service', () => ({ recordPaymentCollected: vi.fn() }))
vi.mock('@/lib/services/wallet-topup-fee', () => ({ calculateWalletCreditExpiry: vi.fn() }))
vi.mock('@/lib/services/ledger-service', () => ({ appendLedgerEntry: vi.fn(), incrementLedger: vi.fn() }))
vi.mock('@/lib/services/alert-service', () => ({ sendAlert: vi.fn() }))
vi.mock('@/lib/utils/transaction-retry', () => ({ withSerializableRetry: vi.fn() }))
vi.mock('@/lib/services/stripe-bank-payout-handlers', () => ({
  handlePayoutPaid: vi.fn(), handlePayoutFailed: vi.fn(), handlePayoutCanceled: vi.fn(),
}))
vi.mock('@/lib/services/stripe-transfer-reversal-handlers', () => ({ handleTransferReversed: vi.fn() }))
vi.mock('@/lib/utils/account', () => ({ getDisplayName: vi.fn() }))
vi.mock('@/lib/utils/timezone', () => ({ DEFAULT_TIMEZONE: 'Australia/Perth' }))
vi.mock('@/lib/services/wallet-topup-webhook', () => ({ confirmWalletTopupPaymentIntentInTx: vi.fn() }))
vi.mock('@/lib/services/book-later-wallet-payment', () => ({
  applyBookLaterPaymentInTx: vi.fn(), deriveBookLaterPayment: vi.fn(),
}))
vi.mock('@/lib/services/wallet-payment-reconciliation', () => ({ createOrGetWalletPaymentHold: vi.fn() }))
vi.mock('@/lib/services/book-now-payment-replay', () => ({ inspectBookNowPaymentReplay: vi.fn() }))

import { POST } from '../route'

const supportedEventTypes = [
  'account.updated',
  'charge.dispute.closed',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.refunded',
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.deleted',
  'customer.subscription.trial_will_end',
  'customer.subscription.updated',
  'invoice.payment_failed',
  'invoice.payment_succeeded',
  'payment_intent.payment_failed',
  'payment_intent.succeeded',
  'payout.canceled',
  'payout.failed',
  'payout.paid',
  'transfer.failed',
  'transfer.reversed',
  'future.unsupported_event',
]

function request() {
  return new NextRequest('http://localhost/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 'signed-fixture' },
    body: '{}',
  })
}

function connectEvent(type: string, id = `evt_${type.replaceAll('.', '_')}`) {
  return {
    id,
    object: 'event',
    created: 123,
    type,
    account: 'acct_connected_fixture',
    livemode: true,
    data: { object: { id: 'pi_connected_fixture' } },
  }
}

describe('M3-2 central Connect event disposition', () => {
  beforeEach(() => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_fixture')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_fixture')
    vi.stubEnv('STRIPE_EXPECTED_ACCOUNT_ID', 'acct_platform_fixture')
    state.event = null
    state.rows.clear()
    state.retrieveCurrent.mockReset().mockResolvedValue({ id: 'acct_platform_fixture' })
    state.paymentIntentRetrieve.mockReset()
    state.checkRateLimitStrict.mockReset().mockResolvedValue({ success: true, headers: {} })
    state.create.mockReset().mockImplementation(async ({ data }: any) => {
      if (state.rows.has(data.idempotencyKey)) {
        throw Object.assign(new Error('unique conflict'), { code: 'P2002' })
      }
      state.rows.set(data.idempotencyKey, data)
      return data
    })
    state.findUnique.mockReset().mockImplementation(async ({ where }: any) => state.rows.get(where.idempotencyKey) ?? null)
  })

  afterEach(() => vi.unstubAllEnvs())

  it.each(supportedEventTypes)('audits %s before any event-specific platform handler', async (type) => {
    state.event = connectEvent(type)
    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ received: true, disposition: 'unsupported_connect_event', duplicate: false })
    expect(state.create).toHaveBeenCalledTimes(1)
    const record = [...state.rows.values()][0]
    expect(record).toMatchObject({
      eventType: type,
      stripeEventId: state.event.id,
      metadata: {
        disposition: 'UNSUPPORTED_CONNECT_EVENT',
        connectedAccountId: 'acct_connected_fixture',
        livemode: true,
      },
    })
    expect(Object.keys(record.metadata)).toHaveLength(3)
    expect(state.retrieveCurrent).not.toHaveBeenCalled()
    expect(state.paymentIntentRetrieve).not.toHaveBeenCalled()
    expect(state.checkRateLimitStrict).not.toHaveBeenCalled()
  })

  it('treats a repeated payment_intent.payment_failed delivery as the same audited terminal event', async () => {
    state.event = connectEvent('payment_intent.payment_failed', 'evt_same_connect')
    const first = await POST(request())
    const second = await POST(request())

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({ duplicate: true, disposition: 'unsupported_connect_event' })
    expect(state.rows.size).toBe(1)
    expect(state.create).toHaveBeenCalledTimes(2)
    expect(state.findUnique).toHaveBeenCalledTimes(1)
    expect(state.paymentIntentRetrieve).not.toHaveBeenCalled()
  })

  it('returns a retryable server response when the disposition cannot be persisted', async () => {
    state.event = connectEvent('payment_intent.succeeded', 'evt_connect_audit_failure')
    state.create.mockRejectedValueOnce(new Error('database unavailable'))

    const response = await POST(request())
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: 'Unsupported Connect event audit failed; Stripe may retry' })
    expect(state.paymentIntentRetrieve).not.toHaveBeenCalled()
  })

  it('rejects a platform event before dispatch when API-key account verification fails', async () => {
    state.event = { ...connectEvent('payment_intent.payment_failed'), account: null }
    state.retrieveCurrent.mockResolvedValueOnce({ id: 'acct_unexpected' })

    const response = await POST(request())
    expect(response.status).toBe(500)
    expect(state.retrieveCurrent).toHaveBeenCalledTimes(1)
    expect(state.checkRateLimitStrict).not.toHaveBeenCalled()
  })
})
