import { finError } from './errors'

export type ProcessorRefInput = {
  processorScopeKey: string
  processorObjectType: string
  processorObjectId: string
  attemptId?: string | null
  evidenceReference?: string | null
}

export type TerminalRefundOutcome =
  | { kind: 'succeeded'; confirmedAmountMinorUnits: bigint; currency: string; processorRefs: ProcessorRefInput[]; processorStatus?: string }
  | { kind: 'failed'; failureReason: string; processorRefs: ProcessorRefInput[] }
  | { kind: 'canceled'; failureReason?: string; processorRefs?: ProcessorRefInput[] }
  | { kind: 'provider_pending' | 'requires_action'; processorStatus: string; processorRefs?: ProcessorRefInput[] }

/**
 * Terminal transition routine (Revision 2.1.2 §1.2–1.3 and §5 mapping):
 *  - exact principal/currency match required for ordinary success;
 *  - reservation release and confirmed refund consumption are atomic;
 *  - compensation reservation resolution is acknowledgement-driven, never
 *    mutated here;
 *  - outcome events are written to the transactional outbox in the same
 *    transaction;
 *  - amount mismatches route to MANUAL with the actual observation recorded
 *    against anchor capacity as an unresolved exposure.
 */
export async function applyRefundTerminalOutcome(
  db: any,
  input: { operationId: string; outcome: TerminalRefundOutcome },
): Promise<{ status: 'SUCCEEDED' | 'FAILED' | 'MANUAL' | 'UNKNOWN' | 'INTEGRITY' }> {
  return db.$transaction(async (tx: any) => {
    const opRows = await tx.$queryRawUnsafe(
      'SELECT "id","operationStatus","amountMinorUnits","currency","anchorId","kind" FROM "FinancialOperation" WHERE "id" = $1 FOR UPDATE',
      input.operationId,
    )
    const op = opRows?.[0]
    if (!op) throw finError('FIN_OPERATION_INVALID_STATE', 'operation not found', 404)
    if (op.kind !== 'refund') throw finError('FIN_OPERATION_INVALID_STATE', 'terminal refund routine applied to a non-refund operation', 422)
    if (!['PENDING', 'UNKNOWN', 'MANUAL'].includes(op.operationStatus)) {
      throw finError('FIN_OPERATION_INVALID_STATE', `operation ${op.operationStatus} is already terminal`, 409)
    }

    const anchorId: string | null = op.anchorId ?? null

    if (input.outcome.kind === 'provider_pending' || input.outcome.kind === 'requires_action') {
      await tx.financialOperation.update({
        where: { id: input.operationId },
        data: { operationStatus: 'UNKNOWN', processorStatus: input.outcome.processorStatus },
      })
      await persistReferences(tx, input.operationId, input.outcome.processorRefs ?? [], 'CREATED')
      return { status: 'UNKNOWN' as const }
    }

    if (input.outcome.kind === 'canceled') {
      await tx.financialOperation.update({
        where: { id: input.operationId },
        data: { operationStatus: 'MANUAL', failureReason: input.outcome.failureReason ?? 'PROCESSOR_CANCELED_HELD' },
      })
      await persistReferences(tx, input.operationId, input.outcome.processorRefs ?? [], 'CREATED')
      await enqueueOutcomeEvent(tx, input.operationId, 'MANUAL')
      return { status: 'MANUAL' as const }
    }

    if (input.outcome.kind === 'failed') {
      await tx.financialOperation.update({
        where: { id: input.operationId },
        data: { operationStatus: 'FAILED', failureReason: input.outcome.failureReason, resolvedAt: new Date() },
      })
      await tx.financialRefundAllocation.updateMany({
        where: { financialOperationId: input.operationId, allocationOutcomeStatus: 'ADMITTED' },
        data: { allocationOutcomeStatus: 'ATTEMPTED' },
      })
      await tx.paymentRefundReservation.updateMany({
        where: { operationId: input.operationId, reservationStatus: 'ACTIVE' },
        data: { reservationStatus: 'RELEASED', releasedAt: new Date() },
      })
      await persistReferences(tx, input.operationId, input.outcome.processorRefs, 'CREATED')
      await reconcileAttempts(tx, input.operationId)
      await enqueueOutcomeEvent(tx, input.operationId, 'FAILED')
      await linkTerminalIntent(tx, input.operationId, 'RELEASED', 'TERMINAL_FAILURE')
      return { status: 'FAILED' as const }
    }

    // succeeded path — exact outcome matching rule.
    if (input.outcome.confirmedAmountMinorUnits !== BigInt(op.amountMinorUnits) || input.outcome.currency !== op.currency) {
      await tx.financialOperation.update({
        where: { id: input.operationId },
        data: { operationStatus: 'MANUAL', failureReason: 'FIN_OUTCOME_AMOUNT_MISMATCH', reconciliationStatus: 'BLOCKED' },
      })
      if (anchorId) {
        await tx.externalProcessorOutcome.upsert({
          where: {
            processorScopeKey_processorObjectType_processorObjectId: {
              processorScopeKey: input.outcome.processorRefs[0]?.processorScopeKey ?? 'unknown-scope',
              processorObjectType: input.outcome.processorRefs[0]?.processorObjectType ?? 'refund',
              processorObjectId: input.outcome.processorRefs[0]?.processorObjectId ?? `unresolved-${input.operationId}`,
            },
          },
          create: {
            anchorId,
            processorScopeKey: input.outcome.processorRefs[0]?.processorScopeKey ?? 'unknown-scope',
            processorObjectType: input.outcome.processorRefs[0]?.processorObjectType ?? 'refund',
            processorObjectId: input.outcome.processorRefs[0]?.processorObjectId ?? `unresolved-${input.operationId}`,
            amountMinorUnits: input.outcome.confirmedAmountMinorUnits,
            currency: input.outcome.currency,
            reconciliationState: 'UNMATCHED',
          },
          update: { amountMinorUnits: input.outcome.confirmedAmountMinorUnits, currency: input.outcome.currency },
        })
        await tx.anchorUnresolvedExposure.create({
          data: {
            anchorId,
            amountMinorUnits: input.outcome.confirmedAmountMinorUnits,
            currency: input.outcome.currency,
            currencyExponent: 2,
            observedEvidenceReference: `mismatch:${input.operationId}`,
            exposureStatus: 'ACTIVE',
            capacityState: 'ACTIVE',
            investigationState: 'OPEN',
            sourceKind: 'terminal_mismatch',
          },
        })
      }
      return { status: 'INTEGRITY' as const }
    }

    await tx.financialOperation.update({
      where: { id: input.operationId },
      data: { operationStatus: 'SUCCEEDED', processorStatus: input.outcome.processorStatus ?? 'succeeded', resolvedAt: new Date(), reconciliationStatus: 'AWAITING_VERTICAL_ACK' },
    })
    await tx.financialRefundAllocation.updateMany({
      where: { financialOperationId: input.operationId, allocationOutcomeStatus: 'ADMITTED' },
      data: { allocationOutcomeStatus: 'CONFIRMED' },
    })
    await tx.paymentRefundReservation.updateMany({
      where: { operationId: input.operationId, reservationStatus: 'ACTIVE' },
      data: { reservationStatus: 'RELEASED', releasedAt: new Date() },
    })
    await persistReferences(tx, input.operationId, input.outcome.processorRefs, 'ADOPTED')
    await reconcileAttempts(tx, input.operationId)
    await enqueueOutcomeEvent(tx, input.operationId, 'SUCCEEDED')
    await linkTerminalIntent(tx, input.operationId, 'CONFIRMED_ALLOCATION', 'TERMINAL_SUCCESS')
    return { status: 'SUCCEEDED' as const }
  })
}

