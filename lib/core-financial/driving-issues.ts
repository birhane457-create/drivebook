import { admitFinancialOperation, type AdmissionResult } from './admission'
import { computeDrivingCompensationSpec, buildStripeProcessorScope } from '@/lib/driving-financial/refund-policy'
import { classifyAnchorAdmissionMode } from './anchor-classification'

/**
 * Driving Marketplace issuer adapter: maps each legacy refund issuer onto the
 * core admission contract. All call sites gate on CRIT2_CORE_REFUNDS_ENABLED;
 * when the flag is off, legacy behaviour is untouched and no core rows are
 * written. Worker execution is separately gated by CRIT2_WORKER_ENABLED, so no
 * live processor dispatch or issuer cutover is implied by this module.
 */
export type DrivingRefundIssueSpec = {
  originatingOperationType:
    | 'booking_cancellation'
    | 'cancellation_approval'
    | 'admin_transaction_refund'
    | 'expired_payment'
    | 'checkout_rejection'
  originatingOperationId: string
  callerScope: 'admin_route' | 'public_route' | 'webhook_service'
  actorType: 'USER' | 'ADMIN' | 'SYSTEM' | 'SERVICE'
  actorId: string
  tenantBusinessId: string
  paymentIntentId: string
  chargeReferenceId?: string | null
  capturedMajorUnits: number | string
  currency?: string
  currencyExponent?: number
  refundMajorUnits: number | string
  originalTransactionId?: string | null
  bookingId?: string | null
  walletFundingAvailableMinorUnits?: bigint | null
  reason?: string | null
  idempotencyKey: string
  /**
   * When true, this PaymentIntent has pre-existing Stripe refund objects or
   * legacy Transaction REFUND rows that require a G5 reconciliation pass
   * before the first admission can succeed. When false (the default), the
   * anchor is created as NEW_NO_LEGACY (historyStatus = CONFIRMED immediately).
   */
  isLegacyPaymentIntent?: boolean
}

export function coreRefundsEnabled(): boolean {
  return process.env.CRIT2_CORE_REFUNDS_ENABLED === 'true'
}

export async function issueDrivingRefundOperation(db: any, spec: DrivingRefundIssueSpec): Promise<{ enabled: false } | { enabled: true; result: AdmissionResult }> {
  if (!coreRefundsEnabled()) return { enabled: false }

  const exponent = spec.currencyExponent ?? 2
  const capturedMinor = BigInt(Math.round(Number(spec.capturedMajorUnits) * 10 ** exponent))
  const refundMinor = BigInt(Math.round(Number(spec.refundMajorUnits) * 10 ** exponent))
  const scope = buildStripeProcessorScope({})
  const captureRefId = spec.chargeReferenceId ?? `charge-for-${spec.paymentIntentId}`

  // U-2 resolution: determine the anchor admission mode from local evidence so
  // new anchors are not unnecessarily blocked by the G5 legacy-reconciliation gate.
  const anchorMode = spec.isLegacyPaymentIntent !== undefined
    ? (spec.isLegacyPaymentIntent ? 'LEGACY_IMPORT' as const : 'NEW_NO_LEGACY' as const)
    : await classifyAnchorAdmissionMode(db, {
        processorScopeKey: scope.processorScopeKey,
        paymentReferenceType: 'payment_intent',
        paymentReferenceId: spec.paymentIntentId,
        bookingId: spec.bookingId ?? null,
      })

  const result = await admitFinancialOperation(db, {
    sourceDomain: 'driving_marketplace',
    tenantBusinessId: spec.tenantBusinessId,
    originatingOperationType: spec.originatingOperationType,
    originatingOperationId: spec.originatingOperationId,
    callerScope: spec.callerScope,
    idempotencyKey: spec.idempotencyKey,
    actorType: spec.actorType,
    actorId: spec.actorId,
    kind: 'refund',
    amountMinorUnits: refundMinor,
    currency: spec.currency ?? 'AUD',
    currencyExponent: exponent,
    reason: spec.reason ?? null,
    anchor: {
      processorScopeKey: scope.processorScopeKey,
      processor: scope.processor,
      platformAccount: scope.platformAccount,
      connectedAccount: scope.connectedAccount,
      environment: scope.environment,
      adapterId: scope.adapterId,
      adapterVersion: scope.adapterVersion,
      paymentReferenceType: 'payment_intent',
      paymentReferenceId: spec.paymentIntentId,
      currency: spec.currency ?? 'AUD',
      currencyExponent: exponent,
      admissionMode: anchorMode,
    },
    captures: [
      {
        processorCaptureReferenceType: 'charge',
        processorCaptureReferenceId: captureRefId,
        amountMinorUnits: capturedMinor,
        currency: spec.currency ?? 'AUD',
      },
    ],
    fundingAllocations: [
      {
        captureReferenceId: captureRefId,
        sourceDomain: 'driving_marketplace',
        tenantBusinessId: spec.tenantBusinessId,
        fundingSourceType: 'marketplace_original_payment',
        fundingSourceReference: spec.originalTransactionId ?? spec.paymentIntentId,
        allocatedMinorUnits: capturedMinor,
      },
    ],
    compensation: computeDrivingCompensationSpec({
      paymentIntentId: spec.paymentIntentId,
      refundMinorUnits: refundMinor,
      walletFundingAvailableMinorUnits: spec.walletFundingAvailableMinorUnits ?? null,
    }),
    verticalAllocationRefs: spec.bookingId ? [{ bookingId: spec.bookingId }] : [],
    intentLink: {
      intentKey: spec.idempotencyKey,
      issuerKind: spec.originatingOperationType,
      bookingId: spec.bookingId ?? null,
      originalTransactionId: spec.originalTransactionId ?? null,
    },
  })

  return { enabled: true, result }
}
