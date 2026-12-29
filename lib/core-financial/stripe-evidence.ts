/**
 * Contract A -- authoritative Stripe refund evidence resolution.
 *
 * Used when the replay window has expired and re-dispatch is forbidden.
 * Every step must succeed and produce durable evidence before the intent
 * may transition to any terminal or replay-eligible state.
 *
 * Requirements enforced:
 *  1. Same context throughout: the requesting account context is supplied by
 *     the caller (not inferred from the PI response). livemode must be an
 *     explicit boolean from the retrieved PI; non-boolean rejects.
 *     The retrieved PI id is checked against the requested id.
 *  2. No partial-list conclusions: has_more must be the explicit boolean
 *     false; undefined/truthy/non-boolean always continues or rejects.
 *  3. Persist before transition: attestation commits before state change.
 *  4. Strict correlation: intentKey metadata or storedStripeRefundId;
 *     the matched refund's PI, amount, and currency must all match the
 *     expected values; multiple matches -> UNRESOLVABLE.
 */

export type EvidenceAttestation = {
  /** The Stripe account context supplied by the caller, not from the PI response. */
  callerAccountContext: string | null
  /** true = live mode, false = test mode. Only set when the retrieved PI confirms the value. */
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
    /** The Stripe account context under which this request is being made.
     *  Supplied by the caller so the attestation records the configured
     *  context rather than inferring it from the PI's on_behalf_of field. */
    callerAccountContext?: string | null
  },
): Promise<StripeEvidenceResult> {
  const partial0: Partial<EvidenceAttestation> = {
    callerAccountContext: input.callerAccountContext ?? null,
    paymentIntentId: input.paymentIntentId,
    paginationComplete: false,
  }

  // ── Step 1: Retrieve and validate the PaymentIntent ───────────────────────
  let piRecord: any
  let livemode: boolean
  try {
    piRecord = await stripe.paymentIntents.retrieve(input.paymentIntentId)
  } catch (err: any) {
    return { outcome: 'UNRESOLVABLE', reason: `PaymentIntent retrieval failed: ${String(err?.message ?? err)}`, partial: partial0 }
  }

  // Requirement 1a: PI id must match the requested id.
  if (piRecord?.id !== input.paymentIntentId) {
    return {
      outcome: 'UNRESOLVABLE',
      reason: `Retrieved PaymentIntent id '${piRecord?.id}' does not match requested id '${input.paymentIntentId}'`,
      partial: partial0,
    }
  }

  // Requirement 1b: livemode must be an explicit boolean.
  if (typeof piRecord.livemode !== 'boolean') {
    return {
      outcome: 'UNRESOLVABLE',
      reason: `PaymentIntent livemode is not a boolean (got ${typeof piRecord.livemode}); cannot attest account mode`,
      partial: partial0,
    }
  }
  livemode = piRecord.livemode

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
        partial: { ...partial0, livemode, pagesTraversed, paginationComplete: false },
      }
    }

    if (!Array.isArray(page?.data)) {
      return {
        outcome: 'UNRESOLVABLE',
        reason: `Refund list page ${pagesTraversed + 1} returned malformed response`,
        partial: { ...partial0, livemode, pagesTraversed, paginationComplete: false },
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
        partial: { ...partial0, livemode, pagesTraversed, paginationComplete: false },
      }
    }

    // has_more === true: advance cursor.
    const lastItem = page.data[page.data.length - 1]
    if (!lastItem?.id) {
      return {
        outcome: 'UNRESOLVABLE',
        reason: `Refund list page ${pagesTraversed} has has_more=true but last row has no id; cannot paginate`,
        partial: { ...partial0, livemode, pagesTraversed, paginationComplete: false },
      }
    }
    startingAfter = lastItem.id
  }

  // ── Step 3: Correlate against this specific intent ────────────────────────
  // Requirement 4: correlation requires all of:
  //   - metadata.intentKey match OR storedStripeRefundId match
  //   - the refund's PaymentIntent (string or expanded object) matches
  //   - amount matches expectedAmountMinorUnits (Stripe amount is in minor units)
  //   - currency matches expectedCurrency
  const expectedCurrencyUpper = input.expectedCurrency.toUpperCase()
  const matches = refunds.filter((r: any) => {
    // Resolve the PI id from either a string or an expanded object.
    const rPiId = typeof r.payment_intent === 'string'
      ? r.payment_intent
      : (r.payment_intent?.id ?? null)

    if (rPiId !== null && rPiId !== input.paymentIntentId) return false

    const keyMatch = r.metadata?.intentKey === input.intentKey
    const idMatch = !!(input.storedStripeRefundId && r.id === input.storedStripeRefundId)
    if (!keyMatch && !idMatch) return false

    // Requirement 4: amount and currency must match.
    if (typeof r.amount !== 'number' || BigInt(r.amount) !== input.expectedAmountMinorUnits) return false
    if (typeof r.currency !== 'string' || r.currency.toUpperCase() !== expectedCurrencyUpper) return false

    return true
  })

  const attestation: EvidenceAttestation = {
    callerAccountContext: input.callerAccountContext ?? null,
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
    return {
      outcome: 'UNRESOLVABLE',
      reason: `${matches.length} refunds matched intentKey/storedRefundId with the expected amount and currency; cannot determine which is authoritative`,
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
    callerAccountContext?: string | null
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
