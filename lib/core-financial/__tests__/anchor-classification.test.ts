/**
 * Third-stage U-2 verification: anchor provenance classification unit tests.
 * Proves that absence of local legacy records cannot misclassify an older
 * PaymentIntent as NEW_NO_LEGACY, and that affirmative post-epoch provenance
 * is required for the CONFIRMED fast path.
 */
import { describe, expect, it } from 'vitest'
import {
  classifyAnchorAdmissionMode,
  CORE_FINANCIAL_CONTRACT_EPOCH_MS,
} from '../anchor-classification'

const POST_EPOCH = new Date(CORE_FINANCIAL_CONTRACT_EPOCH_MS + 60_000)
const PRE_EPOCH = new Date(CORE_FINANCIAL_CONTRACT_EPOCH_MS - 86_400_000)

function dbWith(fixtures: {
  anchor?: any
  refundRow?: any
  bookingRow?: any
  piTransaction?: any
  externalOutcome?: any
}) {
  return {
    financialAnchor: {
      async findUnique() { return fixtures.anchor ?? null },
    },
    transaction: {
      async findFirst({ where }: any) {
        if (where?.type === 'REFUND') return fixtures.refundRow ?? null
        return fixtures.piTransaction ?? null
      },
    },
    booking: {
      async findUnique() { return fixtures.bookingRow ?? null },
      async findFirst() { return fixtures.bookingRow ?? null },
    },
    externalProcessorOutcome: {
      async findFirst() { return fixtures.externalOutcome ?? null },
    },
  }
}

describe('anchor provenance classification', () => {
  it('returns EXISTING_CONFIRMED for an anchor already CONFIRMED', async () => {
    const db = dbWith({ anchor: { historyStatus: 'CONFIRMED' } })
    const r = await classifyAnchorAdmissionMode(db, {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_1',
    })
    expect(r).toBe('EXISTING_CONFIRMED')
  })

  it('returns LEGACY_IMPORT for an existing anchor that is not CONFIRMED', async () => {
    const db = dbWith({ anchor: { historyStatus: 'UNRECONCILED' } })
    const r = await classifyAnchorAdmissionMode(db, {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_1',
    })
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a post-epoch referenced PI with no legacy evidence as NEW_NO_LEGACY', async () => {
    const db = dbWith({ piTransaction: { createdAt: POST_EPOCH } })
    const r = await classifyAnchorAdmissionMode(db, {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_new',
    })
    expect(r).toBe('NEW_NO_LEGACY')
  })

  it('classifies a pre-epoch referenced PI as LEGACY_IMPORT even with zero refund rows', async () => {
    // The decisive third-stage check: an older, never-refunded PaymentIntent
    // must NOT slip through as NEW_NO_LEGACY.
    const db = dbWith({ piTransaction: { createdAt: PRE_EPOCH } })
    const r = await classifyAnchorAdmissionMode(db, {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_old',
    })
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a PI with no local reference at all as LEGACY_IMPORT (unknown provenance)', async () => {
    const db = dbWith({})
    const r = await classifyAnchorAdmissionMode(db, {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_ghost',
    })
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a PI with legacy refund-row evidence as LEGACY_IMPORT regardless of reference dates', async () => {
    const db = dbWith({ refundRow: { id: 'ref', createdAt: PRE_EPOCH }, piTransaction: { createdAt: POST_EPOCH } })
    const r = await classifyAnchorAdmissionMode(db, {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_ref',
    })
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('classifies a PI with an external-outcome observation naming it as LEGACY_IMPORT', async () => {
    const db = dbWith({ externalOutcome: { id: 'obs' }, piTransaction: { createdAt: POST_EPOCH } })
    const r = await classifyAnchorAdmissionMode(db, {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_obs',
    })
    expect(r).toBe('LEGACY_IMPORT')
  })

  it('uses the earliest reference date when Transaction and Booking dates differ', async () => {
    // Booking post-epoch but Transaction pre-epoch → earliest wins → legacy.
    const db = dbWith({
      piTransaction: { createdAt: PRE_EPOCH },
      bookingRow: { paymentIntentId: 'pi_mix', stripeRefundId: null, createdAt: POST_EPOCH },
    })
    const r = await classifyAnchorAdmissionMode(db, {
      processorScopeKey: 's', paymentReferenceType: 'payment_intent', paymentReferenceId: 'pi_mix',
    })
    expect(r).toBe('LEGACY_IMPORT')
  })
})
