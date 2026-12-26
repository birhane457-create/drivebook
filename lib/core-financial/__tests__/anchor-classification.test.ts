/**
 * Third-stage U-2 verification: anchor provenance classification unit tests.
 * Updated in fourth stage to cover the BOOKING_PAYMENT-only provenance rule,
 * the booking-only-insufficient case, and the evidence-race detection path.
 * Updated in remediation stage to cover: legacy admin REFUND row resolution
 * via originalTransactionId, fail-closed DB error behaviour, and correct
 * booking ID extraction in the recheck.
 */
import { describe, expect, it } from 'vitest'
import {
  classifyAnchorAdmissionMode,
  hasLegacyRefundEvidenceForPaymentIntent,
  CORE_FINANCIAL_CONTRACT_EPOCH_MS,
} from '../anchor-classification'

const POST_EPOCH = new Date(CORE_FINANCIAL_CONTRACT_EPOCH_MS + 60_000)
const PRE_EPOCH = new Date(CORE_FINANCIAL_CONTRACT_EPOCH_MS - 86_400_000)

function dbWith(fixtures: {
  anchor?: any
  refundRow?: any
  legacyAdminRefundRow?: any   // REFUND row keyed by originalTransactionId (admin-route pattern)
  bookingRow?: any
  piPaymentTransaction?: any
  externalOutcome?: any
  refundSyncedEntry?: any      // LedgerEntry REFUND_SYNCED with metadata.piId (charge.refunded webhook)
  failTransactionQuery?: boolean
}) {
  return {
    financialAnchor: {
      async findUnique() { return fixtures.anchor ?? null },
    },
    transaction: {
      async findFirst({ where }: any) {
        if (fixtures.failTransactionQuery) throw new Error('simulated DB error')
        if (where?.type === 'REFUND') {
          // Direct REFUND row (stripePaymentIntentId path)
          if (fixtures.refundRow) return fixtures.refundRow
          // Legacy admin REFUND row (originalTransactionId path)
          if (where?.metadata?.path?.includes('originalTransactionId') && fixtures.legacyAdminRefundRow) {
            return fixtures.legacyAdminRefundRow
          }
          return null
        }
        if (where?.type === 'BOOKING_PAYMENT') return fixtures.piPaymentTransaction ?? null
        return null
      },
    },
    booking: {
      async findUnique() { return fixtures.bookingRow ?? null },
      async findFirst() { return fixtures.bookingRow ?? null },
    },
    externalProcessorOutcome: {
      async findFirst() { return fixtures.externalOutcome ?? null },
    },
    ledgerEntry: {
      async findFirst() { return fixtures.refundSyncedEntry ?? null },
    },
  }
}

