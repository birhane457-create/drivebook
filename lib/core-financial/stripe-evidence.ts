/**
 * Contract A -- authoritative Stripe refund evidence resolution.
 *
 * Used when the replay window has expired and re-dispatch is forbidden.
 * Every step must succeed and produce durable evidence before the intent
 * may transition to any terminal or replay-eligible state.
 *
 * Requirements enforced:
 *  1. Same context throughout: account identity is VERIFIED against the
 *     actual Stripe client via accounts.retrieveCurrent() before any PI
 *     retrieval or refund listing.  The verified account id is persisted
 *     in the attestation.  livemode is derived from the API key prefix
 *     (STRIPE_SECRET_KEY) by resolvePlatformStripeContext, independent of
 *     the PI response, and cross-checked against the PI's own livemode.
 *     The retrieved PI id is checked against the requested id.
 *     on_behalf_of is never used to infer account identity.
 *  2. No partial-list conclusions: has_more must be the explicit boolean
 *     false; undefined/truthy/non-boolean always continues or rejects.
 *  3. Persist before transition: attestation commits before state change.
 *  4. Strict correlation: intentKey metadata or storedStripeRefundId;
 *     the matched refund's PI, amount, and currency must all match the
 *     expected values; multiple matches -> UNRESOLVABLE.
 */

import {
  resolvePlatformStripeContext,
  verifyExpectedPlatformStripeAccount,
  StripeAccountScopeError,
} from '@/lib/services/stripe-account-scope'

export type EvidenceAttestation = {
  /**
   * The Stripe account id confirmed by accounts.retrieveCurrent() before
   * any PI retrieval or refund listing.  Never inferred from the PI.
   * null means verification was attempted but the result was not persisted
   * (only possible when the resolver returns UNRESOLVABLE early).
   */
  verifiedAccountId: string | null
  /** true = live mode, false = test mode.  Derived from the API key prefix,
   *  then cross-checked against the retrieved PI's livemode field. */
  livemode: boolean
  paymentIntentId: string
  pagesTraversed: number
  totalRefundsSeen: number
  correlatedRefundId: string | null
  correlatedRefundStatus: string | null
  correlatedAmount: number | null
  correlatedCurrency: string | null
  correlatedFailureReason: string | null
  paginationComplete: boolean
  resolvedAt: string
}

export type StripeEvidenceResult =
  | { outcome: 'CORRELATED'; attestation: EvidenceAttestation; refundId: string; refundStatus: string; amount: number; currency: string; failureReason: string | null; originalRefundObject: any }
  | { outcome: 'NO_MATCHING_REFUND'; attestation: EvidenceAttestation }
  | { outcome: 'UNRESOLVABLE'; reason: string; partial?: Partial<EvidenceAttestation> }

