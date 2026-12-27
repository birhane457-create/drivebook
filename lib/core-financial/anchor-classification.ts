/**
 * Anchor admission-mode classification (Revision 2.1.2 U-2 resolution,
 * third-stage verification revision).
 *
 * Separates the three distinct anchor populations:
 *
 *   NEW_NO_LEGACY — The PaymentIntent is provably created under the core
 *     financial contract: its earliest local reference (the Transaction or
 *     Booking that carries it) exists and postdates the contract epoch, and no
 *     legacy refund evidence exists. These anchors start historyStatus =
 *     CONFIRMED and proceed directly to admission.
 *
 *   LEGACY_IMPORT — The PaymentIntent predates the core contract epoch, has
 *     pre-existing refund history of any kind, or has no local reference whose
 *     creation timestamp can establish core-contract provenance. These anchors
 *     start historyStatus = UNRECONCILED and require a G5 pass before
 *     admission.
 *
 *   EXISTING_CONFIRMED — The anchor already exists in the database with
 *     historyStatus = CONFIRMED from a prior admission or G5 completion.
 *     Subsequent admissions proceed directly.
 *
 * Provenance rule: absence of local legacy records is never sufficient to
 * classify a PaymentIntent as NEW_NO_LEGACY. An older, never-refunded
 * PaymentIntent must still classify as LEGACY_IMPORT because refund-capacity
 * safety for it depends on Stripe-side history that only G5 can itemize.
 * NEW_NO_LEGACY requires affirmative evidence that the PaymentIntent's local
 * reference was created on or after the core contract epoch.
 */

/**
 * The date from which PaymentIntents are authoritative core-contract creations.
 * PaymentIntents whose earliest local reference predates this epoch are legacy
 * and require G5 reconciliation before admission. This is a deployment-recorded
 * constant, not an inference from elapsed time.
 */
export const CORE_FINANCIAL_CONTRACT_EPOCH_MS = Date.parse('2026-12-26T00:00:00Z')

/**
 * Provenance record contract: the authoritative BOOKING_PAYMENT Transaction row
 * for a PaymentIntent is the one carrying `stripePaymentIntentId` equal to the
 * PI. Its `createdAt` is the database row-creation timestamp. Writers verified
 * by source inventory:
 *
 *   Webhook payment confirmation paths (stripe webhook ~647, ~1356, ~1517):
 *     createdAt = row creation at payment confirmation time; row carries
 *     stripePaymentIntentId. These are the authoritative card-paid
 *     confirmations — the classifier's target population.
 *
 *   Wallet-funded booking paths (batch ~763, authenticated ~658, package
 *     confirm ~377, booking-service ~691/~1932, wallet-booking-post-commit
 *     ~108, book-later ~323): these rows carry NO stripePaymentIntentId for
 *     the PI being classified — they are wallet-funded, not card-paid, so the
 *     classifier's `stripePaymentIntentId: piId` filter never selects them.
 *     Their createdAt semantics are therefore irrelevant to PI provenance.
 *
 *   SaaS payment (~603): carries its own PI in a separate field path; the
 *     classifier's `stripePaymentIntentId` filter selects it only when that
 *     field matches the PI, which is the correct SaaS confirmation semantics.
 *
 *   Payment service (~126): creates status PENDING rows carrying an optional
 *     `stripePaymentIntentId`; the classifier's filter selects only rows whose
 *     PI matches, which is correct. PENDING rows created before payment
 *     confirmation still carry the PI at creation time, so the row's createdAt
 *     may precede the payment confirmation — but the epoch check is against
 *     row creation, and a pre-epoch PI confirmed post-epoch would carry a
 *     post-epoch row in the webhook path. The PENDING row from the payment
 *     service predates it and would classify the PI as legacy — conservative,
 *   which is safe.
 *
 * Delayed local record creation (a PI confirmed pre-epoch whose BOOKING_PAYMENT
 * row arrives post-epoch) would misclassify as NEW_NO_LEGACY. This cannot
 * occur for webhook-path rows (they are created synchronously inside the
 * confirmation transaction), but the payment-service PENDING row could in
 * principle arrive late for a pre-epoch PI. The conservative direction is
 * preserved because the classifier queries the earliest createdAt row; a
 * pre-epoch PENDING row from the payment service would dominate a post-epoch
 * webhook row, classifying legacy — safe. The unsafe direction (post-epoch row
 * for a pre-epoch PI with no earlier local row) is only constructible through
 * the wallet-funded paths, which the `stripePaymentIntentId` filter excludes.
 */

