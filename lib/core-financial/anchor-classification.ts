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

  // 2. Legacy refund evidence tied to this PaymentIntent:
  //    a) Transaction REFUND rows referencing this PI;
  //    b) Booking.stripeRefundId set on the booking carrying this PI;
  //    c) ExternalProcessorOutcome observations whose metadata names this PI.
  const [legacyRefundRow, legacyBookingMarker, externalOutcomeRow] = await Promise.all([
    (db as any).transaction.findFirst({
      where: {
        OR: [
          { stripePaymentIntentId: piId },
          { metadata: { path: ['stripePaymentIntentId'], equals: piId } },
        ],
        type: 'REFUND',
      },
      select: { id: true, createdAt: true },
    }).catch(() => null),

    input.bookingId
      ? (db as any).booking.findUnique({
          where: { id: input.bookingId },
          select: { stripeRefundId: true, paymentIntentId: true, createdAt: true },
        })
            .then((b: any) => (b?.stripeRefundId && b.paymentIntentId === piId ? b : null))
            .catch(() => null)
      : (db as any).booking.findFirst({
          where: { paymentIntentId: piId },
          select: { stripeRefundId: true, paymentIntentId: true, createdAt: true },
        })
            .then((b: any) => (b?.stripeRefundId ? b : null))
            .catch(() => null),

    db.externalProcessorOutcome.findFirst({
      where: { metadata: { path: ['paymentIntentId'], equals: piId } } as any,
      select: { id: true },
    }).catch(() => null),
  ])

  if (legacyRefundRow || legacyBookingMarker || externalOutcomeRow) {
    return 'LEGACY_IMPORT'
  }

  // 3. Provenance: establish the earliest local reference timestamp for this PI.
  //    A Transaction row carrying the PI (any type) and/or the Booking carrying
  //    it. NEW_NO_LEGACY requires at least one reference created on or after
  //    the core-contract epoch. No reference, or a pre-epoch reference, means
  //    the PI's creation provenance cannot be affirmed — classify conservatively.
  const [piTransaction, piBooking] = await Promise.all([
    (db as any).transaction.findFirst({
      where: { stripePaymentIntentId: piId },
      select: { createdAt: true },
      orderBy: { createdAt: 'asc' as const },
    }).catch(() => null),

    input.bookingId
      ? (db as any).booking.findUnique({
          where: { id: input.bookingId },
          select: { createdAt: true, paymentIntentId: true },
        })
            .then((b: any) => (b && b.paymentIntentId === piId ? b : null))
            .catch(() => null)
      : (db as any).booking.findFirst({
          where: { paymentIntentId: piId },
          select: { createdAt: true, paymentIntentId: true },
          orderBy: { createdAt: 'asc' as const },
        }).catch(() => null),
  ])

  const referenceDates: Date[] = []
  if (piTransaction?.createdAt) referenceDates.push(new Date(piTransaction.createdAt))
  if (piBooking?.createdAt) referenceDates.push(new Date(piBooking.createdAt))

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

  // 4. Affirmative provenance established: the PI's local reference was created
  //    on or after the contract epoch and no legacy refund evidence exists.
  return 'NEW_NO_LEGACY'
}
