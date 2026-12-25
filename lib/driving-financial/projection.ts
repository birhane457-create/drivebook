/**
 * Driving Marketplace legacy refund projections (CRIT-2 F-02 Adapt).
 *
 * FinancialOperation is the authoritative refund history. These helpers write
 * only derived compatibility projections: a child REFUND Transaction row
 * linked by financialOperationId, the original payment's derived status using
 * the persisted vocabulary (SETTLED stays; REFUNDED only on exact equality;
 * excess flags INTEGRITY_ERROR without normalization), and the booking refund
 * marker as a latest-success display field.
 */

const REFUND_PROJECTION_TYPE = 'REFUND'
const ORIGINAL_PAYMENT_TYPE = 'BOOKING_PAYMENT'

function toMajorUnits(minorUnits: bigint, exponent: number): bigint {
  return minorUnits / BigInt(10 ** exponent)
}

export async function writeRefundProjectionRow(
  tx: any,
  input: {
    operationId: string
    sourceDomain: string
    tenantBusinessId: string
    originalTransactionId: string | null
    providerId: string
    bookingId: string | null
    amountMinorUnits: bigint
    currencyExponent: number
    reason: string | null
  },
): Promise<{ transactionId: string }> {
  const existing = await (tx as any).transaction.findFirst({
    where: { financialOperationId: input.operationId },
    select: { id: true },
  })
  if (existing) return { transactionId: existing.id }

  const created = await (tx as any).transaction.create({
    data: {
      bookingId: input.bookingId,
      providerId: input.providerId,
      type: REFUND_PROJECTION_TYPE,
      amount: toMajorUnits(input.amountMinorUnits, input.currencyExponent),
      platformFee: 0,
      providerPayout: 0,
      commissionRate: 0,
      status: 'COMPLETED',
      description: input.reason ?? 'Refund (core financial operation)',
      metadata: {
        financialOperationId: input.operationId,
        sourceDomain: input.sourceDomain,
        tenantBusinessId: input.tenantBusinessId,
        originalTransactionId: input.originalTransactionId,
      },
      financialOperationId: input.operationId,
    },
  })
  return { transactionId: created.id }
}

/**
 * Derives the original payment's persisted status from confirmed principal
 * refunds allocated to its own funding basis. Exact equality flips REFUNDED;
 * excess flags an integrity error and never normalizes.
 */
export async function deriveOriginalPaymentStatus(
  db: any,
  input: { originalTransactionId: string; currencyExponent: number },
): Promise<{ status: 'UNCHANGED' | 'REFUNDED' | 'INTEGRITY_ERROR'; allocatedMinorUnits: bigint; confirmedMinorUnits: bigint }> {
  const rows: any[] = await db.$queryRawUnsafe(
    `SELECT fa."id" AS allocation_id, fa."allocatedCapturedMinorUnits" AS allocated
       FROM "FinancialFundingAllocation" fa
       WHERE fa."fundingSourceType" = 'marketplace_original_payment'
         AND fa."fundingSourceReference" = $1`,
    input.originalTransactionId,
  )
  if (rows.length === 0) {
    return { status: 'UNCHANGED', allocatedMinorUnits: 0n, confirmedMinorUnits: 0n }
  }
  const ids = rows.map(r => `'${r.allocation_id}'`).join(',')
  const confirmedRows: any[] = await db.$queryRawUnsafe(
    `SELECT COALESCE(SUM(ra."principalMinorUnits"),0) AS confirmed
       FROM "FinancialRefundAllocation" ra
       WHERE ra."allocationOutcomeStatus" = 'CONFIRMED'
         AND ra."fundingAllocationId" IN (${ids})`,
  )
  const allocated = rows.reduce((s, r) => s + BigInt(r.allocated), 0n)
  const confirmed = BigInt(confirmedRows?.[0]?.confirmed ?? 0)

  if (confirmed > allocated) return { status: 'INTEGRITY_ERROR', allocatedMinorUnits: allocated, confirmedMinorUnits: confirmed }
  if (confirmed === allocated && allocated > 0n) return { status: 'REFUNDED', allocatedMinorUnits: allocated, confirmedMinorUnits: confirmed }
  return { status: 'UNCHANGED', allocatedMinorUnits: allocated, confirmedMinorUnits: confirmed }
}

export async function applyOriginalPaymentProjection(
  db: any,
  input: { originalTransactionId: string; currencyExponent: number },
): Promise<void> {
  const derivation = await deriveOriginalPaymentStatus(db, input)
  if (derivation.status === 'REFUNDED') {
    await db.transaction.updateMany({
      where: { id: input.originalTransactionId, type: ORIGINAL_PAYMENT_TYPE },
      data: { status: 'REFUNDED' },
    })
  } else if (derivation.status === 'INTEGRITY_ERROR') {
    await db.transaction.updateMany({
      where: { id: input.originalTransactionId, type: ORIGINAL_PAYMENT_TYPE },
      data: { metadata: { financialIntegrityError: true } } as any,
    })
  }
}

/** Booking refund marker: derived latest-success display field only. */
export async function updateBookingRefundMarker(db: any, bookingId: string, processorRefId: string): Promise<void> {
  await db.booking.updateMany({ where: { id: bookingId }, data: { stripeRefundId: processorRefId } as any })
}

/** Reader-model labels for revenue/reporting surfaces. */
export function describeRefundPosition(allocatedMinorUnits: bigint, confirmedMinorUnits: bigint): {
  label: 'not_refunded' | 'partially_refunded' | 'refunded' | 'integrity_error'
  refundedToDateMinorUnits: string
  remainingRefundableMinorUnits: string | null
} {
  if (confirmedMinorUnits > allocatedMinorUnits) {
    return { label: 'integrity_error', refundedToDateMinorUnits: String(confirmedMinorUnits), remainingRefundableMinorUnits: null }
  }
  if (allocatedMinorUnits === 0n) {
    return { label: 'not_refunded', refundedToDateMinorUnits: '0', remainingRefundableMinorUnits: null }
  }
  const remaining = allocatedMinorUnits - confirmedMinorUnits
  return {
    label: remaining === 0n ? 'refunded' : 'partially_refunded',
    refundedToDateMinorUnits: String(confirmedMinorUnits),
    remainingRefundableMinorUnits: String(remaining),
  }
}
