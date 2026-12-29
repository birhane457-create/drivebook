/**
 * Contract A — legacy refund issuance orchestrator (Phase 1 / tx-1.5 / Phase 2 / Phase 3).
 *
 * Guarantees implemented here:
 *  - INV-A1: Phase 1 commits before any Stripe dispatch.
 *  - INV-A2: the Stripe call runs outside every retry callback and any DB transaction.
 *  - INV-A3: intentKey == the Stripe idempotency key, immutable once assigned.
 *  - INV-A9': replay is bounded by replayWindowExpiresAt; beyond it the issuer
 *    refuses to dispatch and returns STALE_RECONCILE_REQUIRED.
 *  - INV-A11a: state writes are epoch-fenced; fenced workers record observations only.
 */

import {
  createOrClaimLegacyRefundIntent,
  markDispatchAttempt,
  dispatchStripeRefund,
  classifyDispatchOutcome,
  recordDispatchOutcome,
  findAnchorIdByPaymentIntent,
  applyEvidenceTransition,
  INTENT_EVIDENCE_STATUSES,
} from './refund-intent'
import { insertExposureValidated } from './exposures'
import { resolveAndPersistEvidence } from './stripe-evidence'

export type LegacyIssuanceSpec = {
  intentKey: string
  paymentIntentId: string
  amountMinorUnits: bigint
  currency: string
  issuerKind: string
  bookingId?: string | null
  originalTransactionId?: string | null
  reason?: string
  metadata?: Record<string, unknown>
  transportObservable?: boolean
  /**
   * The expected Stripe account ID for this platform (STRIPE_EXPECTED_ACCOUNT_ID).
   * The resolver calls stripe.accounts.retrieveCurrent() and verifies the
   * returned id matches this value before any PI retrieval or refund listing.
   * If omitted the recovery path returns STALE_RECONCILE_REQUIRED without
   * attempting resolution.
   */
  expectedAccountId?: string | null
  /**
   * The raw STRIPE_SECRET_KEY value.  Passed to the resolver for key-prefix
   * livemode derivation; never logged or stored.  If omitted the recovery
   * path returns STALE_RECONCILE_REQUIRED without attempting resolution.
   */
  stripeSecretKey?: string | null
  stripeClient: () => Promise<any>
  evidenceWriter?: (tx: any, ctx: { refund: any }) => Promise<void>
}

export type LegacyIssuanceResult =
  | { status: 'CORE_ROUTED'; intentKey: string }
  | { status: 'STALE_RECONCILE_REQUIRED'; intentKey: string }
  | { status: 'STALE_EVIDENCE_RESOLVED'; intentKey: string; evidenceOutcome: string }
  | { status: 'RECORDED'; intentKey: string; refund: any }
  | { status: 'DISPATCHED'; intentKey: string; refund: any }
  | { status: 'REJECTED_DEFINITIVE'; intentKey: string; refund?: any }
  | { status: 'ABANDONED'; intentKey: string }
  | { status: 'UNKNOWN_OUTCOME'; intentKey: string }

void INTENT_EVIDENCE_STATUSES

