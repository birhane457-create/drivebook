import { finError } from './errors'

export type AcknowledgementInput = {
  eventId: string
  operationId: string
  consumerIdentity: string
  sourceDomain: string
  result: 'CONSUMED' | 'RELEASED' | 'NO_ACTION_REQUIRED' | 'MANUAL_HOLD'
  postingReference?: string | null
  evidenceReference?: string | null
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string')
  return []
}

/**
 * Vertical outcome acknowledgement (Revision 2.1.2 §3–4): idempotent by
 * (eventId, consumerIdentity). Mandatory financial consumers transition the
 * vertical compensation reservation and participate in the reconciliation
 * completeness predicate; optional observers are recorded with no financial
 * effect. Duplicate deliveries replay the committed acknowledgement.
 */
export async function recordOutcomeAcknowledgement(db: any, input: AcknowledgementInput): Promise<{ status: 'recorded' | 'replay'; reconciliationStatus: string }> {
  return db.$transaction(async (tx: any) => {
    const existing = await tx.verticalOutcomeAcknowledgement.findUnique({
      where: {
        eventId_consumerIdentity: { eventId: input.eventId, consumerIdentity: input.consumerIdentity },
      },
    })
    if (existing) {
      const op = await tx.financialOperation.findUnique({ where: { id: input.operationId } })
      return { status: 'replay' as const, reconciliationStatus: op?.reconciliationStatus ?? 'AWAITING_VERTICAL_ACK' }
    }

    const op = await tx.financialOperation.findUnique({ where: { id: input.operationId } })
    if (!op) throw finError('FIN_ACK_UNKNOWN_OPERATION', 'acknowledgement references an unknown operation', 404)

    const mandatory = asStringArray(op.mandatoryConsumers)
    const isMandatory = mandatory.includes(input.consumerIdentity)

    await tx.verticalOutcomeAcknowledgement.create({
      data: {
        eventId: input.eventId,
        operationId: input.operationId,
        consumerIdentity: input.consumerIdentity,
        sourceDomain: input.sourceDomain,
        result: input.result,
        postingReference: input.postingReference ?? null,
        evidenceReference: input.evidenceReference ?? null,
      },
    })

    if (isMandatory && input.result === 'MANUAL_HOLD') {
      await tx.financialOperation.update({ where: { id: input.operationId }, data: { reconciliationStatus: 'BLOCKED' } })
      return { status: 'recorded' as const, reconciliationStatus: 'BLOCKED' }
    }

    const reconciliationStatus = await evaluateReconciliation(tx, input.operationId, mandatory)
    if (reconciliationStatus !== op.reconciliationStatus) {
      await tx.financialOperation.update({ where: { id: input.operationId }, data: { reconciliationStatus } })
    }
    return { status: 'recorded' as const, reconciliationStatus }
  })
}

/**
 * Completeness predicate: terminal processor outcome, resolved attempts,
 * resolved payment reservations, mandatory acknowledgements present, and no
 * active unresolved exposures on the anchor. Compensation reservations are
 * transitioned here when every mandatory consumer has acknowledged CONSUMED or
 * RELEASED; a successful refund with a pending vertical effect remains
 * SUCCEEDED but not RECONCILED.
 */
export async function evaluateReconciliation(db: any, operationId: string, mandatoryConsumers?: string[]): Promise<'OPEN' | 'AWAITING_VERTICAL_ACK' | 'RECONCILED' | 'BLOCKED'> {
  const op = await db.financialOperation.findUnique({ where: { id: operationId } })
  if (!op) throw finError('FIN_ACK_UNKNOWN_OPERATION', 'operation not found', 404)
  const mandatory = mandatoryConsumers ?? asStringArray(op.mandatoryConsumers)

  if (op.operationStatus === 'MANUAL') return 'BLOCKED'
  if (op.operationStatus !== 'SUCCEEDED' && op.operationStatus !== 'FAILED') return 'OPEN'

  if (op.anchorId) {
    const exposures: any[] = await db.anchorUnresolvedExposure.findMany({
      where: { anchorId: op.anchorId, exposureStatus: { not: 'RESOLVED' } },
      select: { id: true },
    })
    if (exposures.length > 0) return 'BLOCKED'
  }

  if (mandatory.length > 0) {
    const acks: any[] = await db.verticalOutcomeAcknowledgement.findMany({
      where: { operationId, consumerIdentity: { in: mandatory }, result: { in: ['CONSUMED', 'RELEASED', 'NO_ACTION_REQUIRED'] } },
      select: { consumerIdentity: true },
    })
    const satisfied = new Set(acks.map(a => a.consumerIdentity))
    if (mandatory.some(consumer => !satisfied.has(consumer))) return 'AWAITING_VERTICAL_ACK'

    if (op.operationStatus === 'SUCCEEDED') {
      await db.verticalCompensationReservation.updateMany({
        where: { operationId, reservationStatus: 'ACTIVE' },
        data: { reservationStatus: 'CONSUMED', resolvedAt: new Date() },
      })
    }
  }

  return 'RECONCILED'
}
