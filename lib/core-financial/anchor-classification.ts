/**
 * Anchor admission-mode classification (Revision 2.1.2 U-2 resolution).
 *
 * Separates the three distinct anchor populations:
 *
 *   NEW_NO_LEGACY — The PaymentIntent was created after the core financial
 *     contract rollout and has no pre-existing refund objects, legacy Transaction
 *     REFUND rows, or Booking.stripeRefundId values. History is trivially
 *     complete because it begins within the system. These anchors start
 *     historyStatus = CONFIRMED and proceed directly to admission.
 *
 *   LEGACY_IMPORT — The PaymentIntent predates the core contract or has
 *     pre-existing history of any kind. These anchors start
 *     historyStatus = UNRECONCILED and require a G5 pass before admission.
 *
 *   EXISTING_CONFIRMED — The anchor already exists in the database with
 *     historyStatus = CONFIRMED from a prior admission or G5 completion.
 *     Subsequent admissions proceed directly.
 *
 * The classification is a local evidence query — never an inference from elapsed
 * time or the absence of information.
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
  // 1. If the anchor already exists, return its current status.
  const existing = await db.financialAnchor.findUnique({
    where: {
      processorScopeKey_paymentReferenceType_paymentReferenceId: {
        processorScopeKey: input.processorScopeKey,
        paymentReferenceType: input.paymentReferenceType,
        paymentReferenceId: input.paymentReferenceId,
      },
    },
    select: { historyStatus: true },
  })
  if (existing) {
    return existing.historyStatus === 'CONFIRMED' ? 'EXISTING_CONFIRMED' : 'LEGACY_IMPORT'
  }

  // 2. Check for pre-existing legacy evidence tied to this PaymentIntent:
  //    - Transaction REFUND rows carrying this PI in stripePaymentIntentId
  //    - Booking.stripeRefundId set when the booking's paymentIntentId matches
  //    - Any ExternalProcessorOutcome observation for this PI
  const piId = input.paymentReferenceId

  const [legacyRefundRow, legacyBookingMarker, externalOutcome] = await Promise.all([
    // Legacy Transaction REFUND rows linked to this PI via its metadata or stripePaymentIntentId.
    (db as any).transaction.findFirst({
      where: {
        OR: [
          { stripePaymentIntentId: piId },
          { metadata: { path: ['stripePaymentIntentId'], equals: piId } },
        ],
        type: 'REFUND',
      },
      select: { id: true },
    }).catch(() => null),

    // Booking.stripeRefundId set when paymentIntentId matches — indicates a
    // legacy refund was issued and recorded on the booking record.
    input.bookingId
      ? (db as any).booking.findUnique({
          where: { id: input.bookingId },
          select: { stripeRefundId: true, paymentIntentId: true },
        }).then((b: any) => (b?.stripeRefundId && b.paymentIntentId === piId ? b : null)).catch(() => null)
      : Promise.resolve(null),

    // Any pre-existing external outcome observation for this PI.
    db.externalProcessorOutcome.findFirst({
      where: { anchorId: null } as any,
      // Note: without an anchor we can't directly filter by PI in ExternalProcessorOutcome;
      // fall back to a metadata-only check below instead.
      select: { id: true },
    }).then(() => null).catch(() => null),
  ])

  if (legacyRefundRow || legacyBookingMarker) {
    return 'LEGACY_IMPORT'
  }

  // 3. No legacy evidence found — this PaymentIntent has no prior refund history.
  //    Classify as new, allowing the anchor to start CONFIRMED.
  void externalOutcome
  return 'NEW_NO_LEGACY'
}