export async function resolveStripeRefundEvidence(
  stripe: any,
  input: {
    paymentIntentId: string
    intentKey: string
    storedStripeRefundId?: string | null
    expectedAmountMinorUnits: bigint
    expectedCurrency: string
    /**
     * The Stripe account ID this platform is expected to authenticate as.
     * Sourced from STRIPE_EXPECTED_ACCOUNT_ID.  The resolver calls
     * stripe.accounts.retrieveCurrent() and verifies the returned id
     * matches this value before proceeding.  If verification fails for
     * any reason the resolver returns UNRESOLVABLE.
     */
    expectedAccountId: string
    /**
     * The raw STRIPE_SECRET_KEY value.  Used only for key-prefix livemode
     * derivation via resolvePlatformStripeContext; never logged or stored.
     */
    stripeSecretKey: string
  },
): Promise<StripeEvidenceResult> {
  const partial0: Partial<EvidenceAttestation> = {
    verifiedAccountId: null,
    paymentIntentId: input.paymentIntentId,
    paginationComplete: false,
  }

  // ── Step 0: Verify account identity and derive livemode from key prefix ───
  //
  // Requirement 1: account identity must be verified against the actual Stripe
  // client before any PI retrieval or refund listing.  Using the same client
  // instance for verification and all subsequent requests is the strongest
  // consistency guarantee available: there is no bearer-token inspection API,
  // but constructing a Stripe client from a given STRIPE_SECRET_KEY and then
  // calling accounts.retrieveCurrent() on it ties the verified identity to
  // that specific key, which is what all subsequent calls also use.
  //
  // livemode is derived from the key prefix (sk_live_ / sk_test_) by
  // resolvePlatformStripeContext, not from the PI response.  It is then
  // cross-checked against piRecord.livemode as a defence-in-depth guard.

  let verifiedAccountId: string
  let keyDerivedLivemode: boolean
  try {
    const ctx = await verifyExpectedPlatformStripeAccount({
      stripe,
      apiKey: input.stripeSecretKey,
      expectedAccountId: input.expectedAccountId,
    })
    verifiedAccountId = ctx.accountId
    keyDerivedLivemode = ctx.livemode
  } catch (err: any) {
    const reason = err instanceof StripeAccountScopeError
      ? `Account verification failed [${err.code}]: ${err.message}`
      : `Account verification failed: ${String(err?.message ?? err)}`
    return { outcome: 'UNRESOLVABLE', reason, partial: partial0 }
  }

  const partial1: Partial<EvidenceAttestation> = {
    ...partial0,
    verifiedAccountId,
    livemode: keyDerivedLivemode,
  }

  // ── Step 1: Retrieve and validate the PaymentIntent ───────────────────────
  let piRecord: any
  try {
    piRecord = await stripe.paymentIntents.retrieve(input.paymentIntentId)
  } catch (err: any) {
    return { outcome: 'UNRESOLVABLE', reason: `PaymentIntent retrieval failed: ${String(err?.message ?? err)}`, partial: partial1 }
  }

  // Requirement 1a: PI id must match the requested id.
  if (piRecord?.id !== input.paymentIntentId) {
    return {
      outcome: 'UNRESOLVABLE',
      reason: `Retrieved PaymentIntent id '${piRecord?.id}' does not match requested id '${input.paymentIntentId}'`,
      partial: partial1,
    }
  }

  // Requirement 1b: PI livemode must be an explicit boolean and must match
  // the key-derived livemode.  A mismatch indicates the PI belongs to a
  // different account mode than the authenticating key.
  if (typeof piRecord.livemode !== 'boolean') {
    return {
      outcome: 'UNRESOLVABLE',
      reason: `PaymentIntent livemode is not a boolean (got ${typeof piRecord.livemode}); cannot attest account mode`,
      partial: partial1,
    }
  }
  if (piRecord.livemode !== keyDerivedLivemode) {
    return {
      outcome: 'UNRESOLVABLE',
      reason: `PaymentIntent livemode (${piRecord.livemode}) does not match key-derived livemode (${keyDerivedLivemode}); account mode inconsistency`,
      partial: partial1,
    }
  }

  // ── Step 2: Paginate refunds.list exhaustively ────────────────────────────
  const refunds: any[] = []
  let pagesTraversed = 0
  let startingAfter: string | undefined
  let paginationComplete = false

  for (;;) {
    let page: any
    try {
      page = await stripe.refunds.list({
        payment_intent: input.paymentIntentId,
        limit: 100,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      })
    } catch (err: any) {
      return {
        outcome: 'UNRESOLVABLE',
        reason: `Refund list page ${pagesTraversed + 1} failed: ${String(err?.message ?? err)}`,
        partial: { ...partial1, pagesTraversed, paginationComplete: false },
      }
    }

    if (!Array.isArray(page?.data)) {
      return {
        outcome: 'UNRESOLVABLE',
        reason: `Refund list page ${pagesTraversed + 1} returned malformed response`,
        partial: { ...partial1, pagesTraversed, paginationComplete: false },
      }
    }

    pagesTraversed++
    refunds.push(...page.data)

    // Requirement 2: has_more must be the explicit boolean false.
    // undefined, null, missing, or any non-boolean truthy value is treated as
    // "not demonstrably complete" and returns UNRESOLVABLE.
    if (page.has_more === false) {
      paginationComplete = true
      break
    }

    if (page.has_more !== true) {
      return {
        outcome: 'UNRESOLVABLE',
        reason: `Refund list page ${pagesTraversed} returned has_more=${JSON.stringify(page.has_more)}; cannot determine if list is complete`,
        partial: { ...partial1, pagesTraversed, paginationComplete: false },
      }
    }

    // has_more === true: advance cursor.
    const lastItem = page.data[page.data.length - 1]
    if (!lastItem?.id) {
      return {
        outcome: 'UNRESOLVABLE',
        reason: `Refund list page ${pagesTraversed} has has_more=true but last row has no id; cannot paginate`,
        partial: { ...partial1, pagesTraversed, paginationComplete: false },
      }
    }
    startingAfter = lastItem.id
  }

  // ── Step 3: Correlate against this specific intent ────────────────────────
  //
  // Two-pass approach (Requirement 4 + F2/F3/F4 correctness):
  //
  // Pass A — candidate selection: a refund is a *candidate* when it matches by
  //   intentKey metadata OR by storedStripeRefundId.  No PI/amount/currency
  //   filtering here; all candidates proceed to identity verification.
  //
  // Pass B — identity verification: every candidate must have an explicit,
  //   matching PaymentIntent id (never null), matching amount, and matching
  //   currency.  A candidate that fails any of these checks is *conflicting
  //   evidence* — the refund exists on this PI with the right key but the
  //   values diverge.  Conflicting evidence must yield UNRESOLVABLE, not
  //   NO_MATCHING_REFUND, so capacity is never released on ambiguous data.
  //
  // Only a candidate that passes all identity checks is a *clean match*.
  // Multiple clean matches → UNRESOLVABLE.
  // One clean match → CORRELATED.
  // Any conflicting candidate (key match + identity fail) → UNRESOLVABLE.
  // No candidates at all after exhaustive pagination → NO_MATCHING_REFUND.

  const expectedCurrencyUpper = input.expectedCurrency.toUpperCase()

  // Pass A: collect candidates by key or stored id.
  const candidates = refunds.filter((r: any) => {
    const keyMatch = r.metadata?.intentKey === input.intentKey
    const idMatch = !!(input.storedStripeRefundId && r.id === input.storedStripeRefundId)
    return keyMatch || idMatch
  })

  // Pass B: separate clean matches from conflicting candidates.
  const cleanMatches: any[] = []
  const conflicting: any[] = []
  for (const r of candidates) {
    const rPiId = typeof r.payment_intent === 'string'
      ? r.payment_intent
      : (r.payment_intent?.id ?? null)

    // F3: missing PI is never acceptable for a terminal conclusion.
    const piOk = rPiId !== null && rPiId === input.paymentIntentId
    const amountOk = typeof r.amount === 'number' && BigInt(r.amount) === input.expectedAmountMinorUnits
    const currencyOk = typeof r.currency === 'string' && r.currency.toUpperCase() === expectedCurrencyUpper

    if (piOk && amountOk && currencyOk) {
      cleanMatches.push(r)
    } else {
      // F2/F4: a candidate that matched on key/id but diverges on PI, amount,
      // or currency is conflicting evidence.  It is not proof that no refund
      // occurred, nor proof that this refund is correct.
      conflicting.push({ id: r.id, rPiId, amount: r.amount, currency: r.currency })
    }
  }

  const attestation: EvidenceAttestation = {
    verifiedAccountId,
    livemode: keyDerivedLivemode,
    paymentIntentId: input.paymentIntentId,
    pagesTraversed,
    totalRefundsSeen: refunds.length,
    correlatedRefundId: cleanMatches[0]?.id ?? null,
    correlatedRefundStatus: cleanMatches[0]?.status ?? null,
    correlatedAmount: cleanMatches[0]?.amount ?? null,
    correlatedCurrency: cleanMatches[0]?.currency ?? null,
    correlatedFailureReason: cleanMatches[0]?.failure_reason ?? null,
    paginationComplete,
    resolvedAt: new Date().toISOString(),
  }

  // Any conflicting candidate (key/id match + identity fail) → UNRESOLVABLE.
  // This covers F2 (wrong amount/currency) and F4 (wrong expanded PI id).
  if (conflicting.length > 0) {
    return {
      outcome: 'UNRESOLVABLE',
      reason: `${conflicting.length} refund(s) matched intentKey/storedRefundId but failed PI/amount/currency identity verification; cannot safely conclude no refund exists`,
      partial: attestation,
    }
  }

  if (cleanMatches.length > 1) {
    return {
      outcome: 'UNRESOLVABLE',
      reason: `${cleanMatches.length} refunds matched intentKey/storedRefundId with the expected PI, amount and currency; cannot determine which is authoritative`,
      partial: attestation,
    }
  }

  if (cleanMatches.length === 1) {
    const r = cleanMatches[0]
    return {
      outcome: 'CORRELATED',
      attestation,
      refundId: r.id,
      refundStatus: r.status,
      amount: r.amount,
      currency: r.currency,
      failureReason: r.failure_reason ?? null,
      originalRefundObject: r,
    }
  }

  if (!paginationComplete) {
    return {
      outcome: 'UNRESOLVABLE',
      reason: 'Pagination loop exited without has_more=false; cannot conclude no refund exists',
      partial: attestation,
    }
  }

  return { outcome: 'NO_MATCHING_REFUND', attestation }
}

export async function resolveAndPersistEvidence(
  db: any,
  stripe: any,
  input: {
    intentKey: string
    paymentIntentId: string
    storedStripeRefundId?: string | null
    expectedAmountMinorUnits: bigint
    expectedCurrency: string
    /** Must be STRIPE_EXPECTED_ACCOUNT_ID.  Passed explicitly so callers
     *  document their source; never inferred inside the resolver. */
    expectedAccountId: string
    /** The raw STRIPE_SECRET_KEY value for key-prefix livemode derivation. */
    stripeSecretKey: string
  },
): Promise<StripeEvidenceResult> {
  const result = await resolveStripeRefundEvidence(stripe, input)

  await db.$transaction(async (tx: any) => {
    await tx.$queryRawUnsafe(
      `UPDATE "RefundIntent"
       SET "failureEvidence" = $2, "updatedAt" = now()
       WHERE "intentKey" = $1`,
      input.intentKey,
      JSON.stringify({ type: 'stripe_evidence_resolution', ...result }),
    )
  })

  return result
}
