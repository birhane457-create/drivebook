import {
  applyOriginalPaymentProjection,
  updateBookingRefundMarker,
  writeRefundProjectionRow,
} from '@/lib/driving-financial/projection'

/**
 * Driving Marketplace mandatory financial consumer for core outcome events.
 * Processes one FinancialOutboxEvent payload idempotently: writes the legacy
 * REFUND projection linked to the operation, derives the original payment's
 * persisted status from confirmed refund allocations, and updates the booking
 * refund marker from the operation's adopted processor reference. Compensation
 * reservation resolution is performed by the acknowledgement path.
 */
export async function consumeDrivingOutcomeEvent(
  db: any,
  event: {
    eventId: string
    operationId: string
    sourceDomain: string
    tenantBusinessId: string
    originatingOperationId: string
    operationStatus: string
    amountMinorUnits: string
    currency: string
    currencyExponent: number
  },
): Promise<{ result: 'CONSUMED' | 'NO_ACTION_REQUIRED'; postingReference: string | null }> {
  if (event.sourceDomain !== 'driving_marketplace') {
    return { result: 'NO_ACTION_REQUIRED', postingReference: null }
  }
  if (event.operationStatus !== 'SUCCEEDED') {
    return { result: 'NO_ACTION_REQUIRED', postingReference: null }
  }

  const operation = await db.financialOperation.findUnique({ where: { id: event.operationId } })
  if (!operation) return { result: 'NO_ACTION_REQUIRED', postingReference: null }

  const provider = await db.provider.findFirst({
    where: { businessId: event.tenantBusinessId },
    select: { id: true },
  })
  const providerId = provider?.id ?? 'unknown-provider'

  const originalTransactionId = await db.$transaction(async (tx: any) => {
    return resolveOriginalTransactionId(tx, event.operationId)
  })
  const projection = await db.$transaction(async (tx: any) => {
    return writeRefundProjectionRow(tx, {
      operationId: event.operationId,
      sourceDomain: event.sourceDomain,
      tenantBusinessId: event.tenantBusinessId,
      originalTransactionId,
      providerId,
      bookingId: operation.originatingOperationId ?? null,
      amountMinorUnits: BigInt(event.amountMinorUnits),
      currencyExponent: event.currencyExponent,
      reason: 'Refund (core financial operation)',
    })
  })

  if (originalTransactionId) {
    await applyOriginalPaymentProjection(db, { originalTransactionId, currencyExponent: event.currencyExponent })
  }

  if (operation.originatingOperationId) {
    const reference = await db.processorReference.findFirst({
      where: { operationId: event.operationId, adoptionStatus: 'ADOPTED' },
      orderBy: { adoptedAt: 'desc' },
    })
    if (reference) {
      await updateBookingRefundMarker(db, operation.originatingOperationId, reference.processorObjectId)
    }
  }

  return { result: 'CONSUMED', postingReference: projection.transactionId }
}

async function resolveOriginalTransactionId(tx: any, operationId: string): Promise<string | null> {
  const rows: any[] = await tx.$queryRawUnsafe(
    `SELECT fa."fundingSourceReference" AS ref
       FROM "FinancialRefundAllocation" ra
       JOIN "FinancialFundingAllocation" fa ON fa."id" = ra."fundingAllocationId"
       WHERE ra."financialOperationId" = $1
         AND fa."fundingSourceType" = 'marketplace_original_payment'
       LIMIT 1`,
    operationId,
  )
  const ref = rows?.[0]?.ref
  if (!ref) return null
  const original = await (tx as any).transaction.findUnique({ where: { id: ref }, select: { id: true } })
  return original?.id ?? null
}
