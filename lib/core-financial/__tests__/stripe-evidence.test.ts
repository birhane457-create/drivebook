/**
 * Contract A -- authoritative Stripe evidence resolution pure tests.
 *
 * Exercises resolveStripeRefundEvidence and resolveAndPersistEvidence
 * through controlled Stripe adapter doubles and a fixture DB.
 * Requirements:
 *   1. Same context (account identity and livemode recorded).
 *   2. No partial-list conclusions (any page failure -> UNRESOLVABLE).
 *   3. Persist before transition (attestation committed before state change).
 *   4. Strict correlation (intentKey or storedRefundId; unrelated refund not evidence).
 */
import { describe, expect, it } from 'vitest'
import {
  resolveStripeRefundEvidence,
  resolveAndPersistEvidence,
} from '../stripe-evidence'

// ── Stripe adapter doubles ────────────────────────────────────────────────────

function makeStripe(opts: {
  piLivemode?: boolean
  piAccountId?: string | null
  piFail?: boolean
  pages?: Array<{ data: any[]; has_more: boolean; fail?: boolean; badCursor?: boolean }>
}) {
  return {
    paymentIntents: {
      retrieve: async (id: string) => {
        if (opts.piFail) throw new Error('PI retrieval failed')
        return {
          id,
          livemode: opts.piLivemode ?? false,
          on_behalf_of: opts.piAccountId ?? null,
        }
      },
    },
    refunds: {
      list: (() => {
        let call = 0
        return async (_params: any) => {
          const page = opts.pages?.[call++]
          if (!page) return { data: [], has_more: false }
          if (page.fail) throw new Error(`page ${call} failed`)
          if (page.badCursor) return { data: [{ /* no id */ }], has_more: true }
          return { data: page.data, has_more: page.has_more }
        }
      })(),
    },
  }
}

function refund(id: string, intentKey: string, status = 'succeeded', amount = 5000, currency = 'AUD', piId = 'pi_1') {
  return { id, status, amount, currency, payment_intent: piId, metadata: { intentKey, issuerKind: 'admin_route' }, failure_reason: null }
}

function makeDb(opts: { updateCount?: number[] } = {}) {
  const updates: any[] = []
  const count = opts.updateCount ?? []
  return {
    db: {
      async $transaction(fn: any) { return fn(this) },
      async $queryRawUnsafe(sql: string, ...params: any[]) {
        updates.push({ sql: sql.trim().slice(0, 80), params })
        return { rowCount: count.shift() ?? 1 }
      },
    },
    updates,
  }
}

// ── Requirement 1: same context ───────────────────────────────────────────────