/**
 * Contract A: advance a core-linked intent's ownership within the terminal
 * transaction. CONFIRMED_ALLOCATION on success; RELEASED on definitive
 * failure — both with ledger events committed atomically. Canceled/manual
 * holds retain CORE_RESERVATION ownership and produce no event.
 */
async function linkTerminalIntent(
  tx: any,
  operationId: string,
  newOwner: 'CONFIRMED_ALLOCATION' | 'RELEASED',
  reason: string,
): Promise<void> {
  const intent = await (tx.refundIntent?.findFirst?.({ where: { coreOperationId: operationId } }) ?? null)
  if (!intent) return
  const { appendOwnershipEvent } = await import('./refund-intent')
  let artifactId: string | null = null
  if (newOwner === 'CONFIRMED_ALLOCATION') {
    const alloc = await tx.financialRefundAllocation.findFirst({ where: { financialOperationId: operationId } })
    if (!alloc?.id) {
      throw finError('FIN_CONFIRMED_ALLOCATION_MISSING', 'cannot transfer intent ownership without a confirmed FinancialRefundAllocation artifact', 409)
    }
    artifactId = alloc.id
  } else {
    const resv = await tx.paymentRefundReservation.findFirst({ where: { operationId } })
    artifactId = resv?.id ?? null
  }
  await appendOwnershipEvent(tx, {
    intentKey: intent.intentKey,
    previousOwner: intent.capacityOwner ?? 'CORE_RESERVATION',
    newOwner,
    capacityArtifactId: artifactId,
    operationId,
    transitionReason: reason,
    dispatchEpoch: Number(intent.dispatchEpoch ?? 0),
  })
  await tx.refundIntent.update({
    where: { intentKey: intent.intentKey },
    data: {
      intentStatus: newOwner === 'CONFIRMED_ALLOCATION' ? 'RECORDED' : 'REJECTED_DEFINITIVE',
      dispatchState: 'RETURNED',
      resolvedAt: new Date(),
    },
  })
}

