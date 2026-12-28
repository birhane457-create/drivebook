/**
 * Contract A — exposure capacity artifacts and collision-safe insertion.
 *
 * Capacity rule (INV-B2'): an AnchorUnresolvedExposure reduces refundable
 * capacity while capacityState = 'ACTIVE'. investigationState is operational
 * only and never affects capacity. Release requires same-transaction
 * replacement (supersede / R1 adoption) or authoritative no-effect evidence.
 */

export type ExposureIdentity = {
  anchorId: string
  observedEvidenceReference: string
  amountMinorUnits: bigint
  currency: string
  sourceKind: string | null
  failureClass?: string | null
  investigationState?: string
  capacityState?: string
}

export type ExposureInsertResult =
  | { kind: 'inserted'; exposureId: string }
  | { kind: 'replayed'; exposureId: string }
  | { kind: 'conflict'; exposureId: string; holdExposureId?: string }

/** Create or reactivate an ACTIVE anchor-level hold in the caller's transaction. */
async function ensureFullAnchorHold(tx: any, input: {
  anchorId: string
  reference: string
  amountMinorUnits: bigint
  currency: string
  reason: string
}): Promise<string> {
  if (input.amountMinorUnits <= 0n) {
    throw new Error(`cannot create a non-positive anchor hold for ${input.anchorId}`)
  }
  const rows: any[] = await tx.$queryRawUnsafe(
    `INSERT INTO "AnchorUnresolvedExposure"
       ("id","anchorId","amountMinorUnits","currency","currencyExponent",
        "observedEvidenceReference","exposureStatus","capacityState",
        "investigationState","sourceKind","failureClass")
     VALUES ($1,$2,$3,$4,2,$5,'ACTIVE','ACTIVE','OPEN','integrity_hold',$6)
     ON CONFLICT ("anchorId","observedEvidenceReference") DO UPDATE
       SET "amountMinorUnits" = GREATEST("AnchorUnresolvedExposure"."amountMinorUnits", EXCLUDED."amountMinorUnits"),
           "currency" = EXCLUDED."currency",
           "exposureStatus" = 'ACTIVE',
           "capacityState" = 'ACTIVE',
           "investigationState" = 'OPEN',
           "failureClass" = EXCLUDED."failureClass"
     RETURNING "id"`,
    `hold-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
    input.anchorId,
    input.amountMinorUnits.toString(),
    input.currency,
    input.reference,
    input.reason,
  )
  if (!rows?.[0]?.id) throw new Error(`failed to establish full-anchor hold for ${input.anchorId}`)
  return rows[0].id
}

/**
 * Canonical, PostgreSQL-safe exposure insertion with full-identity collision
 * validation. Uses INSERT ... ON CONFLICT DO NOTHING RETURNING so the
 * enclosing transaction remains usable after a uniqueness collision; the
 * conflicting row is then selected FOR UPDATE and compared over anchor,
 * amount, currency and source identity. Any mismatch escalates to an
 * integrity hold rather than silently adopting the existing row.
 */
export async function insertExposureValidated(tx: any, input: ExposureIdentity): Promise<ExposureInsertResult> {
  const inserted: any[] = await tx.$queryRawUnsafe(
    `INSERT INTO "AnchorUnresolvedExposure"
       ("id","anchorId","amountMinorUnits","currency","currencyExponent",
        "observedEvidenceReference","exposureStatus","capacityState",
        "investigationState","sourceKind","failureClass")
     VALUES ($1,$2,$3,$4,2,$5,'ACTIVE',$6,$7,$8,$9)
     ON CONFLICT ("anchorId","observedEvidenceReference") DO NOTHING
     RETURNING "id"`,
    `exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    input.anchorId,
    input.amountMinorUnits.toString(),
    input.currency,
    input.observedEvidenceReference,
    input.capacityState ?? 'ACTIVE',
    input.investigationState ?? 'OPEN',
    input.sourceKind,
    input.failureClass ?? null,
  )
  if (inserted.length > 0) return { kind: 'inserted', exposureId: inserted[0].id }

  const existingRows: any[] = await tx.$queryRawUnsafe(
    `SELECT "id","anchorId","amountMinorUnits","currency","sourceKind"
     FROM "AnchorUnresolvedExposure"
     WHERE "anchorId" = $1 AND "observedEvidenceReference" = $2
     FOR UPDATE`,
    input.anchorId,
    input.observedEvidenceReference,
  )
  const existing = existingRows[0]
  const identityMatches =
    existing &&
    existing.anchorId === input.anchorId &&
    BigInt(existing.amountMinorUnits) === input.amountMinorUnits &&
    existing.currency === input.currency &&
    (existing.sourceKind ?? null) === (input.sourceKind ?? null)

  if (identityMatches) {
    if (input.capacityState || input.investigationState || input.failureClass) {
      await tx.$queryRawUnsafe(
        `UPDATE "AnchorUnresolvedExposure"
         SET "capacityState" = COALESCE($2, "capacityState"),
             "investigationState" = COALESCE($3, "investigationState"),
             "failureClass" = COALESCE($4, "failureClass"),
             "exposureStatus" = CASE WHEN $2 = 'ACTIVE' THEN 'ACTIVE' ELSE "exposureStatus" END
         WHERE "id" = $1`,
        existing.id, input.capacityState ?? null,
        input.investigationState ?? null, input.failureClass ?? null,
      )
    }
    return { kind: 'replayed', exposureId: existing.id }
  }

  // Collision with divergent identity — retain the conflicting evidence and
  // establish a separate full-anchor ACTIVE hold until reconciliation.
  if (existing?.id) {
    await tx.$queryRawUnsafe(
      `UPDATE "AnchorUnresolvedExposure"
       SET "investigationState" = 'OPEN', "failureClass" = 'EVIDENCE_CONFLICT'
       WHERE "id" = $1`,
      existing.id,
    )
  }
  const anchorRows: any[] = await tx.$queryRawUnsafe(
    `SELECT "capturedMinorUnits","currency" FROM "FinancialAnchor" WHERE "id" = $1 FOR UPDATE`,
    input.anchorId,
  )
  if (!anchorRows?.[0]) throw new Error(`evidence conflict has no anchor row: ${input.anchorId}`)
  const holdId = await ensureFullAnchorHold(tx, {
    anchorId: input.anchorId,
    reference: `hold:evidence-conflict:${input.observedEvidenceReference}`,
    amountMinorUnits: BigInt(anchorRows[0].capturedMinorUnits),
    currency: anchorRows[0].currency ?? input.currency,
    reason: 'EVIDENCE_CONFLICT',
  })
  await tx.$queryRawUnsafe(
    `INSERT INTO "AnchorUnresolvedExposure"
       ("id","anchorId","amountMinorUnits","currency","currencyExponent",
        "observedEvidenceReference","exposureStatus","capacityState",
        "investigationState","sourceKind","failureClass")
     VALUES ($1,$2,$3,$4,2,$5,'ACTIVE','RELEASED','OPEN',$6,'EVIDENCE_CONFLICT_PAYLOAD')
     ON CONFLICT ("anchorId","observedEvidenceReference") DO NOTHING`,
    `exp-conflict-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    input.anchorId,
    input.amountMinorUnits.toString(),
    input.currency,
    `${input.observedEvidenceReference}:conflict:${input.sourceKind ?? 'unknown'}`,
    input.sourceKind,
  )
  return { kind: 'conflict', exposureId: holdId, holdExposureId: holdId }
}

/** Full-anchor ACTIVE hold; unique per (anchor, reference) so exactly one hold exists. */
export async function insertHoldExposure(tx: any, input: {
  anchorId: string
  holdReference: string
  amountMinorUnits: bigint
  currency: string
  reason: string
}): Promise<ExposureInsertResult> {
  return insertExposureValidated(tx, {
    anchorId: input.anchorId,
    observedEvidenceReference: input.holdReference,
    amountMinorUnits: input.amountMinorUnits,
    currency: input.currency,
    sourceKind: 'hold',
    failureClass: input.reason,
    investigationState: 'OPEN',
    capacityState: 'ACTIVE',
  })
}

/**
 * Hold replacement with residual-capacity retention (INV-B4').
 * Requires a completeness attestation; without it the hold is retained
 * unchanged. With it, replacement exposures are inserted/validated first,
 * then the hold is narrowed to the unaccounted residual (or released when
 * the residual is zero), all in the caller's single transaction.
 */
export async function replaceHoldWithRefundExposures(tx: any, input: {
  anchorId: string
  holdReference: string
  currency: string
  capturedMinorUnits: bigint
  refundExposures: Array<{ reference: string; amountMinorUnits: bigint; sourceKind: string }>
  attestation: { complete: boolean; reference?: string }
}): Promise<{ held: 'retained' | 'residual' | 'released'; residualMinorUnits: bigint }> {
  const holdRows: any[] = await tx.$queryRawUnsafe(
    `SELECT "id","amountMinorUnits","capacityState" FROM "AnchorUnresolvedExposure"
     WHERE "anchorId" = $1 AND "observedEvidenceReference" = $2 FOR UPDATE`,
    input.anchorId,
    input.holdReference,
  )
  const hold = holdRows[0]

  if (!input.attestation.complete) {
    await ensureFullAnchorHold(tx, {
      anchorId: input.anchorId,
      reference: input.holdReference,
      amountMinorUnits: input.capturedMinorUnits,
      currency: input.currency,
      reason: 'EVIDENCE_INCOMPLETE',
    })
    return { held: 'retained', residualMinorUnits: input.capturedMinorUnits }
  }

  let accounted = 0n
  const insertedIds: string[] = []
  const seenReferences = new Map<string, { amountMinorUnits: bigint; sourceKind: string }>()
  for (const r of input.refundExposures) {
    const prior = seenReferences.get(r.reference)
    if (prior) {
      if (prior.amountMinorUnits !== r.amountMinorUnits || prior.sourceKind !== r.sourceKind) {
        await ensureFullAnchorHold(tx, {
          anchorId: input.anchorId,
          reference: `hold:refund-reference-conflict:${input.holdReference}`,
          amountMinorUnits: input.capturedMinorUnits,
          currency: input.currency,
          reason: 'EVIDENCE_CONFLICT',
        })
        return { held: 'retained', residualMinorUnits: input.capturedMinorUnits }
      }
      // The same Stripe refund can appear only once in the capacity total even
      // if the caller accidentally supplies a duplicate page row.
      continue
    }
    seenReferences.set(r.reference, { amountMinorUnits: r.amountMinorUnits, sourceKind: r.sourceKind })
    if (r.amountMinorUnits <= 0n) {
      await ensureFullAnchorHold(tx, {
        anchorId: input.anchorId,
        reference: `hold:refund-exposure-invalid:${input.holdReference}`,
        amountMinorUnits: input.capturedMinorUnits,
        currency: input.currency,
        reason: 'EVIDENCE_CONFLICT',
      })
      return { held: 'retained', residualMinorUnits: input.capturedMinorUnits }
    }
    const res = await insertExposureValidated(tx, {
      anchorId: input.anchorId,
      observedEvidenceReference: r.reference,
      amountMinorUnits: r.amountMinorUnits,
      currency: input.currency,
      sourceKind: r.sourceKind,
    })
    if (res.kind !== 'conflict') {
      insertedIds.push(res.exposureId)
      accounted += r.amountMinorUnits
    }
  }

  if (accounted > input.capturedMinorUnits) {
    await ensureFullAnchorHold(tx, {
      anchorId: input.anchorId,
      reference: `hold:refund-exposure-over-capacity:${input.holdReference}`,
      amountMinorUnits: input.capturedMinorUnits,
      currency: input.currency,
      reason: 'EVIDENCE_EXCEEDS_CAPTURED_CAPACITY',
    })
    if (hold?.id) {
      await tx.$queryRawUnsafe(
        `UPDATE "AnchorUnresolvedExposure"
         SET "capacityState" = 'ACTIVE', "exposureStatus" = 'ACTIVE',
             "amountMinorUnits" = $2, "investigationState" = 'OPEN',
             "failureClass" = 'EVIDENCE_EXCEEDS_CAPTURED_CAPACITY'
         WHERE "id" = $1`,
        hold.id, input.capturedMinorUnits.toString(),
      )
    }
    return { held: 'retained', residualMinorUnits: input.capturedMinorUnits }
  }

  const residual = input.capturedMinorUnits - accounted
  if (residual > 0n) {
    if (hold?.id) {
      await tx.$queryRawUnsafe(
        `UPDATE "AnchorUnresolvedExposure"
         SET "capacityState" = 'ACTIVE', "exposureStatus" = 'ACTIVE',
             "amountMinorUnits" = $2, "failureClass" = 'HOLD_RESIDUAL',
             "investigationState" = 'OPEN'
         WHERE "id" = $1`,
        hold.id, residual.toString(),
      )
    } else {
      await ensureFullAnchorHold(tx, {
        anchorId: input.anchorId,
        reference: input.holdReference,
        amountMinorUnits: residual,
        currency: input.currency,
        reason: 'HOLD_RESIDUAL_RECOVERED',
      })
    }
    return { held: 'residual', residualMinorUnits: residual }
  }

  if (hold?.id) {
    await tx.$queryRawUnsafe(
      `UPDATE "AnchorUnresolvedExposure"
       SET "capacityState" = 'RELEASED', "exposureStatus" = 'RESOLVED',
           "investigationState" = 'RESOLVED',
           "disposition" = 'COMPLETED_TO_REFUND_EXPOSURES',
           "dispositionReference" = $2,
           "resolvedAt" = now()
       WHERE "id" = $1`,
      hold.id,
      JSON.stringify({ exposures: insertedIds, attestation: input.attestation.reference ?? null }),
    )
  }
  return { held: 'released', residualMinorUnits: 0n }
}): Promise<{ held: 'retained' | 'residual' | 'released'; residualMinorUnits: bigint }> {
  if (!input.attestation.complete) {
    return { held: 'retained', residualMinorUnits: input.capturedMinorUnits }
  }
  const insertedIds: string[] = []
  let accounted = 0n
  for (const r of input.refundExposures) {
    const res = await insertExposureValidated(tx, {
      anchorId: input.anchorId,
      observedEvidenceReference: r.reference,
      amountMinorUnits: r.amountMinorUnits,
      currency: input.currency,
      sourceKind: r.sourceKind,
    })
    if (res.kind !== 'conflict') {
      insertedIds.push(res.exposureId)
      accounted += r.amountMinorUnits
    }
  }
  const holdRows: any[] = await tx.$queryRawUnsafe(
    `SELECT "id","amountMinorUnits" FROM "AnchorUnresolvedExposure"
     WHERE "anchorId" = $1 AND "observedEvidenceReference" = $2
       AND "capacityState" = 'ACTIVE' FOR UPDATE`,
    input.anchorId,
    input.holdReference,
  )
  const hold = holdRows[0]
  const residual = input.capturedMinorUnits - accounted
  if (!hold) return { held: 'released', residualMinorUnits: residual }
  if (residual > 0n) {
    await tx.$queryRawUnsafe(
      `UPDATE "AnchorUnresolvedExposure"
       SET "amountMinorUnits" = $2, "failureClass" = 'HOLD_RESIDUAL'
       WHERE "id" = $1`,
      hold.id,
      residual.toString(),
    )
    return { held: 'residual', residualMinorUnits: residual }
  }
  await tx.$queryRawUnsafe(
    `UPDATE "AnchorUnresolvedExposure"
     SET "capacityState" = 'RELEASED', "investigationState" = 'RESOLVED',
         "disposition" = 'COMPLETED_TO_REFUND_EXPOSURES',
         "dispositionReference" = $2,
         "resolvedAt" = now()
     WHERE "id" = $1`,
    hold.id,
    JSON.stringify({ exposures: insertedIds, attestation: input.attestation.reference ?? null }),
  )
  return { held: 'released', residualMinorUnits: 0n }
}
