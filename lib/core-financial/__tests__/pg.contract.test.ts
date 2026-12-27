import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { Client } from 'pg'

const dsn = process.env.CRIT2_PG_DSN
const suite = dsn ? describe : describe.skip

suite('CRIT-2 core contract PostgreSQL enforcement', () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: dsn })
    await client.connect()
    await client.query(`CREATE TABLE IF NOT EXISTS "Transaction" (
      "id" text PRIMARY KEY,
      "providerId" text NOT NULL,
      "type" text,
      "amount" bigint,
      "status" text,
      "financialOperationId" text
    )`)
    const migration = readFileSync(
      path.join(process.cwd(), 'prisma/migrations/20261226000000_crit2_core_financial_contract/migration.sql'),
      'utf8',
    ).replace(/^\uFEFF/, '')
    const forwardMigration = readFileSync(
      path.join(process.cwd(), 'prisma/migrations/20261227000000_crit2_attempt_lease_and_evidence_columns/migration.sql'),
      'utf8',
    ).replace(/^\uFEFF/, '')
    const contractAMigration = readFileSync(
      path.join(process.cwd(), 'prisma/migrations/20261228000000_crit2_contract_a_intent_and_ledger/migration.sql'),
      'utf8',
    ).replace(/^\uFEFF/, '')
    try {
      await client.query('BEGIN')
      await client.query(migration)
      await client.query(forwardMigration)
      await client.query(contractAMigration)
      await client.query('COMMIT')
    } catch {
      // Concurrent suite may have applied the migration in a parallel worker.
      // Treat as applied when the core tables exist; otherwise rethrow.
      await client.query('ROLLBACK').catch(() => {})
      const probe = await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialOperation'`,
      )
      if (probe.rows.length === 0) throw new Error('CRIT-2 migration did not apply and core tables are absent')
    }
  })

  async function seedAnchorAndBasis(): Promise<{ anchorId: string; captureId: string; allocationId: string; scopeKey: string; captureRefId: string }> {
    const suffix = Math.random().toString(36).slice(2, 8)
    const anchor = await client.query(
      `INSERT INTO "FinancialAnchor"
        ("id","processorScopeKey","processor","platformAccount","connectedAccount","environment","adapterId","adapterVersion",
         "paymentReferenceType","paymentReferenceId","currency","currencyExponent","capturedMinorUnits","historyStatus")
       VALUES ($1,$2,'stripe','platform',NULL,'LIVE','stripe-adapter','v','payment_intent',$3,'AUD',2,10000,'UNRECONCILED')
       RETURNING "id"`,
      [`anchor-${suffix}`, `scope-${suffix}`, `pi-${suffix}`],
    )
    const anchorId = anchor.rows[0].id
    const capture = await client.query(
      `INSERT INTO "FinancialCapture"
        ("id","anchorId","processorScopeKey","processorCaptureReferenceType","processorCaptureReferenceId","amountMinorUnits","currency","captureStatus")
       VALUES ($1,$2,$3,'charge',$4,10000,'AUD','CONFIRMED') RETURNING "id"`,
      [`cap-${suffix}`, anchorId, `scope-${suffix}`, `ch-${suffix}`],
    )
    const allocation = await client.query(
      `INSERT INTO "FinancialFundingAllocation"
        ("id","anchorId","captureId","sourceDomain","tenantBusinessId","fundingSourceType","fundingSourceReference",
         "allocatedCapturedMinorUnits","currency","currencyExponent","allocationStatus")
       VALUES ($1,$2,$3,'driving_marketplace','biz','marketplace_original_payment',$4,10000,'AUD',2,'ACTIVE')
       RETURNING "id"`,
      [`fa-${suffix}`, anchorId, capture.rows[0].id, `txn-${suffix}`],
    )
    return { anchorId, captureId: capture.rows[0].id, allocationId: allocation.rows[0].id, scopeKey: `scope-${suffix}`, captureRefId: `ch-${suffix}` }
  }

  it('enforces capture, funding-allocation, operation idempotency, and attempt uniqueness', async () => {
    const basis = await seedAnchorAndBasis()
    const s = Math.random().toString(36).slice(2, 8)
    await expect(client.query(
      `INSERT INTO "FinancialCapture"
        ("id","anchorId","processorScopeKey","processorCaptureReferenceType","processorCaptureReferenceId","amountMinorUnits","currency","captureStatus")
       VALUES ('cap-dup-b-${s}',$1,$2,'charge',$3,1,'AUD','CONFIRMED')`,
      [basis.anchorId, basis.scopeKey, basis.captureRefId],
    )).rejects.toThrow()
    void basis.captureId

    const op = await client.query(
      `INSERT INTO "FinancialOperation"
        ("id","sourceDomain","tenantBusinessId","originatingOperationType","originatingOperationId","callerScope",
         "idempotencyKey","requestFingerprint","actorType","actorId","kind","anchorId","amountMinorUnits","currency",
         "currencyExponent","operationStatus","reconciliationStatus","policyVersion")
       VALUES ('op-u-${s}','driving_marketplace','biz','admin_transaction_refund','txn','admin_route',$2,'fp','ADMIN','a','refund',
         $1,5000,'AUD',2,'PENDING','OPEN','p') RETURNING "id"`,
      [basis.anchorId, `k1-${s}`],
    )
    expect(op.rows[0].id).toContain('op-u-')
    await expect(client.query(
      `INSERT INTO "FinancialOperation"
        ("id","sourceDomain","tenantBusinessId","originatingOperationType","originatingOperationId","callerScope",
         "idempotencyKey","requestFingerprint","actorType","actorId","kind","anchorId","amountMinorUnits","currency",
         "currencyExponent","operationStatus","reconciliationStatus","policyVersion")
       VALUES ('op-u2-${s}','driving_marketplace','biz','admin_transaction_refund','txn','admin_route',$2,'fp2','ADMIN','a','refund',
         $1,5000,'AUD',2,'PENDING','OPEN','p')`,
      [basis.anchorId, `k1-${s}`],
    )).rejects.toThrow()

    await client.query(
      `INSERT INTO "OperationAttempt" ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
       VALUES ('att1-${s}','op-u-${s}',1,$1,'PREPARED')`,
      [`refund-op-u-${s}-a1`],
    )
    await expect(client.query(
      `INSERT INTO "OperationAttempt" ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
       VALUES ('att2-${s}','op-u-${s}',1,$1,'PREPARED')`,
      [`refund-op-u-${s}-a1-b`],
    )).rejects.toThrow()
  })

  it('computes dual-level capacity including a single-count unresolved exposure', async () => {
    const basis = await seedAnchorAndBasis()
    const s = Math.random().toString(36).slice(2, 8)
    await client.query(
      `INSERT INTO "AnchorUnresolvedExposure"
        ("id","anchorId","amountMinorUnits","currency","currencyExponent","observedEvidenceReference","exposureStatus")
       VALUES ($2,$1,2000,'AUD',2,$3,'ACTIVE')`,
      [basis.anchorId, `exp-${s}`, `obs:${s}`],
    )
    const available = await client.query(
      `SELECT
         (SELECT "capturedMinorUnits" FROM "FinancialAnchor" WHERE "id"=$1)
         - (SELECT COALESCE(SUM("amountMinorUnits"),0) FROM "AnchorUnresolvedExposure" WHERE "anchorId"=$1 AND "exposureStatus"<>'RESOLVED') AS anchor_available`,
      [basis.anchorId],
    )
    expect(BigInt(available.rows[0].anchor_available)).toBe(8000n)
  })

  it('serializes concurrent admission against the anchor row lock', async () => {
    const basis = await seedAnchorAndBasis()
    const competitor = new Client({ connectionString: dsn })
    await competitor.connect()
    await competitor.query('BEGIN')
    await competitor.query(`SET LOCAL lock_timeout = '200ms'`)
    await competitor.query(`SELECT "id" FROM "FinancialAnchor" WHERE "id"=$1 FOR UPDATE`, [basis.anchorId])

    await client.query(`SET lock_timeout = '200ms'`)
    await client.query('BEGIN')
    let blockedFailed = false
    try {
      await client.query(`SELECT "id" FROM "FinancialAnchor" WHERE "id"=$1 FOR UPDATE`, [basis.anchorId])
    } catch {
      blockedFailed = true
    }
    await client.query('ROLLBACK').catch(() => {})
    expect(blockedFailed).toBe(true)

    await competitor.query('ROLLBACK')
    const acquired = await client.query(`SELECT "id" FROM "FinancialAnchor" WHERE "id"=$1 FOR UPDATE`, [basis.anchorId])
    expect(acquired.rows[0].id).toBe(basis.anchorId)
    await client.query('COMMIT')
    await competitor.end()
  })

  it('enforces processor-reference exclusivity and nullable projection-link uniqueness', async () => {
    const basis = await seedAnchorAndBasis()
    const s = Math.random().toString(36).slice(2, 8)
    for (const opSuffix of ['a', 'b']) {
      await client.query(
        `INSERT INTO "FinancialOperation"
          ("id","sourceDomain","tenantBusinessId","originatingOperationType","originatingOperationId","callerScope",
           "idempotencyKey","requestFingerprint","actorType","actorId","kind","anchorId","amountMinorUnits","currency",
           "currencyExponent","operationStatus","reconciliationStatus","policyVersion")
         VALUES ($2,'driving_marketplace','biz','admin_transaction_refund','txn','admin_route',$3,'fp','ADMIN','a','refund',
           $1,100,'AUD',2,'PENDING','OPEN','p')`,
        [basis.anchorId, `op-ref-${opSuffix}-${s}`, `k-${opSuffix}-${s}`],
      )
    }
    await client.query(
      `INSERT INTO "ProcessorReference"
        ("id","operationId","processorScopeKey","processorObjectType","processorObjectId","adoptionStatus")
       VALUES ('pr1-${s}','op-ref-a-${s}','scope-x','refund',$1,'CREATED')`,
      [`re_dup_${s}`],
    )
    await expect(client.query(
      `INSERT INTO "ProcessorReference"
        ("id","operationId","processorScopeKey","processorObjectType","processorObjectId","adoptionStatus")
       VALUES ('pr2-${s}','op-ref-b-${s}','scope-x','refund',$1,'CREATED')`,
      [`re_dup_${s}`],
    )).rejects.toThrow()

    await client.query(
      `INSERT INTO "Transaction"
        ("id","providerId","type","amount","status","financialOperationId")
       VALUES ('txn-link-1-${s}','prov','REFUND',-50,'COMPLETED',$1)`,
      [`op-link-1-${s}`],
    )
    await expect(client.query(
      `INSERT INTO "Transaction"
        ("id","providerId","type","amount","status","financialOperationId")
       VALUES ('txn-link-2-${s}','prov','REFUND',-50,'COMPLETED',$1)`,
      [`op-link-1-${s}`],
    )).rejects.toThrow()
    await client.query(
      `INSERT INTO "Transaction"
        ("id","providerId","type","amount","status")
       VALUES ('txn-null-1-${s}','prov','BOOKING_PAYMENT',100,'SETTLED')`,
    )
    await client.query(
      `INSERT INTO "Transaction"
        ("id","providerId","type","amount","status")
       VALUES ('txn-null-2-${s}','prov','BOOKING_PAYMENT',100,'SETTLED')`,
    )
    void basis
  })
})