async function persistReferences(tx: any, operationId: string, refs: ProcessorRefInput[], adoptionStatus: 'CREATED' | 'ADOPTED'): Promise<void> {
  for (const ref of refs) {
    const existing = await tx.processorReference.findUnique({
      where: {
        processorScopeKey_processorObjectType_processorObjectId: {
          processorScopeKey: ref.processorScopeKey,
          processorObjectType: ref.processorObjectType,
          processorObjectId: ref.processorObjectId,
        },
      },
    })
    if (existing && existing.operationId !== operationId) {
      throw finError('FIN_REFERENCE_DISPUTED', 'processor reference already owned by another operation', 409)
    }
    if (existing) {
      await tx.processorReference.update({
        where: { id: existing.id },
        data: { adoptionStatus, adoptedAt: adoptionStatus === 'ADOPTED' ? new Date() : existing.adoptedAt ?? null },
      })
    } else {
      await tx.processorReference.create({
        data: {
          operationId,
          attemptId: ref.attemptId ?? null,
          processorScopeKey: ref.processorScopeKey,
          processorObjectType: ref.processorObjectType,
          processorObjectId: ref.processorObjectId,
          adoptionStatus,
          observedAt: new Date(),
          adoptedAt: adoptionStatus === 'ADOPTED' ? new Date() : null,
          evidenceReference: ref.evidenceReference ?? null,
        },
      })
    }
  }
}

async function reconcileAttempts(tx: any, operationId: string): Promise<void> {
  await tx.operationAttempt.updateMany({
    where: { operationId, attemptStatus: { in: ['OUTCOME_RECEIVED', 'UNKNOWN', 'DISPATCHING'] } },
    data: { attemptStatus: 'RECONCILED', finishedAt: new Date() },
  })
}

async function enqueueOutcomeEvent(tx: any, operationId: string, operationStatus: string): Promise<void> {
  const op = await tx.financialOperation.findUnique({ where: { id: operationId } })
  if (!op) return
  await tx.financialOutboxEvent.create({
    data: {
      eventId: `fin-outcome-${operationId}-${operationStatus}`,
      schemaVersion: op.eventSchemaVersion ?? '1',
      operationId,
      payload: {
        operationId,
        operationGroupId: op.operationGroupId,
        sourceDomain: op.sourceDomain,
        tenantBusinessId: op.tenantBusinessId,
        originatingOperationType: op.originatingOperationType,
        originatingOperationId: op.originatingOperationId,
        operationKind: op.kind,
        operationStatus,
        amountMinorUnits: String(op.amountMinorUnits),
        currency: op.currency,
        currencyExponent: op.currencyExponent,
        policyVersion: op.policyVersion,
        actor: { actorType: op.actorType, actorId: op.actorId },
      },
    },
  })
}
