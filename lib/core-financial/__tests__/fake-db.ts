export type FakeRow = Record<string, any>

export type FakeDb = any

export function makeFakeDb(fixtures: {
  domain?: Record<string, any>
  callerScope?: Record<string, any>
  operationByScopeKey?: any
  operationById?: Record<string, any>
  anchorByScope?: Record<string, any>
  captureByScope?: Record<string, any>
  fundingBySource?: Record<string, any>
  operationStatusForLock?: string
  attemptRows?: any[]
  referenceByScope?: Record<string, any>
  observationByScope?: Record<string, any>
  exposureRows?: any[]
  acknowledgementRows?: any[]
  compensationRows?: any[]
  refundEvidenceRace?: any
  bookingMarkerRace?: any
  piPaymentTransaction?: any
  sums?: {
    confirmedAllocation?: string
    activeReservation?: string
    anchorConfirmed?: string
    anchorActiveReservation?: string
    exposure?: string
  }
}): { db: FakeDb; created: Record<string, any[]>; updates: Record<string, any[]> } {
  const created: Record<string, any[]> = {}
  const updates: Record<string, any[]> = {}
  const push = (bucket: string, row: any) => {
    ;(created[bucket] ??= []).push(row)
  }
  const trackUpdate = (bucket: string, data: any) => {
    ;(updates[bucket] ??= []).push(data)
  }
  let idCounter = 0
  const nextId = (prefix: string) => `${prefix}-${++idCounter}`
  const unwrapWhere = (where: any) =>
    where?.processorScopeKey_processorObjectType_processorObjectId ??
    where?.processorScopeKey_processorCaptureReferenceType_processorCaptureReferenceId ??
    where?.processorScopeKey_paymentReferenceType_paymentReferenceId ??
    where?.captureId_fundingSourceType_fundingSourceReference ??
    where ?? {}

  const db: any = {
    async $transaction(fn: any) {
      return fn(db)
    },
    async $queryRawUnsafe(sql: string) {
      if (sql.includes('pg_advisory_xact_lock')) return [{}]
      if (sql.includes('FROM "FinancialOperation"') && sql.includes('FOR UPDATE')) {
        const fixtureRow = Object.values(fixtures.operationById ?? {})[0]
        return [fixtureRow ?? { operationStatus: fixtures.operationStatusForLock ?? 'PENDING', kind: 'refund', amountMinorUnits: '5000', currency: 'AUD', anchorId: 'anchor-1' }]
      }
      if (sql.includes('FROM "FinancialAnchor"') && sql.includes('FOR UPDATE')) return [{ id: 'anchor-1' }]
      if (sql.includes('FROM "FinancialFundingAllocation"') && sql.includes('FOR UPDATE')) return []
      if (sql.includes('MAX("admissionSequence")')) return [{ seq: 1 }]
      if (sql.includes('FROM "FinancialRefundAllocation"')) return [{ sum: fixtures.sums?.confirmedAllocation ?? '0' }]
      if (sql.includes('FROM "PaymentRefundReservation"') && sql.includes('"fundingAllocationId" IN')) {
        return [{ sum: fixtures.sums?.activeReservation ?? '0' }]
      }
      if (sql.includes('FROM "PaymentRefundReservation"')) {
        return [{ sum: fixtures.sums?.anchorActiveReservation ?? '0' }]
      }
      if (sql.includes('JOIN "FinancialFundingAllocation"')) return [{ sum: fixtures.sums?.anchorConfirmed ?? '0' }]
      if (sql.includes('FROM "AnchorUnresolvedExposure"')) return [{ sum: fixtures.sums?.exposure ?? '0' }]
      if (sql.includes('COALESCE(SUM(ra."principalMinorUnits")')) return [{ confirmed: fixtures.sums?.confirmedAllocation ?? '0' }]
      if (sql.includes('COALESCE(SUM("principalMinorUnits")')) return [{ sum: fixtures.sums?.confirmedAllocation ?? '0' }]
      if (sql.includes('MAX("attemptNumber")')) return [{ n: 1 }]
      return []
    },
    transaction: {
      async findFirst({ where }: any) {
        if (where?.type === 'REFUND') return fixtures.refundEvidenceRace ?? fixtures.refundRow ?? null
        if (where?.type === 'BOOKING_PAYMENT') return fixtures.piPaymentTransaction ?? fixtures.piTransaction ?? null
        return fixtures.piTransaction ?? null
      },
    },
    booking: {
      async findUnique({ where }: any) {
        if (fixtures.bookingMarkerRace !== undefined) return fixtures.bookingMarkerRace
        return fixtures.bookingRow ?? null
      },
      async findFirst() { return fixtures.bookingRow ?? null },
    },
    financialDomainRegistry: {
      async findUnique({ where }: any) {
        const row = fixtures.domain?.[where.sourceDomain]
        return row === undefined ? null : row
      },
    },
    financialCallerScope: {
      async findUnique({ where }: any) {
        const row = fixtures.callerScope?.[where.callerScope]
        return row === undefined ? null : row
      },
    },
    financialOperation: {
      async findFirst({ where }: any) {
        return fixtures.operationByScopeKey ?? null
      },
      async findUnique({ where }: any) {
        return fixtures.operationById?.[where.id] ?? null
      },
      async create({ data }: any) {
        const row = { id: nextId('op'), ...data }
        push('financialOperation', row)
        return row
      },
      async update({ where, data }: any) {
        trackUpdate('financialOperation', { where, data })
        const existing = fixtures.operationById?.[where.id]
        if (existing) Object.assign(existing, data)
        return existing ?? { id: where.id, ...data }
      },
      async updateMany({ where, data }: any) {
        trackUpdate('financialOperationMany', { where, data })
        return { count: 1 }
      },
    },
    financialAnchor: {
      async findUnique({ where }: any) {
        // anchorByScope: null explicitly signals "no existing anchor" (new anchor creation path).
        // anchorByScope: undefined (not set) uses the default fallback.
        if (fixtures.anchorByScope !== undefined) return fixtures.anchorByScope
        return created.financialAnchor?.[created.financialAnchor.length - 1] ?? { id: 'anchor-1', capturedMinorUnits: 10000n }
      },
      async create({ data }: any) {
        const row = { id: nextId('anchor'), capturedMinorUnits: 0n, ...data }
        push('financialAnchor', row)
        return row
      },
      async update({ where, data }: any) {
        trackUpdate('financialAnchor', { where, data })
        return { id: where.id, ...data }
      },
    },
    financialCapture: {
      async findUnique() {
        return null
      },
      async create({ data }: any) {
        const row = { id: nextId('cap'), ...data }
        push('financialCapture', row)
        return row
      },
    },
    financialFundingAllocation: {
      async findUnique() {
        return null
      },
      async create({ data }: any) {
        const row = { id: nextId('fa'), allocatedCapturedMinorUnits: data.allocatedCapturedMinorUnits, ...data }
        push('financialFundingAllocation', row)
        return row
      },
      async updateMany({ data }: any) {
        trackUpdate('fundingAllocationMany', data)
        return { count: 1 }
      },
    },
    financialRefundAllocation: {
      async create({ data }: any) {
        push('financialRefundAllocation', data)
        return { id: nextId('ra'), ...data }
      },
      async updateMany({ where, data }: any) {
        trackUpdate('refundAllocationMany', { where, data })
        return { count: 1 }
      },
    },
    paymentRefundReservation: {
      async create({ data }: any) {
        push('paymentRefundReservation', data)
        return { id: nextId('res'), ...data }
      },
      async updateMany({ where, data }: any) {
        trackUpdate('paymentReservationMany', { where, data })
        return { count: 1 }
      },
    },
    verticalCompensationReservation: {
      async create({ data }: any) {
        push('verticalCompensationReservation', data)
        return { id: nextId('vcr'), ...data }
      },
      async updateMany({ where, data }: any) {
        trackUpdate('compensationMany', { where, data })
        return { count: 1 }
      },
    },
    refundOperationExtension: {
      async create({ data }: any) {
        push('refundOperationExtension', data)
        return { id: nextId('ext'), ...data }
      },
    },
    postingAdjustmentExtension: {
      async create({ data }: any) {
        push('postingAdjustmentExtension', data)
        return { id: nextId('pext'), ...data }
      },
    },
    operationAttempt: {
      async findFirst({ where }: any) {
        if (fixtures.attemptRows?.length) {
          return fixtures.attemptRows.find(a => !where?.attemptNumber || a.attemptNumber === where.attemptNumber) ?? null
        }
        return null
      },
      async create({ data }: any) {
        push('operationAttempt', data)
        return { id: nextId('att'), ...data }
      },
      async update({ where, data }: any) {
        trackUpdate('operationAttempt', { where, data })
        return { id: where.id, ...data }
      },
      async updateMany({ where, data }: any) {
        trackUpdate('operationAttemptMany', { where, data })
        return { count: 1 }
      },
    },
    processorReference: {
      async findUnique({ where }: any) {
        const key = unwrapWhere(where)
        return fixtures.referenceByScope?.[key.processorObjectId] ?? null
      },
      async create({ data }: any) {
        push('processorReference', data)
        return { id: nextId('pr'), ...data }
      },
      async update({ where, data }: any) {
        trackUpdate('processorReference', { where, data })
        return { id: where.id, ...data }
      },
    },
    externalProcessorOutcome: {
      async findUnique({ where }: any) {
        const key = unwrapWhere(where)
        return fixtures.observationByScope?.[key.processorObjectId] ?? null
      },
      async findFirst({ where }: any) {
        // Support the metadata paymentIntentId path used by the recheck.
        const piId = where?.metadata?.path
          ? where.metadata.equals ?? null
          : null
        if (piId !== null) return null  // no observation fixture for PI-based lookups
        const key = unwrapWhere(where)
        return fixtures.observationByScope?.[key.processorObjectId] ?? null
      },
      async create({ data }: any) {
        push('externalProcessorOutcome', data)
        return { id: nextId('obs'), ...data }
      },
      async update({ where, data }: any) {
        trackUpdate('externalProcessorOutcome', { where, data })
        return { id: where.id, ...data }
      },
      async upsert({ create }: any) {
        push('externalProcessorOutcome', create)
        return { id: nextId('obs'), ...create }
      },
    },
    anchorUnresolvedExposure: {
      async create({ data }: any) {
        push('anchorUnresolvedExposure', data)
        return { id: nextId('exp'), ...data }
      },
      async findFirst({ where }: any) {
        return fixtures.exposureRows?.find(e => (where?.observedEvidenceReference ? e.observedEvidenceReference === where.observedEvidenceReference : true)) ?? null
      },
      async findMany() {
        return fixtures.exposureRows?.filter(e => e.exposureStatus !== 'RESOLVED') ?? []
      },
      async update({ where, data }: any) {
        trackUpdate('anchorUnresolvedExposure', { where, data })
        return { id: where.id, ...data }
      },
    },
    financialOutboxEvent: {
      async create({ data }: any) {
        push('financialOutboxEvent', data)
        return { id: nextId('evt'), ...data }
      },
    },
    ledgerEntry: {
      async findFirst() { return null },
    },
    verticalOutcomeAcknowledgement: {
      async findUnique({ where }: any) {
        const key = where?.eventId_consumerIdentity ?? where
        const rows = [...(fixtures.acknowledgementRows ?? []), ...(created.verticalOutcomeAcknowledgement ?? [])]
        return (
          rows.find(
            a => a.eventId === (key?.eventId ?? a.eventId) && a.consumerIdentity === (key?.consumerIdentity ?? a.consumerIdentity),
          ) ?? null
        )
      },
      async findMany({ where }: any) {
        const consumers: string[] | undefined = where?.consumerIdentity?.in
        const rows = [...(fixtures.acknowledgementRows ?? []), ...(created.verticalOutcomeAcknowledgement ?? [])]
        return rows.filter(a => !consumers || consumers.includes(a.consumerIdentity))
      },
      async create({ data }: any) {
        push('verticalOutcomeAcknowledgement', data)
        return { id: nextId('ack'), ...data }
      },
    },
  }

  return { db, created, updates }
}