export async function executeLegacyRefundIssuance(db: any, spec: LegacyIssuanceSpec): Promise<LegacyIssuanceResult> {
  // ── Phase 1: durable intent + capacity representation ──────────────────────
  const claim = await createOrClaimLegacyRefundIntent(db, {
    intentKey: spec.intentKey,
    paymentIntentId: spec.paymentIntentId,
    amountMinorUnits: spec.amountMinorUnits,
    currency: spec.currency,
    issuerKind: spec.issuerKind,
    bookingId: spec.bookingId ?? null,
    originalTransactionId: spec.originalTransactionId ?? null,
    ensureExposure: async (tx, intentKey) => {
      const anchorId = await findAnchorIdByPaymentIntent(tx, spec.paymentIntentId)
      if (!anchorId) return { exposureId: null }
      const res = await insertExposureValidated(tx, {
        anchorId,
        observedEvidenceReference: `intent:${intentKey}`,
        amountMinorUnits: spec.amountMinorUnits,
        currency: spec.currency,
        sourceKind: spec.issuerKind,
      })
      return { exposureId: res.exposureId }
    },
  })
  if (claim.status === 'core_routed') return { status: 'CORE_ROUTED', intentKey: spec.intentKey }

  // Stale-intent replay guard (INV-A9'): beyond the replay window, dispatch
  // is forbidden. Run authoritative Stripe evidence resolution instead.
  const current = await db.refundIntent.findUnique({ where: { intentKey: spec.intentKey } })
  if (
    current?.firstDispatchedAt &&
    current.replayWindowExpiresAt &&
    new Date(current.replayWindowExpiresAt).getTime() <= Date.now()
  ) {
    // Requirement 3 (persist before transition) is handled inside
    // resolveAndPersistEvidence: the attestation commits before any state
    // change. A Stripe or DB error leaves the intent in UNKNOWN_OUTCOME.
    //
    // F7: account identity must be verified before any PI or refund request.
    // Both expectedAccountId and stripeSecretKey must be present to proceed.
    // If either is missing the caller has not established a verifiable account
    // context; treat this as unresolvable and retain capacity.
    if (!spec.expectedAccountId || !spec.stripeSecretKey) {
      return { status: 'STALE_RECONCILE_REQUIRED', intentKey: spec.intentKey }
    }
    const stripe = await spec.stripeClient()
    const evidence = await resolveAndPersistEvidence(db, stripe, {
      intentKey: spec.intentKey,
      paymentIntentId: spec.paymentIntentId,
      storedStripeRefundId: current.stripeRefundId ?? null,
      expectedAmountMinorUnits: spec.amountMinorUnits,
      expectedCurrency: spec.currency,
      expectedAccountId: spec.expectedAccountId,
      stripeSecretKey: spec.stripeSecretKey,
    })

    if (evidence.outcome === 'CORRELATED') {
      // Requirement 4 (review): pass the ORIGINAL Stripe refund object -- the
      // resolver already validated PI id, amount, currency, and metadata --
      // so recordDispatchOutcome validates what Stripe actually returned.
      // Requirement 5: use the dedicated evidence transition, which
      // supports RETURNED/UNKNOWN_OUTCOME and does not require IN_FLIGHT.
      const transition = await applyEvidenceTransition(db, {
        intentKey: spec.intentKey,
        workerId: claim.workerId,
        epoch: Number(current.dispatchEpoch ?? 0),
        originalRefundObject: evidence.originalRefundObject,
        paymentIntentId: spec.paymentIntentId,
        expectedAmountMinorUnits: spec.amountMinorUnits,
        expectedCurrency: spec.currency,
      })
      // F8: only report resolution when the transition actually succeeded.
      if (transition.status === 'EVIDENCE_TRANSITION_REJECTED') {
        return { status: 'STALE_RECONCILE_REQUIRED', intentKey: spec.intentKey }
      }
      return { status: 'STALE_EVIDENCE_RESOLVED', intentKey: spec.intentKey, evidenceOutcome: `CORRELATED:${evidence.refundStatus}` }
    }

    if (evidence.outcome === 'NO_MATCHING_REFUND') {
      // Complete pagination with no correlated refund -- mark ABANDONED.
      const transition = await applyEvidenceTransition(db, {
        intentKey: spec.intentKey,
        workerId: claim.workerId,
        epoch: Number(current.dispatchEpoch ?? 0),
        noMatchingRefund: true,
        reason: 'no_matching_refund_post_window',
      })
      // F8: only report resolution when the transition actually succeeded.
      if (transition.status === 'EVIDENCE_TRANSITION_REJECTED') {
        return { status: 'STALE_RECONCILE_REQUIRED', intentKey: spec.intentKey }
      }
      return { status: 'STALE_EVIDENCE_RESOLVED', intentKey: spec.intentKey, evidenceOutcome: 'NO_MATCHING_REFUND' }
    }

    // UNRESOLVABLE -- leave UNKNOWN_OUTCOME, capacity remains reduced.
    return { status: 'STALE_RECONCILE_REQUIRED', intentKey: spec.intentKey }
  }

  // ── tx-1.5: leased, fenced dispatch marker commits before the request ─────
  const marker = await markDispatchAttempt(db, {
    intentKey: spec.intentKey,
    workerId: claim.workerId,
  })

  // ── Phase 2: bounded Stripe dispatch outside any transaction ──────────────
  let refund: any = null
  let dispatchError: any = null
  const stripe = await spec.stripeClient()
  try {
    refund = await dispatchStripeRefund(stripe, {
      paymentIntentId: spec.paymentIntentId,
      amountMinorUnits: spec.amountMinorUnits,
      idempotencyKey: marker.idempotencyKey,
      intentKey: spec.intentKey,
      issuerKind: spec.issuerKind,
      metadata: spec.metadata,
      reason: spec.reason,
    })
  } catch (err) {
    dispatchError = err
  }

  // ── Phase 3: epoch-fenced outcome recording (+ issuer evidence write) ──────
  const classification = classifyDispatchOutcome({
    refund,
    error: dispatchError,
    transportObservable: spec.transportObservable,
  })
  const recorded = await recordDispatchOutcome(db, {
    intentKey: spec.intentKey,
    workerId: claim.workerId,
    epoch: marker.epoch,
    classification,
    evidenceWriter: spec.evidenceWriter,
  })
  switch (recorded.status) {
    case 'RECORDED': return { status: 'RECORDED', intentKey: spec.intentKey, refund }
    case 'DISPATCHED': return { status: 'DISPATCHED', intentKey: spec.intentKey, refund }
    case 'REJECTED_DEFINITIVE': return { status: 'REJECTED_DEFINITIVE', intentKey: spec.intentKey, refund }
    case 'ABANDONED': return { status: 'ABANDONED', intentKey: spec.intentKey }
    case 'FENCED_OUT':
    case 'UNKNOWN_OUTCOME':
    default: return { status: 'UNKNOWN_OUTCOME', intentKey: spec.intentKey }
  }
}