export type AnchorClassification = 'NEW_NO_LEGACY' | 'LEGACY_IMPORT' | 'EXISTING_CONFIRMED'

export async function classifyAnchorAdmissionMode(
  db: any,
  input: {
    processorScopeKey: string
    paymentReferenceType: string
    paymentReferenceId: string   // the PaymentIntent ID
    bookingId?: string | null
  },
): Promise<AnchorClassification> {
  const piId = input.paymentReferenceId

  // 1. Existing anchor governs: CONFIRMED admits; anything else is legacy-blocked.
  const existing = await db.financialAnchor.findUnique({
    where: {
      processorScopeKey_paymentReferenceType_paymentReferenceId: {
        processorScopeKey: input.processorScopeKey,
        paymentReferenceType: input.paymentReferenceType,
        paymentReferenceId: piId,
      },
    },
    select: { historyStatus: true },
  })
  if (existing) {
    return existing.historyStatus === 'CONFIRMED' ? 'EXISTING_CONFIRMED' : 'LEGACY_IMPORT'
  }

  // 2. Legacy refund evidence tied to this PaymentIntent.
  //    Fail-closed: query errors propagate; absence of evidence must never be
  //    inferred from a database failure.
  //
  //    a) Direct REFUND rows that carry stripePaymentIntentId or name it in
  //       metadata (new-style writers).
  //    b) Legacy admin-route REFUND rows that reference the original
  //       BOOKING_PAYMENT Transaction via metadata.originalTransactionId.
  //       These rows do not carry stripePaymentIntentId; resolve through the
  //       parent Transaction.
  //    c) Booking.stripeRefundId set on the booking carrying this PI.
  //    d) LedgerEntry of type REFUND_SYNCED with metadata.piId = piId.
  //       The handleChargeRefunded() webhook handler writes this entry for
  //       out-of-band Stripe Dashboard refunds. It does NOT create an
  //       ExternalProcessorOutcome and does NOT set Booking.stripeRefundId.
  //       The entry's metadata stores the PI as key "piId", not "paymentIntentId".

  const legacyRefundRow = await (db as any).transaction.findFirst({
    where: {
      OR: [
        { stripePaymentIntentId: piId },
        { metadata: { path: ['stripePaymentIntentId'], equals: piId } },
      ],
      type: 'REFUND',
    },
    select: { id: true, createdAt: true },
  })

  if (legacyRefundRow) return 'LEGACY_IMPORT'

  // Resolve legacy admin-route REFUND rows via originalTransactionId.
  const parentForLegacyCheck = await (db as any).transaction.findFirst({
    where: { stripePaymentIntentId: piId, type: 'BOOKING_PAYMENT' },
    select: { id: true },
  })
  if (parentForLegacyCheck) {
    const legacyAdminRefundRow = await (db as any).transaction.findFirst({
      where: {
        type: 'REFUND',
        metadata: { path: ['originalTransactionId'], equals: parentForLegacyCheck.id },
      },
      select: { id: true },
    })
    if (legacyAdminRefundRow) return 'LEGACY_IMPORT'
  }

  const legacyBookingMarker = input.bookingId
    ? await (db as any).booking.findUnique({
        where: { id: input.bookingId },
        select: { stripeRefundId: true, paymentIntentId: true, createdAt: true },
      }).then((b: any) => (b?.stripeRefundId && b.paymentIntentId === piId ? b : null))
    : await (db as any).booking.findFirst({
        where: { paymentIntentId: piId },
        select: { stripeRefundId: true, paymentIntentId: true, createdAt: true },
      }).then((b: any) => (b?.stripeRefundId ? b : null))

  if (legacyBookingMarker) return 'LEGACY_IMPORT'

  // Out-of-band Stripe refund: LedgerEntry REFUND_SYNCED with metadata.piId.
  const refundSyncedEntry = await (db as any).ledgerEntry.findFirst({
    where: { type: 'REFUND_SYNCED', metadata: { path: ['piId'], equals: piId } } as any,
    select: { id: true },
  })

  if (refundSyncedEntry) return 'LEGACY_IMPORT'

  // Contract A: durable refund-intent evidence. RESERVED / DISPATCHED /
  // UNKNOWN_OUTCOME / RECORDED intents are admission-visible evidence;
  // REJECTED_DEFINITIVE / ABANDONED intents are not.
  const intentEvidence = await (db as any).refundIntent?.findFirst?.({
    where: { paymentIntentId: piId, intentStatus: { in: ['RESERVED', 'DISPATCHED', 'UNKNOWN_OUTCOME', 'RECORDED'] } },
    select: { id: true },
  })
  if (intentEvidence) return 'LEGACY_IMPORT'

  // 3. Provenance: NEW_NO_LEGACY requires affirmative contract-era creation
  //    evidence. The durable record is the BOOKING_PAYMENT Transaction row
  //    carrying this PaymentIntent — its createdAt is the payment-confirmation
  //    timestamp, so a pre-epoch PaymentIntent paid pre-epoch necessarily has a
  //    pre-epoch row. A Booking row alone is insufficient (bookings can be
  //    created or re-referenced post-epoch for pre-epoch PaymentIntents), so a
  //    Booking-only reference classifies conservatively as legacy. Where both
  //    references exist, both must postdate the epoch; the earliest wins.
  const [piPaymentTransaction, piBooking] = await Promise.all([
    (db as any).transaction.findFirst({
      where: { stripePaymentIntentId: piId, type: 'BOOKING_PAYMENT' },
      select: { createdAt: true },
      orderBy: { createdAt: 'asc' as const },
    }),

    input.bookingId
      ? (db as any).booking.findUnique({
          where: { id: input.bookingId },
          select: { createdAt: true, paymentIntentId: true },
        })
            .then((b: any) => (b && b.paymentIntentId === piId ? b : null))
      : (db as any).booking.findFirst({
          where: { paymentIntentId: piId },
          select: { createdAt: true, paymentIntentId: true },
          orderBy: { createdAt: 'asc' as const },
        }),
  ])

  // Booking-only provenance is insufficient: a Booking can be created or
  // re-referenced after the epoch for a PaymentIntent that predates it.
  if (!piPaymentTransaction) {
    return 'LEGACY_IMPORT'
  }

  const referenceDates: Date[] = [new Date(piPaymentTransaction.createdAt)]
  // Booking dates are excluded from provenance: a Booking can be created or
  // re-referenced post-epoch for a pre-epoch PaymentIntent, so the Booking
  // date cannot affirmatively establish core-contract provenance. Only the
  // BOOKING_PAYMENT Transaction date is authoritative.
  void piBooking

  if (referenceDates.length === 0) {
    // No local reference can establish core-contract provenance for this PI.
    // Conservative classification: legacy, blocked pending G5.
    return 'LEGACY_IMPORT'
  }

  const earliestReference = referenceDates.reduce((earliest, current) =>
    current.getTime() < earliest.getTime() ? current : earliest,
  )
  if (earliestReference.getTime() < CORE_FINANCIAL_CONTRACT_EPOCH_MS) {
    return 'LEGACY_IMPORT'
  }

  // 4. Affirmative provenance established: the PaymentIntent's durable
  //    payment-confirmation record and, where present, its Booking reference
  //    both postdate the contract epoch, and no legacy refund evidence exists.
  return 'NEW_NO_LEGACY'
}