describe('anchor provenance classification', () => {
  it('returns EXISTING_CONFIRMED for an anchor already CONFIRMED', async () => {
    const r = await classifyAnchorAdmissionMode(dbWith({ anchor: { historyStatus: 'CONFIRMED' } }), {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_1',
    })
    expect(r).toBe('EXISTING_CONFIRMED')
  })

  it('returns LEGACY_IMPORT for an existing anchor that is not CONFIRMED', async () => {
    const r = await classifyAnchorAdmissionMode(dbWith({ anchor: { historyStatus: 'UNRECONCILED' } }), {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_1',
    })
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a post-epoch BOOKING_PAYMENT-confirmed PI with no legacy evidence as NEW_NO_LEGACY', async () => {
    const r = await classifyAnchorAdmissionMode(
      dbWith({ piPaymentTransaction: { createdAt: POST_EPOCH } }),
      { processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_new' },
    )
    expect(r).toBe('NEW_NO_LEGACY')
  })

  it('classifies a pre-epoch BOOKING_PAYMENT-confirmed PI as LEGACY_IMPORT even with zero refund rows', async () => {
    // Decisive: an older PaymentIntent confirmed before the epoch is legacy
    // regardless of whether it has ever been refunded.
    const r = await classifyAnchorAdmissionMode(
      dbWith({ piPaymentTransaction: { createdAt: PRE_EPOCH } }),
      { processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_old' },
    )
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a PI with no BOOKING_PAYMENT record at all as LEGACY_IMPORT', async () => {
    // A PI first locally referenced only via a Booking row (no payment
    // confirmation record) has insufficient provenance for NEW_NO_LEGACY.
    const r = await classifyAnchorAdmissionMode(
      dbWith({ bookingRow: { paymentIntentId: 'pi_bk', stripeRefundId: null, createdAt: POST_EPOCH } }),
      { processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_bk' },
    )
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a PI with no local reference at all as LEGACY_IMPORT (unknown provenance)', async () => {
    const r = await classifyAnchorAdmissionMode(dbWith({}), {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_ghost',
    })
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a PI with legacy refund-row evidence as LEGACY_IMPORT regardless of reference dates', async () => {
    const r = await classifyAnchorAdmissionMode(
      dbWith({ refundRow: { id: 'ref' }, piPaymentTransaction: { createdAt: POST_EPOCH } }),
      { processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_ref' },
    )
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a PI with a LedgerEntry REFUND_SYNCED naming it as LEGACY_IMPORT (charge.refunded webhook)', async () => {
    // handleChargeRefunded() writes a LedgerEntry REFUND_SYNCED with metadata.piId.
    // It does not create an ExternalProcessorOutcome. The classifier must detect
    // this entry as legacy refund evidence.
    const r = await classifyAnchorAdmissionMode(
      dbWith({ refundSyncedEntry: { id: 'ledger-1' }, piPaymentTransaction: { createdAt: POST_EPOCH } }),
      { processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_webhook' },
    )
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('when only Booking reference is pre-epoch and BOOKING_PAYMENT is post-epoch, BOOKING_PAYMENT date governs', async () => {
    // The classifier uses only the BOOKING_PAYMENT record for provenance.
    // A pre-epoch Booking is not counted in the date determination.
    const r = await classifyAnchorAdmissionMode(
      dbWith({
        piPaymentTransaction: { createdAt: POST_EPOCH },
        // bookingRow has a stripeRefundId = null so it carries no refund evidence.
        // Its createdAt is pre-epoch but that is not counted in provenance.
        bookingRow: { paymentIntentId: 'pi_bk2', stripeRefundId: null, createdAt: new Date(CORE_FINANCIAL_CONTRACT_EPOCH_MS - 1_000) },
      }),
      { processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_bk2' },
    )
    // Post-epoch BOOKING_PAYMENT confirms the PI.
    expect(r).toBe('NEW_NO_LEGACY')
  })
})

describe('legacy refund evidence recheck (evidence-race detection)', () => {
  const baseDb = dbWith({})

  it('returns false when no refund evidence exists', async () => {
    const r = await hasLegacyRefundEvidenceForPaymentIntent(baseDb, { paymentReferenceId: 'pi_clean' })
    expect(r).toBe(false)
  })

  it('returns true when a REFUND transaction exists for the PI', async () => {
    const db = dbWith({ refundRow: { id: 'ref' } })
    const r = await hasLegacyRefundEvidenceForPaymentIntent(db, { paymentReferenceId: 'pi_1' })
    expect(r).toBe(true)
  })

  it('returns true when a Booking carries a stripeRefundId for the PI', async () => {
    const db = dbWith({ bookingRow: { stripeRefundId: 're_1', paymentIntentId: 'pi_1' } })
    const r = await hasLegacyRefundEvidenceForPaymentIntent(db, { paymentReferenceId: 'pi_1', bookingId: 'booking-1' })
    expect(r).toBe(true)
  })

  it('returns false when a Booking exists but its stripeRefundId is null', async () => {
    const db = dbWith({ bookingRow: { stripeRefundId: null, paymentIntentId: 'pi_1' } })
    const r = await hasLegacyRefundEvidenceForPaymentIntent(db, { paymentReferenceId: 'pi_1', bookingId: 'booking-1' })
    expect(r).toBe(false)
  })

  it('returns true when a legacy admin REFUND row references the parent BOOKING_PAYMENT Transaction by originalTransactionId', async () => {
    // The admin refund route creates REFUND Transactions keyed by
    // originalTransactionId in metadata but does NOT stamp stripePaymentIntentId.
    // The recheck must resolve: PI → parent BOOKING_PAYMENT Transaction id →
    // child REFUND Transaction (keyed by originalTransactionId).
    const db = dbWith({
      piPaymentTransaction: { id: 'txn-parent', createdAt: POST_EPOCH },
      legacyAdminRefundRow: { id: 'ref-legacy' },
    })
    const r = await hasLegacyRefundEvidenceForPaymentIntent(db, { paymentReferenceId: 'pi_legacy_admin' })
    expect(r).toBe(true)
  })

  it('returns true when a LedgerEntry REFUND_SYNCED row names the PI via metadata.piId (charge.refunded webhook)', async () => {
    // handleChargeRefunded() writes a LedgerEntry with type REFUND_SYNCED and
    // metadata { piId: piId, ... }. It does NOT create an ExternalProcessorOutcome
    // and does NOT set Booking.stripeRefundId. This is the correct evidence path.
    const db = dbWith({ refundSyncedEntry: { id: 'ledger-1' } })
    const r = await hasLegacyRefundEvidenceForPaymentIntent(db, { paymentReferenceId: 'pi_webhook' })
    expect(r).toBe(true)
  })

  it('propagates a database error rather than returning false (fail-closed)', async () => {
    // A query failure must never be treated as absence of evidence.
    const db = dbWith({ failTransactionQuery: true })
    await expect(
      hasLegacyRefundEvidenceForPaymentIntent(db, { paymentReferenceId: 'pi_error' }),
    ).rejects.toThrow('simulated DB error')
  })
})