describe('stripe-evidence -- Requirement 1: account context recorded', () => {
  it('records livemode and accountId from the retrieved PaymentIntent', async () => {
    const stripe = makeStripe({ piLivemode: true, piAccountId: 'acct_123', pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
    if (r.outcome === 'NO_MATCHING_REFUND') {
      expect(r.attestation.livemode).toBe(true)
      expect(r.attestation.accountId).toBe('acct_123')
    }
  })

  it('returns UNRESOLVABLE when PaymentIntent retrieval fails', async () => {
    const stripe = makeStripe({ piFail: true })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/PaymentIntent retrieval failed/)
  })
})

// ── Requirement 2: no partial-list conclusions ────────────────────────────────

describe('stripe-evidence -- Requirement 2: complete pagination required', () => {
  it('returns UNRESOLVABLE when first page fails', async () => {
    const stripe = makeStripe({ pages: [{ data: [], has_more: false, fail: true }] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') {
      expect(r.reason).toMatch(/page 1 failed/)
      expect(r.partial?.paginationComplete).toBe(false)
    }
  })

  it('returns UNRESOLVABLE when a subsequent page fails mid-traversal', async () => {
    const stripe = makeStripe({ pages: [
      { data: [refund('re_1', 'other-key')], has_more: true },
      { data: [], has_more: false, fail: true },
    ] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') {
      expect(r.partial?.pagesTraversed).toBe(1)
      expect(r.partial?.paginationComplete).toBe(false)
    }
  })

  it('returns UNRESOLVABLE when a page row is missing its cursor id', async () => {
    const stripe = makeStripe({ pages: [
      { data: [{}], has_more: true, badCursor: true },
    ] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/without an id/)
  })

  it('traverses multiple pages and records total page count', async () => {
    const stripe = makeStripe({ pages: [
      { data: [refund('re_p1', 'other')], has_more: true },
      { data: [refund('re_p2', 'other')], has_more: true },
      { data: [], has_more: false },
    ] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
    if (r.outcome === 'NO_MATCHING_REFUND') {
      expect(r.attestation.pagesTraversed).toBe(3)
      expect(r.attestation.totalRefundsSeen).toBe(2)
      expect(r.attestation.paginationComplete).toBe(true)
    }
  })
})

// ── Requirement 3: persist before transition ──────────────────────────────────

describe('stripe-evidence -- Requirement 3: attestation persisted before state change', () => {
  it('commits the attestation to failureEvidence before returning', async () => {
    const stripe = makeStripe({ pages: [{ data: [], has_more: false }] })
    const { db, updates } = makeDb()
    const r = await resolveAndPersistEvidence(db, stripe, { intentKey: 'k1', paymentIntentId: 'pi_1' })
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
    expect(updates).toHaveLength(1)
    expect(updates[0].sql).toContain('failureEvidence')
    expect(updates[0].params[0]).toBe('k1')
    const evidence = JSON.parse(updates[0].params[1])
    expect(evidence.outcome).toBe('NO_MATCHING_REFUND')
    expect(evidence.attestation.paginationComplete).toBe(true)
  })

  it('persists UNRESOLVABLE evidence when Stripe fails; no terminal state derived', async () => {
    const stripe = makeStripe({ piFail: true })
    const { db, updates } = makeDb()
    const r = await resolveAndPersistEvidence(db, stripe, { intentKey: 'k1', paymentIntentId: 'pi_1' })
    expect(r.outcome).toBe('UNRESOLVABLE')
    expect(updates).toHaveLength(1)
    const evidence = JSON.parse(updates[0].params[1])
    expect(evidence.outcome).toBe('UNRESOLVABLE')
    expect(evidence.reason).toMatch(/retrieval failed/)
  })

  it('when attestation persistence fails the error propagates; no state mutated by this function', async () => {
    const stripe = makeStripe({ pages: [{ data: [], has_more: false }] })
    const failingDb = {
      async $transaction(fn: any) { return fn(this) },
      async $queryRawUnsafe() { throw new Error('DB write failed') },
    }
    await expect(
      resolveAndPersistEvidence(failingDb, stripe, { intentKey: 'k1', paymentIntentId: 'pi_1' }),
    ).rejects.toThrow('DB write failed')
  })
})

// ── Requirement 4: strict correlation ────────────────────────────────────────

describe('stripe-evidence -- Requirement 4: correlation rules', () => {
  it('correlates by metadata.intentKey', async () => {
    const stripe = makeStripe({ pages: [{ data: [refund('re_match', 'k1')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('CORRELATED')
    if (r.outcome === 'CORRELATED') {
      expect(r.refundId).toBe('re_match')
      expect(r.attestation.correlatedRefundId).toBe('re_match')
    }
  })

  it('correlates by storedStripeRefundId when intentKey is absent from metadata', async () => {
    const r2 = { id: 're_stored', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: 'pi_1', metadata: {}, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r2], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, {
      paymentIntentId: 'pi_1', intentKey: 'k1', storedStripeRefundId: 're_stored',
    })
    expect(r.outcome).toBe('CORRELATED')
  })

  it('does NOT match a refund whose intentKey belongs to a different intent', async () => {
    const stripe = makeStripe({ pages: [{ data: [refund('re_other', 'k-different')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
  })

  it('does NOT match when storedStripeRefundId is null and no metadata key matches', async () => {
    const stripe = makeStripe({ pages: [{ data: [refund('re_unrelated', 'k-other')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, {
      paymentIntentId: 'pi_1', intentKey: 'k1', storedStripeRefundId: null,
    })
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
  })

  it('returns UNRESOLVABLE when multiple refunds match the same intent', async () => {
    const stripe = makeStripe({ pages: [{ data: [
      refund('re_a', 'k1'),
      refund('re_b', 'k1'),
    ], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/2 refunds matched/)
  })

  it('failed refund is CORRELATED and carries the status for downstream terminal routing', async () => {
    const r3 = { id: 're_failed', status: 'failed', amount: 5000, currency: 'AUD', payment_intent: 'pi_1', metadata: { intentKey: 'k1' }, failure_reason: 'insufficient_funds' }
    const stripe = makeStripe({ pages: [{ data: [r3], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('CORRELATED')
    if (r.outcome === 'CORRELATED') {
      expect(r.refundStatus).toBe('failed')
      expect(r.failureReason).toBe('insufficient_funds')
    }
  })

  it('NO_MATCHING_REFUND attestation records paginationComplete=true', async () => {
    const stripe = makeStripe({ pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, { paymentIntentId: 'pi_1', intentKey: 'k1' })
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
    if (r.outcome === 'NO_MATCHING_REFUND') expect(r.attestation.paginationComplete).toBe(true)
  })
})
