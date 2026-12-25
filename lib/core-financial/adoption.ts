import { applyRefundTerminalOutcome } from './terminal'
import { finError } from './errors'

export type ExternalObservationInput = {
  processorScopeKey: string
  processorObjectType: string
  processorObjectId: string
  anchorId?: string | null
  amountMinorUnits?: bigint | null
  currency?: string | null
  metadata?: Record<string, unknown> | null
  sourceEventIdentity?: string | null
}

/**
 * Anchor-level observation (Revision 2.1.2 §2): records an external processor
 * outcome exactly once, consuming anchor capacity through an unresolved
 * exposure without attributing any domain, tenant, or operation.
 */
export async function recordExternalObservation(db: any, input: ExternalObservationInput): Promise<{ observationId: string; exposureApplied: boolean }> {
  return db.$transaction(async (tx: any) => {
    const existing = await tx.externalProcessorOutcome.findUnique({
      where: {
        processorScopeKey_processorObjectType_processorObjectId: {
          processorScopeKey: input.processorScopeKey,
          processorObjectType: input.processorObjectType,
          processorObjectId: input.processorObjectId,
        },
      },
    })
    if (existing) {
      return { observationId: existing.id, exposureApplied: false }
    }
    const created = await tx.externalProcessorOutcome.create({
      data: {
        anchorId: input.anchorId ?? null,
        processorScopeKey: input.processorScopeKey,
        processorObjectType: input.processorObjectType,
        processorObjectId: input.processorObjectId,
        amountMinorUnits: input.amountMinorUnits ?? null,
        currency: input.currency ?? null,
        metadata: input.metadata ?? undefined,
        sourceEventIdentity: input.sourceEventIdentity ?? null,
        reconciliationState: 'UNMATCHED',
      },
    })
    let exposureApplied = false
    if (input.anchorId && input.amountMinorUnits) {
      await tx.anchorUnresolvedExposure.create({
        data: {
          anchorId: input.anchorId,
          amountMinorUnits: input.amountMinorUnits,
          currency: input.currency ?? 'AUD',
          currencyExponent: 2,
          observedEvidenceReference: `obs:${input.processorObjectId}`,
          exposureStatus: 'ACTIVE',
        },
      })
      exposureApplied = true
    }
    return { observationId: created.id, exposureApplied }
  })
}

export type OperationAdoptionInput = {
  operationId: string
  attemptNumber?: number | null
  processorScopeKey: string
  processorObjectType: string
  processorObjectId: string
  confirmedAmountMinorUnits?: bigint | null
  currency?: string | null
  evidenceReference?: string | null
}

/**
 * Operation-level adoption (Revision 2.1.2 §2): exact operation/attempt identity
 * proven by the attempt record's derived key; processor-reference ownership is
 * exclusive; attribution reduces the matching unresolved exposure; terminal
 * success then applies financial effects exactly once.
 */
export async function adoptOperationOutcome(db: any, input: OperationAdoptionInput): Promise<{ status: string }> {
  const attempt = input.attemptNumber
    ? await db.operationAttempt.findFirst({
        where: { operationId: input.operationId, attemptNumber: input.attemptNumber },
      })
    : await db.operationAttempt.findFirst({
        where: { operationId: input.operationId },
        orderBy: { attemptNumber: 'desc' },
      })
  if (!attempt || !attempt.processorIdempotencyKey.includes(input.operationId)) {
    throw finError('FIN_REFERENCE_DISPUTED', 'adoption requires an exact operation and attempt identity', 409)
  }

  const observation = await db.externalProcessorOutcome.findUnique({
    where: {
      processorScopeKey_processorObjectType_processorObjectId: {
        processorScopeKey: input.processorScopeKey,
        processorObjectType: input.processorObjectType,
        processorObjectId: input.processorObjectId,
      },
    },
  })

  const confirmedAmount = input.confirmedAmountMinorUnits ?? (observation?.amountMinorUnits ? BigInt(observation.amountMinorUnits) : null)
  const currency = input.currency ?? observation?.currency ?? null
  if (!confirmedAmount || !currency) {
    throw finError('FIN_REFERENCE_DISPUTED', 'adoption requires a confirmed amount and currency from observation or caller evidence', 422)
  }

  await db.$transaction(async (tx: any) => {
    const ref = await tx.processorReference.findUnique({
      where: {
        processorScopeKey_processorObjectType_processorObjectId: {
          processorScopeKey: input.processorScopeKey,
          processorObjectType: input.processorObjectType,
          processorObjectId: input.processorObjectId,
        },
      },
    })
    if (ref && ref.operationId !== input.operationId) {
      throw finError('FIN_REFERENCE_DISPUTED', 'processor reference owned by another operation', 409)
    }
    if (!ref) {
      await tx.processorReference.create({
        data: {
          operationId: input.operationId,
          attemptId: attempt.id,
          processorScopeKey: input.processorScopeKey,
          processorObjectType: input.processorObjectType,
          processorObjectId: input.processorObjectId,
          adoptionStatus: 'ADOPTED',
          observedAt: new Date(),
          adoptedAt: new Date(),
          evidenceReference: input.evidenceReference ?? null,
        },
      })
    } else {
      await tx.processorReference.update({
        where: { id: ref.id },
        data: { adoptionStatus: 'ADOPTED', adoptedAt: new Date(), attemptId: attempt.id },
      })
    }

    if (observation) {
      await tx.externalProcessorOutcome.update({
        where: { id: observation.id },
        data: { reconciliationState: 'ADOPTED', adoptedOperationId: input.operationId },
      })
      const exposure = await tx.anchorUnresolvedExposure.findFirst({
        where: { anchorId: observation.anchorId ?? undefined, observedEvidenceReference: `obs:${input.processorObjectId}`, exposureStatus: { not: 'RESOLVED' } },
      })
      if (exposure) {
        const remaining = BigInt(exposure.amountMinorUnits) - confirmedAmount
        await tx.anchorUnresolvedExposure.update({
          where: { id: exposure.id },
          data:
            remaining <= 0n
              ? { amountMinorUnits: 0n, exposureStatus: 'RESOLVED', resolvedAt: new Date() }
              : { amountMinorUnits: remaining, exposureStatus: 'PARTIALLY_RESOLVED' },
        })
      }
    }
  })

  const terminal = await applyRefundTerminalOutcome(db, {
    operationId: input.operationId,
    outcome: {
      kind: 'succeeded',
      confirmedAmountMinorUnits: confirmedAmount,
      currency,
      processorRefs: [
        {
          processorScopeKey: input.processorScopeKey,
          processorObjectType: input.processorObjectType,
          processorObjectId: input.processorObjectId,
          attemptId: attempt.id,
          evidenceReference: input.evidenceReference ?? null,
        },
      ],
    },
  })
  return { status: terminal.status }
}
