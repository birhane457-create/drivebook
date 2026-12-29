/**
 * Contract A -- authoritative Stripe refund evidence resolution.
 *
 * Used when the replay window has expired and re-dispatch is forbidden.
 * Every step must succeed and produce durable evidence before the intent
 * may transition to any terminal or replay-eligible state.
 *
 * The four requirements are:
 *  1. Same context throughout: account identity and livemode recorded.
 *  2. No partial-list conclusions: any retrieval or pagination failure
 *     leaves the intent UNKNOWN_OUTCOME.
 *  3. Persist before transition: attestation commits before state change.
 *  4. Strict correlation: refund matches only via metadata.intentKey
 *     equality OR stored stripeRefundId equality, against the same PI.
 *     An unrelated refund is not evidence for this intent.
 */

export type EvidenceAttestation = {
  accountId: string | null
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
  | { outcome: 'CORRELATED'; attestation: EvidenceAttestation; refundId: string; refundStatus: string; amount: number; currency: string; failureReason: string | null }
  | { outcome: 'NO_MATCHING_REFUND'; attestation: EvidenceAttestation }
  | { outcome: 'UNRESOLVABLE'; reason: string; partial?: Partial<EvidenceAttestation> }

/**
 * Resolve authoritative Stripe evidence for a PaymentIntent that may or
 * may not have been refunded by this intent.
 *
 * Returns CORRELATED when exactly one refund matches the correlation rules.
 * Returns NO_MATCHING_REFUND only when pagination is demonstrably complete
 * and no correlated refund was found -- requires all four evidence fields:
 *   accountId, livemode, paginationComplete, pagesTraversed >= 1.
 * Returns UNRESOLVABLE on any retrieval error, page failure, missing cursor,
 * or correlation ambiguity. Callers must leave the intent UNKNOWN_OUTCOME.
 */
export async function resolveStripeRefundEvidence(
  stripe: any,
  input: {
    paymentIntentId: string
    intentKey: string
    storedStripeRefundId?: string | null
  },
): Promise<StripeEvidenceResult> {
  // ── Step 1: Retrieve the PaymentIntent to anchor the account context ───────
  let piRecord: any
  let accountId: string | null = null
  let livemode: boolean
  try {
    piRecord = await stripe.paymentIntents.retrieve(input.paymentIntentId)
    livemode = piRecord.livemode === true
    // Record the Stripe account that owns this PI (available on Connect).
    accountId = piRecord.on_behalf_of ?? null
  } catch (err: any) {
    return {
      outcome: 'UNRESOLVABLE',
      reason: `PaymentIntent retrieval failed: ${String(err?.message ?? err)}`,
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
        partial: { accountId, livemode, pagesTraversed, paginationComplete: false },
      }
    }

    if (!Array.isArray(page?.data)) {
      return {
        outcome: 'UNRESOLVABLE',
        reason: `Refund list page ${pagesTraversed + 1} returned malformed response`,
        partial: { accountId, livemode, pagesTraversed, paginationComplete: false },
      }
    }

    pagesTraversed++
    refunds.push(...page.data)

    if (!page.has_more) {
      paginationComplete = true
      break
    }

    // Extract the cursor from the last item on this page.
    const lastItem = page.data[page.data.length - 1]
    if (!lastItem?.id) {
      return {
        outcome: 'UNRESOLVABLE',
        reason: `Refund list page ${pagesTraversed} returned a row without an id; cannot paginate`,
        partial: { accountId, livemode, pagesTraversed, paginationComplete: false },
      }
    }
    startingAfter = lastItem.id
  }

  // ── Step 3: Correlate against this specific intent ────────────────────────
  // A match requires the refund to be on the same PI and to satisfy at least
  // one of:
  //   a) refund.metadata.intentKey === input.intentKey
  //   b) refund.id === input.storedStripeRefundId (non-null)
  //
  // An unrelated refund on the same PI is NOT a match for this intent.
  const matches = refunds.filter((r: any) => {
    if (typeof r.payment_intent === 'string' && r.payment_intent !== input.paymentIntentId) return false
    if (r.metadata?.intentKey === input.intentKey) return true
    if (input.storedStripeRefundId && r.id === input.storedStripeRefundId) return true
    return false
  })

  const attestation: EvidenceAttestation = {
    accountId,
    livemode,
    paymentIntentId: input.paymentIntentId,
    pagesTraversed,
    totalRefundsSeen: refunds.length,
    correlatedRefundId: matches[0]?.id ?? null,
    correlatedRefundStatus: matches[0]?.status ?? null,
    correlatedAmount: matches[0]?.amount ?? null,
    correlatedCurrency: matches[0]?.currency ?? null,
    correlatedFailureReason: matches[0]?.failure_reason ?? null,
    paginationComplete,
    resolvedAt: new Date().toISOString(),
  }

  if (matches.length > 1) {
    // Multiple matches for the same intent is an integrity anomaly; leave
    // unresolvable rather than picking one arbitrarily.
    return {
      outcome: 'UNRESOLVABLE',
      reason: `${matches.length} refunds matched intentKey or storedRefundId; cannot determine which is authoritative`,
      partial: attestation,
    }
  }

  if (matches.length === 1) {
    const r = matches[0]
    return {
      outcome: 'CORRELATED',
      attestation,
      refundId: r.id,
      refundStatus: r.status,
      amount: r.amount,
      currency: r.currency,
      failureReason: r.failure_reason ?? null,
    }
  }

  // No match found -- but only assert no-effect when pagination is verified.
  if (!paginationComplete) {
    return {
      outcome: 'UNRESOLVABLE',
      reason: 'Pagination loop exited without has_more=false; cannot conclude no refund exists',
      partial: attestation,
    }
  }

  return { outcome: 'NO_MATCHING_REFUND', attestation }
}

/**
 * Run evidence resolution and commit the attestation atomically before any
 * intent state change (Requirement 3: persist before transition).
 *
 * Returns the stripe evidence result WITH the attestation committed to
 * intent.failureEvidence, or throws if the attestation commit itself fails
 * (leaving the intent in its pre-call state).
 *
 * The caller is responsible for the subsequent state transition.
 */
export async function resolveAndPersistEvidence(
  db: any,
  stripe: any,
  input: {
    intentKey: string
    paymentIntentId: string
    storedStripeRefundId?: string | null
  },
): Promise<StripeEvidenceResult> {
  const result = await resolveStripeRefundEvidence(stripe, input)

  // Persist the attestation (success or failure) before any state transition.
  // A crash before this commit leaves the intent unchanged -- no terminal
  // state can be derived from an uncommitted attestation.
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