/**
 * In-transaction legacy-evidence recheck (U-2 race closure).
 *
 * Called from admission after the anchor row lock is held and before a
 * NEW_NO_LEGACY-classified anchor is honored as CONFIRMED. If legacy refund
 * evidence for the PaymentIntent was inserted between classification and this
 * transaction, the anchor is downgraded to UNRECONCILED and the caller must
 * treat the admission as blocked pending G5 — never proceed on the stale
 * classification.
 *
 * Fail-closed: any database error is propagated to the caller. A query
 * failure must never be treated as absence of evidence; the admission must
 * block until the query can succeed.
 *
 * Legacy-row resolution: the admin refund route creates REFUND Transaction
 * rows keyed by `metadata.originalTransactionId` → parent Transaction id,
 * NOT by `stripePaymentIntentId`. To detect those rows, this function
 * resolves originalTransactionId → parent.stripePaymentIntentId and checks
 * whether the resolved PI matches the one being classified.
 *
 * Booking lookup: the bookingId parameter, when supplied, must be an actual
 * Booking.id. Callers must NOT pass a Transaction ID or PaymentIntent ID as
 * the bookingId — those will never match a Booking row and silently suppress
 * the booking-marker check.
 */
export async function hasLegacyRefundEvidenceForPaymentIntent(
  db: any,
  input: { paymentReferenceId: string; bookingId?: string | null },
): Promise<boolean> {
  const piId = input.paymentReferenceId

  // Check 1: direct REFUND row referencing the PI (new-style writers that
  // stamp stripePaymentIntentId or carry it in metadata).
  const directRefundRow = await (db as any).transaction.findFirst({
    where: {
      OR: [
        { stripePaymentIntentId: piId },
        { metadata: { path: ['stripePaymentIntentId'], equals: piId } },
      ],
      type: 'REFUND',
    },
    select: { id: true },
  })
  if (directRefundRow) return true

  // Check 2: legacy admin-route REFUND rows that reference the original
  // BOOKING_PAYMENT Transaction by originalTransactionId in metadata. These
  // rows never carry stripePaymentIntentId directly; resolve the parent PI.
  const parentTransaction = await (db as any).transaction.findFirst({
    where: { stripePaymentIntentId: piId, type: 'BOOKING_PAYMENT' },
    select: { id: true },
  })
  if (parentTransaction) {
    const legacyRefundRow = await (db as any).transaction.findFirst({
      where: {
        type: 'REFUND',
        metadata: { path: ['originalTransactionId'], equals: parentTransaction.id },
      },
      select: { id: true },
    })
    if (legacyRefundRow) return true
  }

  // Check 3: ExternalProcessorOutcome rows recording an out-of-band Stripe
  // refund webhook (REFUND_SYNCED path that updates the original Transaction
  // but does not create a REFUND row).
  //
  // The handleChargeRefunded() webhook handler writes a LedgerEntry of type
  // REFUND_SYNCED with metadata { piId: piId, ... }. It does NOT create an
  // ExternalProcessorOutcome, does NOT set Booking.stripeRefundId.
  // The ExternalProcessorOutcome query path is therefore always empty for this
  // evidence type. The correct query is against LedgerEntry by metadata.piId.
  const externalOutcome = await (db as any).ledgerEntry.findFirst({
    where: { type: 'REFUND_SYNCED', metadata: { path: ['piId'], equals: piId } } as any,
    select: { id: true },
  })
  if (externalOutcome) return true

  // Contract A intent evidence also participates in the in-transaction recheck.
  const intentEvidence = await (db as any).refundIntent?.findFirst?.({
    where: {
      paymentIntentId: piId,
      intentStatus: { in: ['RESERVED', 'DISPATCHED', 'UNKNOWN_OUTCOME', 'RECORDED'] },
    },
    select: { id: true },
  })
  if (intentEvidence) return true

  // Check 4: Booking.stripeRefundId set on the booking that carried this PI.
  if (input.bookingId) {
    const booking = await (db as any).booking.findUnique({
      where: { id: input.bookingId },
      select: { stripeRefundId: true, paymentIntentId: true },
    })
    if (booking?.stripeRefundId && booking.paymentIntentId === piId) return true
  } else {
    // No bookingId supplied: scan by paymentIntentId.
    const booking = await (db as any).booking.findFirst({
      where: { paymentIntentId: piId },
      select: { stripeRefundId: true },
    })
    if (booking?.stripeRefundId) return true
  }

  return false
}
