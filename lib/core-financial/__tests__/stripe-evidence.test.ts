/**
 * Contract A -- authoritative Stripe evidence resolution pure tests.
 *
 * Exercises resolveStripeRefundEvidence and resolveAndPersistEvidence
 * through controlled Stripe adapter doubles and a fixture DB.
 * Requirements:
 *   1. Same context: account identity verified via accounts.retrieveCurrent()
 *      before PI retrieval or refund listing; livemode from key prefix.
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
//
// makeStripe builds a controlled double for the Stripe client.  Every instance
// includes accounts.retrieveCurrent() so the resolver's Step 0 verification
// always has a response to work with.
//
// opts.accountId       — what retrieveCurrent() returns (default: 'acct_test')
// opts.accountFail     — make retrieveCurrent() throw
// opts.piLivemode      — livemode value on the retrieved PI (default: false)
// opts.piId            — id returned by PI retrieve (default: the requested id)
// opts.piFail          — make PI retrieve throw
// opts.pages           — ordered list of refunds.list pages

function makeStripe(opts: {
  accountId?: string
  accountFail?: boolean
  piLivemode?: boolean | null
  piId?: string
  piFail?: boolean
  pages?: Array<{ data: any[]; has_more?: boolean; fail?: boolean; badCursor?: boolean; omitHasMore?: boolean }>
} = {}) {
  return {
    accounts: {
      retrieveCurrent: async () => {
        if (opts.accountFail) throw new Error('account retrieval failed')
        return { id: opts.accountId ?? 'acct_test' }
      },
    },
    paymentIntents: {
      retrieve: async (id: string) => {
        if (opts.piFail) throw new Error('PI retrieval failed')
        const lm = 'piLivemode' in opts ? (opts.piLivemode as any) : false
        return { id: opts.piId ?? id, livemode: lm }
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
          const response: any = { data: page.data }
          if (!page.omitHasMore) response.has_more = page.has_more ?? false
          return response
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

// Standard input options for most tests.
// expectedAccountId matches the default accountId in makeStripe ('acct_test').
// stripeSecretKey uses the sk_test_ prefix so key-derived livemode is false,
// matching the default piLivemode (false).
function callOpts(
  intentKey = 'k1',
  piId = 'pi_1',
  amount = 5000n,
  currency = 'AUD',
  storedRefundId?: string | null,
) {
  return {
    paymentIntentId: piId,
    intentKey,
    storedStripeRefundId: storedRefundId ?? null,
    expectedAmountMinorUnits: amount,
    expectedCurrency: currency,
    expectedAccountId: 'acct_test',
    stripeSecretKey: 'sk_test_placeholder',
  }
}

function callOptsForPersist(
  intentKey = 'k1',
  piId = 'pi_1',
  amount = 5000n,
  currency = 'AUD',
  storedRefundId?: string | null,
) {
  return {
    intentKey,
    paymentIntentId: piId,
    storedStripeRefundId: storedRefundId ?? null,
    expectedAmountMinorUnits: amount,
    expectedCurrency: currency,
    expectedAccountId: 'acct_test',
    stripeSecretKey: 'sk_test_placeholder',
  }
}

// ── Requirement 1: verified account identity ──────────────────────────────────

describe('stripe-evidence -- Requirement 1: verified account identity', () => {
  it('records verifiedAccountId and livemode when verification succeeds', async () => {
    const stripe = makeStripe({ piLivemode: false, pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
    if (r.outcome === 'NO_MATCHING_REFUND') {
      expect(r.attestation.verifiedAccountId).toBe('acct_test')
      expect(r.attestation.livemode).toBe(false)
    }
  })

  it('records verifiedAccountId for CORRELATED result', async () => {
    const stripe = makeStripe({ pages: [{ data: [refund('re_1', 'k1')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('CORRELATED')
    if (r.outcome === 'CORRELATED') {
      expect(r.attestation.verifiedAccountId).toBe('acct_test')
    }
  })

  it('returns UNRESOLVABLE when accounts.retrieveCurrent() fails', async () => {
    const stripe = makeStripe({ accountFail: true, pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/Account verification failed/)
  })

  it('returns UNRESOLVABLE when retrieved account id does not match expectedAccountId', async () => {
    // The Stripe client returns a different account id than expected.
    const stripe = makeStripe({ accountId: 'acct_different', pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/Account verification failed/)
  })

  it('returns UNRESOLVABLE when expectedAccountId is not a valid acct_ string', async () => {
    // The env var is misconfigured; resolvePlatformStripeContext / verify throws.
    const stripe = makeStripe({ pages: [{ data: [], has_more: false }] })
    const badOpts = { ...callOpts(), expectedAccountId: 'not-an-acct-id' }
    const r = await resolveStripeRefundEvidence(stripe, badOpts)
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/Account verification failed/)
  })

  it('returns UNRESOLVABLE when stripeSecretKey has no recognised mode prefix', async () => {
    // Key cannot be parsed for livemode; resolvePlatformStripeContext throws.
    const stripe = makeStripe({ pages: [{ data: [], has_more: false }] })
    const badOpts = { ...callOpts(), stripeSecretKey: 'invalid_key' }
    const r = await resolveStripeRefundEvidence(stripe, badOpts)
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/Account verification failed/)
  })

  it('returns UNRESOLVABLE when PI livemode does not match key-derived livemode', async () => {
    // Key says test mode (sk_test_), but PI claims live mode.  Mode inconsistency.
    const stripe = makeStripe({ piLivemode: true, pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/livemode.*does not match/)
  })

  it('returns UNRESOLVABLE when PaymentIntent livemode is not a boolean', async () => {
    const stripe = makeStripe({ piLivemode: null, pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/livemode.*not a boolean/)
  })

  it('returns UNRESOLVABLE when PaymentIntent id does not match the requested id', async () => {
    const stripe = makeStripe({ piId: 'pi_wrong', pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/does not match/)
  })

  it('returns UNRESOLVABLE when PaymentIntent retrieval fails', async () => {
    const stripe = makeStripe({ piFail: true })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
  })

  it('neither CORRELATED nor NO_MATCHING_REFUND is reachable when account verification fails', async () => {
    // Core requirement 7: a missing or unverified account context must not
    // produce CORRELATED or NO_MATCHING_REFUND.
    const stripe = makeStripe({ accountFail: true, pages: [{ data: [refund('re_1', 'k1')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).not.toBe('CORRELATED')
    expect(r.outcome).not.toBe('NO_MATCHING_REFUND')
    expect(r.outcome).toBe('UNRESOLVABLE')
  })

  it('neither CORRELATED nor NO_MATCHING_REFUND is reachable when account id mismatches', async () => {
    const stripe = makeStripe({ accountId: 'acct_wrong', pages: [{ data: [refund('re_1', 'k1')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).not.toBe('CORRELATED')
    expect(r.outcome).not.toBe('NO_MATCHING_REFUND')
  })
})

// ── Requirement 2: no partial-list conclusions ────────────────────────────────

describe('stripe-evidence -- Requirement 2: complete pagination required', () => {
  it('returns UNRESOLVABLE when first page fails', async () => {
    const stripe = makeStripe({ pages: [{ data: [], has_more: false, fail: true }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/page 1 failed/)
  })

  it('returns UNRESOLVABLE when a subsequent page fails mid-traversal', async () => {
    const stripe = makeStripe({ pages: [
      { data: [refund('re_1', 'other-key')], has_more: true },
      { data: [], has_more: false, fail: true },
    ] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') {
      expect(r.partial?.pagesTraversed).toBe(1)
      expect(r.partial?.paginationComplete).toBe(false)
    }
  })

  it('returns UNRESOLVABLE when a page row is missing its cursor id', async () => {
    const stripe = makeStripe({ pages: [{ data: [{}], has_more: true, badCursor: true }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
  })

  it('returns UNRESOLVABLE when has_more is missing from the page (undefined)', async () => {
    const stripe = makeStripe({ pages: [{ data: [refund('re_x', 'other')], omitHasMore: true }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/has_more/)
  })

  it('returns UNRESOLVABLE when has_more is a non-boolean truthy string', async () => {
    const stripe = makeStripe({ pages: [{ data: [], has_more: 'yes' as any }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
  })

  it('traverses multiple pages and records total page count', async () => {
    const stripe = makeStripe({ pages: [
      { data: [refund('re_p1', 'other')], has_more: true },
      { data: [refund('re_p2', 'other')], has_more: true },
      { data: [], has_more: false },
    ] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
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
    const r = await resolveAndPersistEvidence(db, stripe, callOptsForPersist())
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
    expect(updates).toHaveLength(1)
    expect(updates[0].sql).toContain('failureEvidence')
    expect(updates[0].params[0]).toBe('k1')
    const evidence = JSON.parse(updates[0].params[1])
    expect(evidence.outcome).toBe('NO_MATCHING_REFUND')
    expect(evidence.attestation.paginationComplete).toBe(true)
    // verifiedAccountId must be persisted in the attestation.
    expect(evidence.attestation.verifiedAccountId).toBe('acct_test')
  })

  it('persists UNRESOLVABLE evidence when Stripe fails; no terminal state derived', async () => {
    const stripe = makeStripe({ piFail: true })
    const { db, updates } = makeDb()
    const r = await resolveAndPersistEvidence(db, stripe, callOptsForPersist())
    expect(r.outcome).toBe('UNRESOLVABLE')
    expect(updates).toHaveLength(1)
    const evidence = JSON.parse(updates[0].params[1])
    expect(evidence.outcome).toBe('UNRESOLVABLE')
  })

  it('persists UNRESOLVABLE evidence when account verification fails', async () => {
    // Even when account verification fails, the evidence is persisted before
    // returning, so there is a durable record of the failure.
    const stripe = makeStripe({ accountFail: true })
    const { db, updates } = makeDb()
    const r = await resolveAndPersistEvidence(db, stripe, callOptsForPersist())
    expect(r.outcome).toBe('UNRESOLVABLE')
    expect(updates).toHaveLength(1)
    const evidence = JSON.parse(updates[0].params[1])
    expect(evidence.outcome).toBe('UNRESOLVABLE')
    expect(evidence.reason).toMatch(/Account verification failed/)
  })

  it('when attestation persistence fails the error propagates; no state mutated by this function', async () => {
    const stripe = makeStripe({ pages: [{ data: [], has_more: false }] })
    const failingDb = {
      async $transaction(fn: any) { return fn(this) },
      async $queryRawUnsafe() { throw new Error('DB write failed') },
    }
    await expect(
      resolveAndPersistEvidence(failingDb, stripe, callOptsForPersist()),
    ).rejects.toThrow('DB write failed')
  })
})

// ── Requirement 4: strict correlation ────────────────────────────────────────

describe('stripe-evidence -- Requirement 4: correlation rules', () => {
  it('correlates by metadata.intentKey with matching amount and currency', async () => {
    const stripe = makeStripe({ pages: [{ data: [refund('re_match', 'k1')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('CORRELATED')
    if (r.outcome === 'CORRELATED') {
      expect(r.refundId).toBe('re_match')
      expect(r.attestation.correlatedRefundId).toBe('re_match')
      expect(r.originalRefundObject).toBeTruthy()
    }
  })

  it('correlates by storedStripeRefundId when intentKey is absent from metadata', async () => {
    const r2 = { id: 're_stored', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: 'pi_1', metadata: {}, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r2], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts('k1', 'pi_1', 5000n, 'AUD', 're_stored'))
    expect(r.outcome).toBe('CORRELATED')
  })

  it('returns UNRESOLVABLE (conflicting evidence) when amount differs from the intent expectation', async () => {
    // A refund matching on intentKey but with the wrong amount is conflicting
    // evidence -- not proof of no effect.  Capacity must be retained.
    const stripe = makeStripe({ pages: [{ data: [refund('re_amt', 'k1', 'succeeded', 7000)], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/failed PI\/amount\/currency identity verification/)
  })

  it('returns UNRESOLVABLE (conflicting evidence) when currency differs from the intent expectation', async () => {
    // A refund matching on intentKey but with the wrong currency is conflicting
    // evidence -- not proof of no effect.  Capacity must be retained.
    const r3 = { id: 're_cur', status: 'succeeded', amount: 5000, currency: 'USD', payment_intent: 'pi_1', metadata: { intentKey: 'k1' }, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r3], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/failed PI\/amount\/currency identity verification/)
  })

  it('returns UNRESOLVABLE (conflicting evidence) when the refund PI is an expanded object with a different id', async () => {
    // A refund matching on intentKey but with a different expanded PI id is
    // conflicting evidence.  Filtering it out silently and returning
    // NO_MATCHING_REFUND would be unsafe; UNRESOLVABLE retains capacity.
    const r4 = { id: 're_exp', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: { id: 'pi_other' }, metadata: { intentKey: 'k1' }, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r4], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/failed PI\/amount\/currency identity verification/)
  })

  it('correlates when the refund PI is an expanded object with the correct id', async () => {
    const r5 = { id: 're_exp_ok', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: { id: 'pi_1' }, metadata: { intentKey: 'k1' }, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r5], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('CORRELATED')
  })

  it('does NOT match a refund whose intentKey belongs to a different intent', async () => {
    const stripe = makeStripe({ pages: [{ data: [refund('re_other', 'k-different')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
  })

  it('returns UNRESOLVABLE when multiple refunds match the same intent', async () => {
    const stripe = makeStripe({ pages: [{ data: [refund('re_a', 'k1'), refund('re_b', 'k1')], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('UNRESOLVABLE')
    if (r.outcome === 'UNRESOLVABLE') expect(r.reason).toMatch(/2 refunds matched/)
  })

  it('failed refund is CORRELATED and carries the status for downstream terminal routing', async () => {
    const r6 = { id: 're_failed', status: 'failed', amount: 5000, currency: 'AUD', payment_intent: 'pi_1', metadata: { intentKey: 'k1' }, failure_reason: 'insufficient_funds' }
    const stripe = makeStripe({ pages: [{ data: [r6], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('CORRELATED')
    if (r.outcome === 'CORRELATED') {
      expect(r.refundStatus).toBe('failed')
      expect(r.failureReason).toBe('insufficient_funds')
    }
  })

  it('NO_MATCHING_REFUND attestation records paginationComplete=true', async () => {
    const stripe = makeStripe({ pages: [{ data: [], has_more: false }] })
    const r = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(r.outcome).toBe('NO_MATCHING_REFUND')
    if (r.outcome === 'NO_MATCHING_REFUND') expect(r.attestation.paginationComplete).toBe(true)
  })
})

// ── F3: missing PaymentIntent id must not support a terminal conclusion ───────

describe('stripe-evidence -- F3: null/missing PaymentIntent id is not acceptable', () => {
  it('returns UNRESOLVABLE when a candidate refund has no payment_intent field', async () => {
    // A refund with matching key+amount+currency but payment_intent=undefined
    // must not become CORRELATED.  Missing PI means we cannot confirm the refund
    // belongs to this PI; it is conflicting evidence.
    const r = { id: 're_nopi', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: undefined, metadata: { intentKey: 'k1' }, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r], has_more: false }] })
    const result = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(result.outcome).toBe('UNRESOLVABLE')
    if (result.outcome === 'UNRESOLVABLE') expect(result.reason).toMatch(/failed PI\/amount\/currency identity verification/)
  })

  it('returns UNRESOLVABLE when a candidate refund has payment_intent=null', async () => {
    const r = { id: 're_nullpi', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: null, metadata: { intentKey: 'k1' }, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r], has_more: false }] })
    const result = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(result.outcome).toBe('UNRESOLVABLE')
  })

  it('NO_MATCHING_REFUND only when the refund has a totally unrelated key and correct PI', async () => {
    // Control case: a refund with a *different* key and correct PI resolves as
    // NO_MATCHING_REFUND because it is never a candidate.
    const r = { id: 're_other', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: 'pi_1', metadata: { intentKey: 'k-other' }, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r], has_more: false }] })
    const result = await resolveStripeRefundEvidence(stripe, callOpts())
    expect(result.outcome).toBe('NO_MATCHING_REFUND')
  })
})

// ── F5: storedStripeRefundId match must survive applyEvidenceTransition ───────

describe('stripe-evidence -- F5: stored-id correlation without metadata intentKey', () => {
  it('CORRELATED via storedStripeRefundId when metadata is absent', async () => {
    // Verifies the resolver resolves CORRELATED when metadata has no intentKey
    // but the stored refund id matches.  applyEvidenceTransition must also
    // accept this (tested separately in contract-a tests).
    const r = { id: 're_stored_nk', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: 'pi_1', metadata: {}, failure_reason: null }
    const stripe = makeStripe({ pages: [{ data: [r], has_more: false }] })
    const result = await resolveStripeRefundEvidence(stripe, callOpts('k1', 'pi_1', 5000n, 'AUD', 're_stored_nk'))
    expect(result.outcome).toBe('CORRELATED')
    if (result.outcome === 'CORRELATED') expect(result.refundId).toBe('re_stored_nk')
  })
})

// ── F6: attestation preserved after transition ────────────────────────────────

describe('stripe-evidence -- F6: resolver attestation survives transition', () => {
  it('resolveAndPersistEvidence stores the full attestation including verifiedAccountId', async () => {
    const stripe = makeStripe({ pages: [
      { data: [refund('re_ev', 'k1')], has_more: false },
    ] })
    const { db, updates } = makeDb()
    const r = await resolveAndPersistEvidence(db, stripe, callOptsForPersist())
    expect(r.outcome).toBe('CORRELATED')
    expect(updates).toHaveLength(1)
    const stored = JSON.parse(updates[0].params[1])
    // The full resolver result must be stored -- not just a summary.
    expect(stored.outcome).toBe('CORRELATED')
    expect(stored.attestation).toBeTruthy()
    expect(stored.attestation.paginationComplete).toBe(true)
    expect(stored.attestation.pagesTraversed).toBe(1)
    expect(stored.attestation.correlatedRefundId).toBe('re_ev')
    expect(stored.attestation.verifiedAccountId).toBe('acct_test')
  })
})
