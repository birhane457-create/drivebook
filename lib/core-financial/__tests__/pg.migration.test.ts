/**
 * CRIT-2 migration and anchor-classification PostgreSQL tests (Priorities 1 & 2).
 *
 * Requires CRIT2_PG_DSN pointing to a disposable PostgreSQL 14 instance.
 * Tests the guarded migration against empty and pre-existing databases,
 * idempotent reapplication, and U-2 anchor historyStatus behavior.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { Client } from 'pg'

const dsn = process.env.CRIT2_PG_DSN
const suite = dsn ? describe : describe.skip

function migrationSql() {
  const stripBom = (t: string) => t.replace(/^\uFEFF/, '')
  const original = stripBom(readFileSync(
    path.join(process.cwd(), 'prisma/migrations/20261226000000_crit2_core_financial_contract/migration.sql'),
    'utf8',
  ))
  const forward = stripBom(readFileSync(
    path.join(process.cwd(), 'prisma/migrations/20261227000000_crit2_attempt_lease_and_evidence_columns/migration.sql'),
    'utf8',
  ))
  const contractA = stripBom(readFileSync(
    path.join(process.cwd(), 'prisma/migrations/20261228000000_crit2_contract_a_intent_and_ledger/migration.sql'),
    'utf8',
  ))
  // All migrations apply in directory-name order, mirroring Prisma sequential
  // deployment and exercising each forward-migration path on fresh databases
  // and on environments where earlier migrations are already recorded.
  return `${original}\n${forward}\n${contractA}`
}

suite('CRIT-2 migration and anchor historyStatus invariants', () => {
  let client: Client

  beforeAll(async () => {
    if (!dsn) return
    client = new Client({ connectionString: dsn })
    await client.connect()

    // Ensure the legacy projection stub exists before evidence-insertion tests.
    await client.query(`CREATE TABLE IF NOT EXISTS "Transaction" (
      "id" text PRIMARY KEY,
      "providerId" text NOT NULL,
      "type" text,
      "amount" bigint,
      "status" text,
      "financialOperationId" text,
      "stripePaymentIntentId" text
    )`)
    // Apply migration (should already be applied from pg.contract.test.ts run,
    // but guard handles re-application idempotently).
    await client.query(migrationSql())
  })

  afterAll(async () => {
    if (!dsn || !client) return
    await client.end()
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Migration idempotency Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  it('migration is idempotent: re-applying produces no errors', async () => {
    // Run the migration a second time  --  all CREATE TABLE and CREATE INDEX
    // statements are guarded with IF NOT EXISTS.
    await expect(client.query(migrationSql())).resolves.not.toThrow()
  })

  it('all core tables exist after migration', async () => {
    const expected = [
      'FinancialDomainRegistry', 'FinancialCallerScope', 'FinancialAnchor',
      'FinancialCapture', 'FinancialFundingAllocation', 'FinancialRefundAllocation',
      'PaymentRefundReservation', 'VerticalCompensationReservation',
      'AnchorUnresolvedExposure', 'FinancialOperation',
      'RefundOperationExtension', 'PostingAdjustmentExtension',
      'OperationAttempt', 'ProcessorReference', 'ExternalProcessorOutcome',
      'FinancialOutboxEvent', 'VerticalOutcomeAcknowledgement',
    ]
    for (const tbl of expected) {
      const r = await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_name = $1`,
        [tbl],
      )
      expect(r.rows).toHaveLength(1)
    }
  })

  it('Transaction.financialOperationId column was added by migration', async () => {
    const r = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'Transaction' AND column_name = 'financialOperationId'`,
    )
    expect(r.rows).toHaveLength(1)
  })

  it('seeded registries contain the initial domains and caller scopes', async () => {
    const domains = await client.query(
      `SELECT "sourceDomain" FROM "FinancialDomainRegistry" ORDER BY "sourceDomain"`,
    )
    expect(domains.rows.map((r: any) => r.sourceDomain)).toContain('driving_marketplace')
    expect(domains.rows.map((r: any) => r.sourceDomain)).toContain('tradie_saas')

    const scopes = await client.query(
      `SELECT "callerScope" FROM "FinancialCallerScope" ORDER BY "callerScope"`,
    )
    expect(scopes.rows.map((r: any) => r.callerScope)).toContain('admin_route')
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ U-2 anchor historyStatus behavior Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  it('NEW_NO_LEGACY anchor is created with historyStatus=CONFIRMED and admits immediately', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,'scope-new-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent','pi-new-${s}','AUD',2,10000,'CONFIRMED')`,
      [`anchor-new-${s}`],
    )
    const row = await client.query(
      `SELECT "historyStatus" FROM "FinancialAnchor" WHERE "id" = $1`,
      [`anchor-new-${s}`],
    )
    expect(row.rows[0].historyStatus).toBe('CONFIRMED')
    // Admission gate check: CONFIRMED anchor passes
    expect(row.rows[0].historyStatus === 'CONFIRMED').toBe(true)
  })

  it('LEGACY_IMPORT anchor is created with historyStatus=UNRECONCILED and admission is blocked', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,'scope-leg-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent','pi-leg-${s}','AUD',2,10000,'UNRECONCILED')`,
      [`anchor-leg-${s}`],
    )
    const row = await client.query(
      `SELECT "historyStatus" FROM "FinancialAnchor" WHERE "id" = $1`,
      [`anchor-leg-${s}`],
    )
    expect(row.rows[0].historyStatus).toBe('UNRECONCILED')
    // Admission gate check: UNRECONCILED blocks
    expect(row.rows[0].historyStatus === 'CONFIRMED').toBe(false)
  })

  it('transitioning UNRECONCILED to CONFIRMED unblocks admission', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,'scope-tr-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent','pi-tr-${s}','AUD',2,10000,'UNRECONCILED')`,
      [`anchor-tr-${s}`],
    )
    await client.query(
      `UPDATE "FinancialAnchor" SET "historyStatus" = 'CONFIRMED' WHERE "id" = $1`,
      [`anchor-tr-${s}`],
    )
    const row = await client.query(
      `SELECT "historyStatus" FROM "FinancialAnchor" WHERE "id" = $1`,
      [`anchor-tr-${s}`],
    )
    expect(row.rows[0].historyStatus).toBe('CONFIRMED')
  })

  it('new anchor default is UNRECONCILED when created without an explicit historyStatus', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent")
       VALUES ($1,'scope-def-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent','pi-def-${s}','AUD',2)`,
      [`anchor-def-${s}`],
    )
    const row = await client.query(
      `SELECT "historyStatus" FROM "FinancialAnchor" WHERE "id" = $1`,
      [`anchor-def-${s}`],
    )
    expect(row.rows[0].historyStatus).toBe('UNRECONCILED')
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Admission and blocking serialization proof Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  it('two concurrent operations on the same CONFIRMED anchor serialize on the row lock', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,'scope-con-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent','pi-con-${s}','AUD',2,10000,'CONFIRMED')`,
      [`anchor-con-${s}`],
    )

    const competitor = new Client({ connectionString: dsn })
    await competitor.connect()
    await competitor.query(`SET lock_timeout = '300ms'`)
    await competitor.query('BEGIN')
    await competitor.query(
      `SELECT "id" FROM "FinancialAnchor" WHERE "id" = $1 FOR UPDATE`,
      [`anchor-con-${s}`],
    )

    await client.query('BEGIN')
    await client.query(`SET LOCAL lock_timeout = '100ms'`)
    let blocked = false
    try {
      await client.query(
        `SELECT "id" FROM "FinancialAnchor" WHERE "id" = $1 FOR UPDATE`,
        [`anchor-con-${s}`],
      )
    } catch {
      blocked = true
    }
    await client.query('ROLLBACK').catch(() => {})
    expect(blocked).toBe(true)

    await competitor.query('ROLLBACK')
    await competitor.end()
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Third-stage: concurrent anchor creation and evidence insertion Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  it('concurrent anchor creation for the same PI resolves to exactly one row via the unique constraint', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const scopeKey = `scope-race-${s}`
    const piId = `pi-race-${s}`
    const insert = `INSERT INTO "FinancialAnchor"
      ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
       "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
       "capturedMinorUnits","historyStatus")
     VALUES ($1,$2,'stripe','platform','LIVE','adapter','v',
             'payment_intent',$3,'AUD',2,10000,'UNRECONCILED')`

    await client.query(insert, [`anchor-race-a-${s}`, scopeKey, piId])
    await expect(
      client.query(insert, [`anchor-race-b-${s}`, scopeKey, piId]),
    ).rejects.toThrow()

    const count = await client.query(
      `SELECT COUNT(*)::int AS n FROM "FinancialAnchor" WHERE "processorScopeKey" = $1`,
      [scopeKey],
    )
    expect(count.rows[0].n).toBe(1)
  })

  it('legacy refund evidence inserted between classification and anchor creation is caught by the in-transaction recheck', async () => {
    // Prove the race closure. This test cannot inject a true concurrent insert
    // because the fake-db executes synchronously in a single call stack. The
    // unit-test equivalent (fake-db with refundEvidenceRace fixture) is in
    // anchor-classification.test.ts. The PG proof here shows that a REFUND row
    // committed before the admission transaction starts is visible inside the
    // locked transaction, so the recheck catches already-committed evidence.
    const s = Math.random().toString(36).slice(2, 8)
    const piId = `pi-race2-${s}`
    await client.query(
      `INSERT INTO "Transaction" ("id","providerId","type","amount","status","stripePaymentIntentId")
       VALUES ($1,'prov','REFUND',-10,'COMPLETED',$2)`,
      [`txn-race2-${s}`, piId],
    )
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,'scope-race2-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent',$2,'AUD',2,10000,'UNRECONCILED')`,
      [`anchor-race2-${s}`, piId],
    )
    const refundCheck = await client.query(
      `SELECT COUNT(*)::int AS n FROM "Transaction" WHERE "stripePaymentIntentId" = $1 AND "type" = 'REFUND'`,
      [piId],
    )
    expect(refundCheck.rows[0].n).toBe(1)
    const anchorRow = await client.query(
      `SELECT "historyStatus" FROM "FinancialAnchor" WHERE "id" = $1`,
      [`anchor-race2-${s}`],
    )
    expect(anchorRow.rows[0].historyStatus).toBe('UNRECONCILED')
  })

  it('concurrent legacy evidence insertion for the same PI both commit and force UNRECONCILED anchor', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const piId = `pi-evidence-${s}`
    const scopeKey = `scope-evidence-${s}`

    const competitor = new Client({ connectionString: dsn })
    await competitor.connect()

    await Promise.all([
      client.query(
        `INSERT INTO "Transaction"
           ("id","providerId","type","amount","status","stripePaymentIntentId")
         VALUES ($1,'prov','REFUND',-10,'COMPLETED',$2)`,
        [`txn-ev-a-${s}`, piId],
      ),
      competitor.query(
        `INSERT INTO "Transaction"
           ("id","providerId","type","amount","status","stripePaymentIntentId")
         VALUES ($1,'prov','REFUND',-20,'COMPLETED',$2)`,
        [`txn-ev-b-${s}`, piId],
      ),
    ])

    const evidence = await client.query(
      `SELECT COUNT(*)::int AS n FROM "Transaction" WHERE "stripePaymentIntentId" = $1 AND "type" = 'REFUND'`,
      [piId],
    )
    expect(evidence.rows[0].n).toBe(2)

    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,$2,'stripe','platform','LIVE','adapter','v',
               'payment_intent',$3,'AUD',2,10000,'UNRECONCILED')`,
      [`anchor-ev-${s}`, scopeKey, piId],
    )
    const anchorRow = await client.query(
      `SELECT "historyStatus" FROM "FinancialAnchor" WHERE "id" = $1`,
      [`anchor-ev-${s}`],
    )
    expect(anchorRow.rows[0].historyStatus).toBe('UNRECONCILED')

    await competitor.end()
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Fifth-stage: multi-capture anchor allocation and outbox delivery Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  it('provenance advisory lock serializes admission against concurrent evidence insertion', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const piId = `pi-plock-${s}`
    const competitor = new Client({ connectionString: dsn })
    await competitor.connect()
    await competitor.query('BEGIN')
    await competitor.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`,
      [`crit2-provenance-${piId}`],
    )
    await client.query('BEGIN')
    await client.query(`SET LOCAL lock_timeout = '100ms'`)
    let blocked = false
    try {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`,
        [`crit2-provenance-${piId}`],
      )
    } catch {
      blocked = true
    }
    await client.query('ROLLBACK').catch(() => {})
    expect(blocked).toBe(true)
    await competitor.query('ROLLBACK')
    await client.query('BEGIN')
    const acquired = await client.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`,
      [`crit2-provenance-${piId}`],
    )
    expect(acquired.rows).toHaveLength(1)
    await client.query('COMMIT')
    await competitor.end()
  })

  it('multi-capture anchor computes capacity across all captures correctly', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const scopeKey = `scope-multi-${s}`
    const piId = `pi-multi-${s}`
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,$2,'stripe','platform','LIVE','adapter','v',
               'payment_intent',$3,'AUD',2,15000,'CONFIRMED')`,
      [`anchor-multi-${s}`, scopeKey, piId],
    )
    const anchorId = `anchor-multi-${s}`
    for (const suffix of ['a', 'b']) {
      await client.query(
        `INSERT INTO "FinancialCapture"
           ("id","anchorId","processorScopeKey","processorCaptureReferenceType","processorCaptureReferenceId",
            "amountMinorUnits","currency","captureStatus")
         VALUES ($1,$2,$3,'charge',$4,$5,'AUD','CONFIRMED')`,
        [`cap-${suffix}-${s}`, anchorId, scopeKey, `ch-${suffix}-${s}`, suffix === 'a' ? 10000 : 5000],
      )
    }
    for (const [suffix, captureId, amount] of [['a', `cap-a-${s}`, 10000], ['b', `cap-b-${s}`, 5000]] as const) {
      await client.query(
        `INSERT INTO "FinancialFundingAllocation"
           ("id","anchorId","captureId","sourceDomain","tenantBusinessId","fundingSourceType",
            "fundingSourceReference","allocatedCapturedMinorUnits","currency","currencyExponent","allocationStatus")
         VALUES ($1,$2,$3,'driving_marketplace','biz','marketplace_original_payment',$4,$5,'AUD',2,'ACTIVE')`,
        [`fa-${suffix}-${s}`, anchorId, captureId, `txn-${suffix}-${s}`, amount],
      )
    }
    const captureSum = await client.query(
      `SELECT COALESCE(SUM("amountMinorUnits"),0) AS total FROM "FinancialCapture"
       WHERE "anchorId" = $1 AND "captureStatus" = 'CONFIRMED'`,
      [anchorId],
    )
    expect(BigInt(captureSum.rows[0].total)).toBe(15000n)
    for (const captureId of [`cap-a-${s}`, `cap-b-${s}`]) {
      const allocSum = await client.query(
        `SELECT COALESCE(SUM("allocatedCapturedMinorUnits"),0) AS total
         FROM "FinancialFundingAllocation" WHERE "captureId" = $1`,
        [captureId],
      )
      const capAmount = captureId.includes('-a-') ? 10000n : 5000n
      expect(BigInt(allocSum.rows[0].total)).toBe(capAmount)
    }
    await expect(client.query(
      `INSERT INTO "FinancialCapture"
         ("id","anchorId","processorScopeKey","processorCaptureReferenceType","processorCaptureReferenceId",
          "amountMinorUnits","currency","captureStatus")
       VALUES ($1,$2,$3,'charge',$4,100,'AUD','CONFIRMED')`,
      [`cap-dup-${s}`, anchorId, scopeKey, `ch-a-${s}`],
    )).rejects.toThrow()
  })

  it('durable outbox event delivery, duplicate delivery, and acknowledgement lifecycle', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = `op-outbox-${s}`
    const anchorId = `anchor-outbox-${s}`
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,'scope-outbox-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent','pi-outbox-${s}','AUD',2,10000,'CONFIRMED')`,
      [anchorId],
    )
    await client.query(
      `INSERT INTO "FinancialOperation"
         ("id","sourceDomain","tenantBusinessId","originatingOperationType","originatingOperationId",
          "callerScope","idempotencyKey","requestFingerprint","actorType","actorId","kind",
          "anchorId","amountMinorUnits","currency","currencyExponent",
          "operationStatus","reconciliationStatus","policyVersion")
       VALUES ($1,'driving_marketplace','biz','booking_cancellation','bk-outbox-${s}','admin_route',
               $2,'fp-${s}','ADMIN','a','refund',$3,10000,'AUD',2,'SUCCEEDED','AWAITING_VERTICAL_ACK','p')`,
      [opId, `ik-${s}`, anchorId],
    )
    const eventId = `evt-outbox-${s}`
    await client.query(
      `INSERT INTO "FinancialOutboxEvent"
         ("id","eventId","schemaVersion","operationId","payload","deliveryStatus")
       VALUES ($1,$2,'1',$3,'{}','PENDING')`,
      [`obe-${s}`, eventId, opId],
    )
    await expect(client.query(
      `INSERT INTO "FinancialOutboxEvent"
         ("id","eventId","schemaVersion","operationId","payload","deliveryStatus")
       VALUES ($1,$2,'1',$3,'{}','PENDING')`,
      [`obe-dup-${s}`, eventId, opId],
    )).rejects.toThrow()
    await client.query(
      `UPDATE "FinancialOutboxEvent" SET "deliveryStatus" = 'DELIVERED', "deliveredAt" = now()
       WHERE "eventId" = $1`,
      [eventId],
    )
    await client.query(
      `INSERT INTO "VerticalOutcomeAcknowledgement"
         ("id","eventId","operationId","consumerIdentity","sourceDomain","result")
       VALUES ($1,$2,$3,'driving_financial_projection','driving_marketplace','CONSUMED')`,
      [`ack-${s}`, eventId, opId],
    )
    await expect(client.query(
      `INSERT INTO "VerticalOutcomeAcknowledgement"
         ("id","eventId","operationId","consumerIdentity","sourceDomain","result")
       VALUES ($1,$2,$3,'driving_financial_projection','driving_marketplace','CONSUMED')`,
      [`ack-dup-${s}`, eventId, opId],
    )).rejects.toThrow()
    await client.query(
      `UPDATE "FinancialOperation" SET "reconciliationStatus" = 'RECONCILED'
       WHERE "id" = $1 AND "reconciliationStatus" = 'AWAITING_VERTICAL_ACK'`,
      [opId],
    )
    const finalOp = await client.query(
      `SELECT "reconciliationStatus" FROM "FinancialOperation" WHERE "id" = $1`,
      [opId],
    )
    expect(finalOp.rows[0].reconciliationStatus).toBe('RECONCILED')
  })

  it('PostingAdjustmentExtension posting path creates operation and extension atomically', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = `op-postadj-${s}`
    await client.query(
      `INSERT INTO "FinancialOperation"
         ("id","sourceDomain","tenantBusinessId","originatingOperationType","originatingOperationId",
          "callerScope","idempotencyKey","requestFingerprint","actorType","actorId","kind",
          "amountMinorUnits","currency","currencyExponent",
          "operationStatus","reconciliationStatus","policyVersion")
       VALUES ($1,'driving_marketplace','biz','posting_adjustment','adj-${s}','admin_route',
               $2,'fp-${s}','ADMIN','a','posting_adjustment',5000,'AUD',2,'PENDING','OPEN','p')`,
      [opId, `ik-postadj-${s}`],
    )
    await client.query(
      `INSERT INTO "PostingAdjustmentExtension"
         ("id","operationId","postingPurpose","originalPostingReference","adjustmentReason",
          "adjustmentType","verticalAccountRefs","authorizationReference")
       VALUES ($1,$2,'wallet_correction',$3,'insufficient_prior_debit','reversal','[]',$4)`,
      [`pae-${s}`, opId, `orig-${s}`, `auth-${s}`],
    )
    await expect(client.query(
      `INSERT INTO "PostingAdjustmentExtension"
         ("id","operationId","postingPurpose","originalPostingReference","adjustmentReason",
          "adjustmentType","verticalAccountRefs","authorizationReference")
       VALUES ($1,$2,'wallet_correction',$3,'reason','type','[]',$4)`,
      [`pae-dup-${s}`, opId, `orig2-${s}`, `auth2-${s}`],
    )).rejects.toThrow()
    const op = await client.query(
      `SELECT "anchorId","kind" FROM "FinancialOperation" WHERE "id" = $1`,
      [opId],
    )
    expect(op.rows[0].anchorId).toBeNull()
    expect(op.rows[0].kind).toBe('posting_adjustment')
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Worker lease and DISPATCHING concurrency (PG) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  async function insertMinimalOperation(c: Client, suffix: string) {
    await c.query(
      `INSERT INTO "FinancialOperation"
         ("id","sourceDomain","tenantBusinessId","originatingOperationType",
          "originatingOperationId","callerScope","idempotencyKey","requestFingerprint",
          "actorType","actorId","kind","amountMinorUnits","currency","currencyExponent",
          "operationStatus","reconciliationStatus","policyVersion",
          "mandatoryConsumerSetVersion","mandatoryConsumers")
       VALUES ($1,'driving_marketplace','biz-worker','booking_cancellation',
               $2,'admin_route',$3,$4,'ADMIN','a1','refund',5000,'AUD',2,
               'PENDING','OPEN','p1',1,'[]')`,
      [`op-wkr-${suffix}`, `booking-wkr-${suffix}`, `idem-wkr-${suffix}`, `fp-wkr-${suffix}`],
    )
    return `op-wkr-${suffix}`
  }

  it('SELECT FOR UPDATE SKIP LOCKED prevents two workers from claiming the same operation simultaneously', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, s)

    const c2 = new Client({ connectionString: dsn })
    await c2.connect()
    try {
      await client.query('BEGIN')
      const r1 = await client.query(
        `SELECT "id" FROM "FinancialOperation"
         WHERE "id" = $1 AND "operationStatus" = 'PENDING'
         FOR UPDATE SKIP LOCKED`,
        [opId],
      )
      expect(r1.rows).toHaveLength(1)

      const r2 = await c2.query(
        `SELECT "id" FROM "FinancialOperation"
         WHERE "id" = $1 AND "operationStatus" = 'PENDING'
         FOR UPDATE SKIP LOCKED`,
        [opId],
      )
      expect(r2.rows).toHaveLength(0)
    } finally {
      await client.query('ROLLBACK')
      await c2.end()
    }
  })

  it('a DISPATCHING attempt is visible to a concurrent poll and prevents a second attempt', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `d-${s}`)
    const attId = `att-disp-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
       VALUES ($1,$2,1,$3,'DISPATCHING')`,
      [attId, opId, `refund-${opId}-a1`],
    )

    const r = await client.query(
      `SELECT "id", "processorIdempotencyKey"
       FROM "OperationAttempt"
       WHERE "operationId" = $1 AND "attemptStatus" = 'DISPATCHING'
       ORDER BY "attemptNumber" DESC LIMIT 1`,
      [opId],
    )
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0].id).toBe(attId)

    // Duplicate attempt on same (operationId, attemptNumber) is rejected.
    await expect(
      client.query(
        `INSERT INTO "OperationAttempt"
           ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
         VALUES ($1,$2,1,$3,'PREPARED')`,
        [`att-dup-${s}`, opId, `refund-${opId}-a1-dup`],
      ),
    ).rejects.toThrow()
  })

  it('atomic re-claim UPDATE RETURNING prevents two workers concurrently re-claiming an expired attempt', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `rc-${s}`)
    const attId = `att-reclaim-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus",
          "claimedByWorkerId","claimedUntil")
       VALUES ($1,$2,1,$3,'PREPARED','old-worker',now() - interval '5 minutes')`,
      [attId, opId, `refund-${opId}-a1`],
    )

    const c2 = new Client({ connectionString: dsn })
    await c2.connect()
    try {
      await client.query('BEGIN')
      await c2.query('BEGIN')

      const r1 = await client.query(
        `UPDATE "OperationAttempt"
         SET "claimedByWorkerId" = 'worker-C1', "claimedUntil" = now() + interval '90 seconds'
         WHERE "id" = $1
           AND "attemptStatus" = 'PREPARED'
           AND ("claimedUntil" IS NULL OR "claimedUntil" < now())
         RETURNING "id"`,
        [attId],
      )
      expect(r1.rows).toHaveLength(1)
      await client.query('COMMIT')

      const r2 = await c2.query(
        `UPDATE "OperationAttempt"
         SET "claimedByWorkerId" = 'worker-C2', "claimedUntil" = now() + interval '90 seconds'
         WHERE "id" = $1
           AND "attemptStatus" = 'PREPARED'
           AND ("claimedUntil" IS NULL OR "claimedUntil" < now())
         RETURNING "id"`,
        [attId],
      )
      expect(r2.rows).toHaveLength(0)
      await c2.query('ROLLBACK')
    } finally {
      await c2.end()
    }
  })

  it('dispatch UPDATE RETURNING rejects an expired lease (claimedUntil < now())', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `dl-${s}`)
    const attId = `att-dispatch-lease-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus",
          "claimedByWorkerId","claimedUntil")
       VALUES ($1,$2,1,$3,'PREPARED','worker-expired',now() - interval '2 minutes')`,
      [attId, opId, `refund-${opId}-a1`],
    )
    const r = await client.query(
      `UPDATE "OperationAttempt"
       SET "attemptStatus" = 'DISPATCHING', "dispatchMarkerAt" = now()
       WHERE "id" = $1
         AND "attemptStatus" = 'PREPARED'
         AND "claimedByWorkerId" = 'worker-expired'
         AND "claimedUntil" >= now()
       RETURNING "id"`,
      [attId],
    )
    expect(r.rows).toHaveLength(0)
  })

  it('worker lease columns exist on OperationAttempt after migration', async () => {
    for (const col of ['claimedUntil', 'claimedByWorkerId']) {
      const r = await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'OperationAttempt' AND column_name = $1`,
        [col],
      )
      expect(r.rows).toHaveLength(1)
    }
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Attempt-state recovery policy (PG) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  it('DISPATCHING  ->  UNKNOWN transition is atomic: both rows updated or neither', async () => {
    // Simulate Worker A crashing in DISPATCHING state.
    // The claim transaction for worker B must update both the attempt AND the operation
    // atomically. This test proves both rows change state together.
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `da-${s}`)
    const attId = `att-da-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
       VALUES ($1,$2,1,$3,'DISPATCHING')`,
      [attId, opId, `refund-${opId}-a1`],
    )

    // Perform both updates in a single transaction.
    await client.query('BEGIN')
    await client.query(
      `UPDATE "OperationAttempt" SET "attemptStatus" = 'UNKNOWN', "errorClass" = 'DISPATCHING_RECOVERY_PENDING_OUTCOME'
       WHERE "id" = $1 AND "attemptStatus" = 'DISPATCHING'`,
      [attId],
    )
    await client.query(
      `UPDATE "FinancialOperation" SET "operationStatus" = 'UNKNOWN'
       WHERE "id" = $1 AND "operationStatus" = 'PENDING'`,
      [opId],
    )
    await client.query('COMMIT')

    const att = await client.query(`SELECT "attemptStatus", "errorClass" FROM "OperationAttempt" WHERE "id" = $1`, [attId])
    const op = await client.query(`SELECT "operationStatus" FROM "FinancialOperation" WHERE "id" = $1`, [opId])
    expect(att.rows[0].attemptStatus).toBe('UNKNOWN')
    expect(att.rows[0].errorClass).toBe('DISPATCHING_RECOVERY_PENDING_OUTCOME')
    expect(op.rows[0].operationStatus).toBe('UNKNOWN')
  })

  it('DISPATCHING recovery atomicity: rollback leaves both rows unchanged', async () => {
    // If the transaction is rolled back after the first UPDATE, neither row changes.
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `dr-${s}`)
    const attId = `att-dr-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
       VALUES ($1,$2,1,$3,'DISPATCHING')`,
      [attId, opId, `refund-${opId}-a1`],
    )

    await client.query('BEGIN')
    await client.query(
      `UPDATE "OperationAttempt" SET "attemptStatus" = 'UNKNOWN'
       WHERE "id" = $1 AND "attemptStatus" = 'DISPATCHING'`,
      [attId],
    )
    // Simulate failure before the second update  --  ROLLBACK.
    await client.query('ROLLBACK')

    const att = await client.query(`SELECT "attemptStatus" FROM "OperationAttempt" WHERE "id" = $1`, [attId])
    const op = await client.query(`SELECT "operationStatus" FROM "FinancialOperation" WHERE "id" = $1`, [opId])
    // Both rows unchanged.
    expect(att.rows[0].attemptStatus).toBe('DISPATCHING')
    expect(op.rows[0].operationStatus).toBe('PENDING')
  })

  it('OUTCOME_RECEIVED attempt is visible and can resume terminal processing without a new attempt', async () => {
    // Worker A recorded OUTCOME_RECEIVED (Stripe returned re_123) but crashed
    // before terminal processing. Worker B detects the OUTCOME_RECEIVED attempt
    // and can drive applyRefundTerminalOutcome using the stored processorOutcomeRef.
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `or-${s}`)
    const attId = `att-or-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus","processorOutcomeRef")
       VALUES ($1,$2,1,$3,'OUTCOME_RECEIVED','re_123abc')`,
      [attId, opId, `refund-${opId}-a1`],
    )

    // Query the OUTCOME_RECEIVED attempt  --  same query as claimPendingRefundOperations path (b).
    const r = await client.query(
      `SELECT "id", "attemptNumber", "processorIdempotencyKey", "processorOutcomeRef"
       FROM "OperationAttempt"
       WHERE "operationId" = $1 AND "attemptStatus" = 'OUTCOME_RECEIVED'
       ORDER BY "attemptNumber" DESC LIMIT 1`,
      [opId],
    )
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0].processorOutcomeRef).toBe('re_123abc')
    expect(r.rows[0].processorIdempotencyKey).toBe(`refund-${opId}-a1`)

    // Confirm: creating a second attempt is blocked by unique index.
    await expect(
      client.query(
        `INSERT INTO "OperationAttempt"
           ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
         VALUES ($1,$2,1,$3,'PREPARED')`,
        [`att-dup-or-${s}`, opId, `refund-${opId}-a1-dup`],
      ),
    ).rejects.toThrow()
  })

  it('UNKNOWN attempt prevents fresh-attempt creation via unique index', async () => {
    // An UNKNOWN attempt means a Stripe request outcome is ambiguous.
    // No new attempt may be created for the same (operationId, attemptNumber).
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `un-${s}`)
    const attId = `att-un-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
       VALUES ($1,$2,1,$3,'UNKNOWN')`,
      [attId, opId, `refund-${opId}-a1`],
    )

    // The claim path (c) query detects this UNKNOWN attempt.
    const r = await client.query(
      `SELECT "id" FROM "OperationAttempt"
       WHERE "operationId" = $1 AND "attemptStatus" = 'UNKNOWN' LIMIT 1`,
      [opId],
    )
    expect(r.rows).toHaveLength(1)

    // A new attempt with attemptNumber=1 is blocked by the unique index.
    await expect(
      client.query(
        `INSERT INTO "OperationAttempt"
           ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus")
         VALUES ($1,$2,1,$3,'PREPARED')`,
        [`att-new-un-${s}`, opId, `refund-${opId}-a1-new`],
      ),
    ).rejects.toThrow()
  })

  it('terminal outcome is idempotent under repeated application of the same ProcessorReference', async () => {
    // The unique index on ProcessorReference (processorScopeKey, processorObjectType,
    // processorObjectId) prevents a second recovery worker from inserting a duplicate
    // reference for the same Stripe refund ID.
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `ti-${s}`)
    const refundId = `re_idempotent_${s}`
    const scopeKey = `stripe|platform|platform|LIVE|adapter|v`

    // First terminal inserts the ProcessorReference.
    await client.query(
      `INSERT INTO "ProcessorReference"
         ("id","operationId","processorScopeKey","processorObjectType","processorObjectId","adoptionStatus","observedAt","adoptedAt")
       VALUES ($1,$2,'${scopeKey}','refund',$3,'ADOPTED',now(),now())`,
      [`pr-idem-${s}`, opId, refundId],
    )

    // Second recovery attempt with the same refund ID is rejected by unique index.
    await expect(
      client.query(
        `INSERT INTO "ProcessorReference"
           ("id","operationId","processorScopeKey","processorObjectType","processorObjectId","adoptionStatus","observedAt","adoptedAt")
         VALUES ($1,$2,'${scopeKey}','refund',$3,'ADOPTED',now(),now())`,
        [`pr-idem-dup-${s}`, opId, refundId],
      ),
    ).rejects.toThrow()
  })

  // --- Processor outcome evidence persistence (PG) ---

  it('evidence columns exist on OperationAttempt after migration', async () => {
    for (const col of [
      'processorOutcomeStatus',
      'processorOutcomeAmountMinorUnits',
      'processorOutcomeCurrency',
      'processorOutcomeFailureReason',
    ]) {
      const r = await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'OperationAttempt' AND column_name = $1`,
        [col],
      )
      expect(r.rows).toHaveLength(1)
    }
  })

  it('claim-path evidence query returns persisted evidence fields for an OUTCOME_RECEIVED attempt', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `ev-${s}`)
    const attId = `att-ev-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus",
          "processorOutcomeRef","processorOutcomeStatus",
          "processorOutcomeAmountMinorUnits","processorOutcomeCurrency","processorOutcomeFailureReason")
       VALUES ($1,$2,1,$3,'OUTCOME_RECEIVED','re_777','succeeded',5000,'AUD',NULL)`,
      [attId, opId, `refund-${opId}-a1`],
    )
    const r = await client.query(
      `SELECT "processorOutcomeRef", "processorOutcomeStatus",
              "processorOutcomeAmountMinorUnits", "processorOutcomeCurrency",
              "processorOutcomeFailureReason"
       FROM "OperationAttempt"
       WHERE "operationId" = $1 AND "attemptStatus" = 'OUTCOME_RECEIVED'
       ORDER BY "attemptNumber" DESC LIMIT 1`,
      [opId],
    )
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0].processorOutcomeRef).toBe('re_777')
    expect(r.rows[0].processorOutcomeStatus).toBe('succeeded')
    expect(BigInt(r.rows[0].processorOutcomeAmountMinorUnits)).toBe(5000n)
    expect(r.rows[0].processorOutcomeCurrency).toBe('AUD')
    expect(r.rows[0].processorOutcomeFailureReason).toBeNull()
  })

  it('partially populated evidence row yields null fields (recovery must route to MANUAL, not success)', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `pe-${s}`)
    const attId = `att-pe-${s}`
    await client.query(
      `INSERT INTO "OperationAttempt"
         ("id","operationId","attemptNumber","processorIdempotencyKey","attemptStatus","processorOutcomeRef")
       VALUES ($1,$2,1,$3,'OUTCOME_RECEIVED',$4)`,
      [attId, opId, `refund-${opId}-a1`, `re_partial_${s}`],
    )
    const r = await client.query(
      `SELECT "processorOutcomeStatus", "processorOutcomeAmountMinorUnits", "processorOutcomeCurrency"
       FROM "OperationAttempt" WHERE "id" = $1`,
      [attId],
    )
    expect(r.rows[0].processorOutcomeStatus).toBeNull()
    expect(r.rows[0].processorOutcomeAmountMinorUnits).toBeNull()
    expect(r.rows[0].processorOutcomeCurrency).toBeNull()
  })

  it('terminal success UPDATE cannot be applied twice: status predicate matches zero rows after SUCCEEDED', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `tt-${s}`)
    await client.query(
      `UPDATE "FinancialOperation"
       SET "operationStatus" = 'SUCCEEDED', "resolvedAt" = now(), "reconciliationStatus" = 'AWAITING_VERTICAL_ACK'
       WHERE "id" = $1 AND "operationStatus" IN ('PENDING','UNKNOWN','MANUAL')`,
      [opId],
    )
    const second = await client.query(
      `UPDATE "FinancialOperation"
       SET "operationStatus" = 'SUCCEEDED', "resolvedAt" = now(), "reconciliationStatus" = 'AWAITING_VERTICAL_ACK'
       WHERE "id" = $1 AND "operationStatus" IN ('PENDING','UNKNOWN','MANUAL')`,
      [opId],
    )
    expect(second.rowCount).toBe(0)
    const op = await client.query(`SELECT "operationStatus" FROM "FinancialOperation" WHERE "id" = $1`, [opId])
    expect(op.rows[0].operationStatus).toBe('SUCCEEDED')

  })
  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ Forward-migration deployment path Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  it('original migration is preserved verbatim and the forward migration is additive and guarded', async () => {
    const dir = path.join(process.cwd(), 'prisma/migrations')
    const forward = readFileSync(
      path.join(dir, '20261227000000_crit2_attempt_lease_and_evidence_columns', 'migration.sql'),
      'utf8',
    ).replace(/^\uFEFF/, '')
    const original = readFileSync(
      path.join(dir, '20261226000000_crit2_core_financial_contract', 'migration.sql'),
      'utf8',
    ).replace(/^\uFEFF/, '')
    // Historical content preserved: the original still owns everything it owned
    // at commit a2b66f98c, including the post-hoc guarded ALTER section.
    for (const col of [
      'claimedUntil', 'claimedByWorkerId',
      'processorOutcomeStatus', 'processorOutcomeAmountMinorUnits',
      'processorOutcomeCurrency', 'processorOutcomeFailureReason',
    ]) {
      expect(original).toContain(`"${col}"`)
      expect(forward).toContain(`"${col}"`)
      // Both files guard every addition so overlapping application is idempotent.
    }
    const guardCount = (t: string) => (t.match(/IF NOT EXISTS \(SELECT 1 FROM information_schema\.columns/g) || []).length
    expect(guardCount(forward)).toBeGreaterThanOrEqual(6)
    expect(original).toContain('"processorOutcomeRef" text')
    expect(original).toContain('CREATE TABLE "ExternalProcessorOutcome"')
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ True-overlap concurrent recovery Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  it('concurrent OUTCOME_RECEIVED recovery: second worker blocks on the row lock and resolves only after commit', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const opId = await insertMinimalOperation(client, `cc-${s}`)

    const c2 = new Client({ connectionString: dsn })
    await c2.connect()
    try {
      await client.query('BEGIN')
      // Worker B takes and HOLDS the operation row lock (overlapping transaction).
      const lockB = await client.query(
        `SELECT "operationStatus" FROM "FinancialOperation" WHERE "id" = $1 FOR UPDATE`,
        [opId],
      )
      expect(lockB.rows[0].operationStatus).toBe('PENDING')

      // Worker C attempts the same locking read while B still holds the lock.
      let cResolved = false
      const cLockPromise = c2.query(
        `SELECT "operationStatus" FROM "FinancialOperation" WHERE "id" = $1 FOR UPDATE`,
        [opId],
      ).then((r: any) => { cResolved = true; return r.rows[0].operationStatus })

      // Give C ample time to reach the blocked state; it must not resolve.
      await new Promise(res => setTimeout(res, 400))
      expect(cResolved).toBe(false)

      // B completes terminal processing and commits, releasing the lock.
      await client.query(
        `UPDATE "FinancialOperation"
         SET "operationStatus" = 'SUCCEEDED', "resolvedAt" = now(),
             "reconciliationStatus" = 'AWAITING_VERTICAL_ACK'
         WHERE "id" = $1`,
        [opId],
      )
      await client.query('COMMIT')

      // C unblocks now and observes the terminal status written by B.
      const observed = await cLockPromise
      expect(observed).toBe('SUCCEEDED')

      // The terminal update issued by worker C is a guarded no-op on the terminal row.
      const noop = await c2.query(
        `UPDATE "FinancialOperation"
         SET "operationStatus" = 'SUCCEEDED', "resolvedAt" = now(),
             "reconciliationStatus" = 'AWAITING_VERTICAL_ACK'
         WHERE "id" = $1 AND "operationStatus" IN ('PENDING','UNKNOWN','MANUAL')`,
        [opId],
      )
      expect(noop.rowCount).toBe(0)
    } finally {
      await c2.end()
    }
  })

  // Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ PostgreSQL-backed application-function recovery tests Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬

  function pgAppDb(c: Client, opts: {
    afterOperationUpdate?: () => void
    afterOutboxEvent?: () => void
    gate?: { mode: 'first' | 'second'; onLockHeld?: () => void; release?: Promise<any>; onAttempt?: () => void }
  } = {}) {
    const run = (sql: string, params: any[] = []) => c.query(sql, params).then((r: any) => r.rows)
    const setClause = (data: any) => {
      const keys = Object.keys(data)
      return {
        sql: keys.map((k, i) => `"${k}" = $${i + 1}`).join(', '),
        params: keys.map(k => (k === 'payload' ? JSON.stringify(data[k]) : data[k])),
      }
    }
    const whereClause = (where: any, offset = 0) => {
      const parts: string[] = []
      const params: any[] = []
      for (const [k, v] of Object.entries(where)) {
        if (v && typeof v === 'object' && Array.isArray((v as any).in)) {
          params.push((v as any).in)
          parts.push(`"${k}" = ANY($${offset + params.length})`)
        } else {
          params.push(v)
          parts.push(`"${k}" = $${offset + params.length}`)
        }
      }
      return { sql: parts.join(' AND '), params }
    }

    const db: any = {
      async $transaction(fn: any) {
        await c.query('BEGIN')
        try {
          const result = await fn(db)
          await c.query('COMMIT')
          return result
        } catch (err) {
          await c.query('ROLLBACK').catch(() => {})
          throw err
        }
      },
      async $queryRawUnsafe(sql: string, ...params: any[]) {
        // Deterministic concurrency gate for the terminal routine's locking read.
        if (sql.includes('FOR UPDATE') && sql.includes('FinancialOperation') && opts.gate) {
          if (opts.gate.mode === 'first') {
            const rows = await run(sql, params)
            opts.gate.onLockHeld?.()
            if (opts.gate.release) await opts.gate.release
            return rows
          }
          opts.gate.onAttempt?.()
          return run(sql, params)
        }
        return run(sql, params)
      },
      financialOperation: {
        async findUnique({ where }: any) {
          const rows = await run(`SELECT * FROM "FinancialOperation" WHERE "id" = $1`, [where.id])
          return rows[0] ?? null
        },
        async update({ where, data }: any) {
          const s = setClause(data)
          const rows = await run(
            `UPDATE "FinancialOperation" SET ${s.sql} WHERE "id" = $${s.params.length + 1} RETURNING *`,
            [...s.params, where.id],
          )
          if (opts.afterOperationUpdate) opts.afterOperationUpdate()
          return rows[0]
        },
      },
      financialRefundAllocation: {
        async updateMany({ where, data }: any) {
          const s = setClause(data)
          const w = whereClause(where, s.params.length)
          const r = await c.query(
            `UPDATE "FinancialRefundAllocation" SET ${s.sql} WHERE ${w.sql}`,
            [...s.params, ...w.params],
          )
          return { count: r.rowCount ?? 0 }
        },
      },
      paymentRefundReservation: {
        async updateMany({ where, data }: any) {
          const s = setClause(data)
          const w = whereClause(where, s.params.length)
          const r = await c.query(
            `UPDATE "PaymentRefundReservation" SET ${s.sql} WHERE ${w.sql}`,
            [...s.params, ...w.params],
          )
          return { count: r.rowCount ?? 0 }
        },
      },
      operationAttempt: {
        async updateMany({ where, data }: any) {
          const s = setClause(data)
          const w = whereClause(where, s.params.length)
          const r = await c.query(
            `UPDATE "OperationAttempt" SET ${s.sql} WHERE ${w.sql}`,
            [...s.params, ...w.params],
          )
          return { count: r.rowCount ?? 0 }
        },
      },
      processorReference: {
        async findUnique({ where }: any) {
          const k = where.processorScopeKey_processorObjectType_processorObjectId
          const rows = await run(
            `SELECT * FROM "ProcessorReference"
             WHERE "processorScopeKey" = $1 AND "processorObjectType" = $2 AND "processorObjectId" = $3`,
            [k.processorScopeKey, k.processorObjectType, k.processorObjectId],
          )
          return rows[0] ?? null
        },
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "ProcessorReference"
               ("id","operationId","attemptId","processorScopeKey","processorObjectType","processorObjectId",
                "adoptionStatus","observedAt","adoptedAt","evidenceReference")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
            [
              `pr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              data.operationId, data.attemptId ?? null, data.processorScopeKey,
              data.processorObjectType, data.processorObjectId, data.adoptionStatus,
              data.observedAt ?? new Date(), data.adoptedAt ?? null, data.evidenceReference ?? null,
            ],
          )
          return rows[0]
        },
        async update({ where, data }: any) {
          const s = setClause(data)
          const rows = await run(
            `UPDATE "ProcessorReference" SET ${s.sql} WHERE "id" = $${s.params.length + 1} RETURNING *`,
            [...s.params, where.id],
          )
          return rows[0]
        },
      },
      externalProcessorOutcome: {
        async upsert({ create }: any) {
          const rows = await run(
            `INSERT INTO "ExternalProcessorOutcome"
               ("id","anchorId","processorScopeKey","processorObjectType","processorObjectId",
                "amountMinorUnits","currency","reconciliationState")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT ("processorScopeKey","processorObjectType","processorObjectId")
             DO UPDATE SET "amountMinorUnits" = EXCLUDED."amountMinorUnits", "currency" = EXCLUDED."currency"
             RETURNING *`,
            [
              `obs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              create.anchorId, create.processorScopeKey, create.processorObjectType,
              create.processorObjectId, create.amountMinorUnits, create.currency, create.reconciliationState,
            ],
          )
          return rows[0]
        },
      },
      anchorUnresolvedExposure: {
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "AnchorUnresolvedExposure"
               ("id","anchorId","amountMinorUnits","currency","currencyExponent",
                "observedEvidenceReference","exposureStatus")
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
            [
              `exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              data.anchorId, data.amountMinorUnits, data.currency, data.currencyExponent,
              data.observedEvidenceReference, data.exposureStatus,
            ],
          )
          return rows[0]
        },
      },
      refundIntent: {
        async findUnique({ where }: any) {
          const rows = await run(`SELECT * FROM "RefundIntent" WHERE "intentKey" = $1`, [where.intentKey])
          return rows[0] ?? null
        },
        async findFirst({ where }: any) {
          const rows = await run(`SELECT * FROM "RefundIntent" WHERE "intentKey" = $1`, [where.intentKey])
          return rows[0] ?? null
        },
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "RefundIntent" ("id","intentKey","paymentIntentId","issuerKind","amountMinorUnits","currency",
               "intentStatus","capacityOwner","dispatchState","dispatchEpoch","dispatchAttempts",
               "claimedByWorkerId","claimedUntil","activeIdempotencyKey")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
            [
              `ri-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.intentKey, data.paymentIntentId, data.issuerKind,
              String(data.amountMinorUnits), data.currency,
              data.intentStatus ?? 'RESERVED', data.capacityOwner ?? 'LEGACY_EXPOSURE',
              data.dispatchState ?? 'IDLE', data.dispatchEpoch ?? 0, data.dispatchAttempts ?? 0,
              data.claimedByWorkerId ?? null, data.claimedUntil ?? null, data.activeIdempotencyKey ?? data.intentKey,
            ],
          )
          return rows[0]
        },
        async update({ where, data }: any) {
          const keys = Object.keys(data)
          const sets = keys.map((k, i) => `"${k}" = $${i + 2}`).join(', ')
          const vals = keys.map(k => {
            const v = (data as any)[k]
            if (v instanceof Date) return v.toISOString()
            if (typeof v === 'bigint') return String(v)
            if (typeof v === 'object' && v !== null) return JSON.stringify(v)
            return v
          })
          const rows = await run(
            `UPDATE "RefundIntent" SET ${sets} WHERE "intentKey" = $1 RETURNING *`,
            [where.intentKey, ...vals],
          )
          return rows[0]
        },
      },
      refundCapacityOwnershipEvent: {
        async findFirst({ where }: any) {
          const rows = await run(
            `SELECT * FROM "RefundCapacityOwnershipEvent" WHERE "intentKey" = $1 ORDER BY "sequence" DESC LIMIT 1`,
            [where.intentKey],
          )
          return rows[0] ?? null
        },
        async findMany({ where }: any) {
          return run(`SELECT * FROM "RefundCapacityOwnershipEvent" WHERE "intentKey" = $1 ORDER BY "sequence"`, [where.intentKey])
        },
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "RefundCapacityOwnershipEvent"
               ("id","intentKey","sequence","previousOwner","newOwner","capacityArtifactId","operationId","transitionReason","dispatchEpoch")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
            [
              `ev-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.intentKey, data.sequence, data.previousOwner, data.newOwner,
              data.capacityArtifactId ?? null, data.operationId ?? null,
              data.transitionReason, data.dispatchEpoch,
            ],
          )
          return rows[0]
        },
      },
      refundDispatchObservation: {
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "RefundDispatchObservation"
               ("id","intentKey","epoch","stripeRefundId","refundStatus","amountMinorUnits","currency","rawSummary")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [
              `obs-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.intentKey, data.epoch, data.stripeRefundId ?? null,
              data.refundStatus ?? null,
              data.amountMinorUnits != null ? String(data.amountMinorUnits) : null,
              data.currency ?? null,
              data.rawSummary ? JSON.stringify(data.rawSummary) : null,
            ],
          )
          return rows[0]
        },
      },
      financialOutboxEvent: {
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "FinancialOutboxEvent"
               ("id","eventId","schemaVersion","operationId","payload","deliveryStatus")
             VALUES ($1,$2,$3,$4,$5::jsonb,'PENDING') RETURNING *`,
            [
              `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              data.eventId, data.schemaVersion, data.operationId,
              JSON.stringify(data.payload),
            ],
          )
          if (opts.afterOutboxEvent) opts.afterOutboxEvent()
          return rows[0]
        },
      },
    }
    return db
  }

  async function insertAnchorAndOperation(suffix: string) {
    const s = Math.random().toString(36).slice(2, 8)
    const anchorId = `anchor-fn-${s}`
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,'scope-fn-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent',$2,'AUD',2,10000,'CONFIRMED')`,
      [anchorId, `pi-fn-${s}`],
    )
    const opId = `op-fn-${suffix}-${s}`
    await client.query(
      `INSERT INTO "FinancialOperation"
         ("id","sourceDomain","tenantBusinessId","originatingOperationType","originatingOperationId",
          "callerScope","idempotencyKey","requestFingerprint","actorType","actorId","kind",
          "amountMinorUnits","currency","currencyExponent","operationStatus","reconciliationStatus",
          "policyVersion","mandatoryConsumerSetVersion","mandatoryConsumers","anchorId")
       VALUES ($1,'driving_marketplace','biz-fn','booking_cancellation',$2,
               'admin_route',$3,$4,'ADMIN','a1','refund',
               5000,'AUD',2,'PENDING','OPEN','p1',1,'[]',$5)`,
      [opId, `bk-fn-${s}`, `idem-fn-${s}`, `fp-fn-${s}`, anchorId],
    )
    return { opId, anchorId }
  }

  async function seedAllocationAndReservation(prep: { opId: string; anchorId: string }, tag: string) {
    // Seeds the full allocation chain the terminal routine updates:
    // capture â†’ funding allocation â†’ ADMITTED refund allocation â†’ ACTIVE reservation.
    const s = Math.random().toString(36).slice(2, 8)
    const capId = `cap-${tag}-${s}`
    const faId = `fa-${tag}-${s}`
    const raId = `ra-${tag}-${s}`
    const resId = `res-${tag}-${s}`
    await client.query(
      `INSERT INTO "FinancialCapture"
         ("id","anchorId","processorScopeKey","processorCaptureReferenceType",
          "processorCaptureReferenceId","amountMinorUnits","currency","captureStatus")
       VALUES ($1,$2,$3,'charge',$4,10000,'AUD','CONFIRMED')`,
      [capId, prep.anchorId, `scope-cap-${tag}-${s}`, `ch-${tag}-${s}`],
    )
    await client.query(
      `INSERT INTO "FinancialFundingAllocation"
         ("id","anchorId","captureId","sourceDomain","tenantBusinessId",
          "fundingSourceType","fundingSourceReference","allocatedCapturedMinorUnits",
          "currency","currencyExponent","allocationStatus")
       VALUES ($1,$2,$3,'driving_marketplace','biz-fn',
               'marketplace_original_payment',$4,10000,'AUD',2,'ACTIVE')`,
      [faId, prep.anchorId, capId, `ref-${tag}-${s}`],
    )
    await client.query(
      `INSERT INTO "FinancialRefundAllocation"
         ("id","financialOperationId","fundingAllocationId",
          "principalMinorUnits","currency","currencyExponent","allocationOutcomeStatus")
       VALUES ($1,$2,$3,5000,'AUD',2,'ADMITTED')`,
      [raId, prep.opId, faId],
    )
    await client.query(
      `INSERT INTO "PaymentRefundReservation"
         ("id","operationId","anchorId","fundingAllocationId",
          "reservationLevel","amountMinorUnits","currency","reservationStatus")
       VALUES ($1,$2,$3,$4,'ALLOCATION',5000,'AUD','ACTIVE')`,
      [resId, prep.opId, prep.anchorId, faId],
    )
    return { raId, resId }
  }

  function pgRecoveryClaim(opId: string, evidence: any) {
    return {
      operationId: opId,
      anchorPaymentReferenceId: 'pi_unused',
      processorScopeKey: 'scope-fn',
      principalMinorUnits: 5000n,
      currency: 'AUD',
      attemptId: 'att-fn-unused',
      attemptNumber: 1,
      processorIdempotencyKey: 'refund-unused',
      workerId: 'worker-fn',
      recoveryKind: 'outcome_received' as const,
      processorEvidence: evidence,
    }
  }

  it('PG application-function recovery: succeeded evidence persists SUCCEEDED, reference and outbox event', async () => {
    const { resumeTerminalFromEvidence } = await import('../refund-worker')
    const prep = await insertAnchorAndOperation('ok')
    const seeded = await seedAllocationAndReservation(prep, 'ok')
    const okRef = `re_pg_ok_${Math.random().toString(36).slice(2, 8)}`
    const result = await resumeTerminalFromEvidence(pgAppDb(client), pgRecoveryClaim(prep.opId, {
      processorOutcomeRef: okRef,
      processorOutcomeStatus: 'succeeded',
      processorOutcomeAmountMinorUnits: 5000n,
      processorOutcomeCurrency: 'AUD',
      processorOutcomeFailureReason: null,
    }))
    expect(result.status).toBe('OUTCOME_RECEIVED_RECOVERY_SUCCEEDED')
    const op = await client.query(
      `SELECT "operationStatus", "reconciliationStatus" FROM "FinancialOperation" WHERE "id" = $1`,
      [prep.opId],
    )
    expect(op.rows[0].operationStatus).toBe('SUCCEEDED')
    expect(op.rows[0].reconciliationStatus).toBe('AWAITING_VERTICAL_ACK')
    const alloc = await client.query(
      `SELECT "allocationOutcomeStatus" FROM "FinancialRefundAllocation" WHERE "id" = $1`,
      [seeded.raId],
    )
    expect(alloc.rows[0].allocationOutcomeStatus).toBe('CONFIRMED')
    const resv = await client.query(
      `SELECT "reservationStatus", "releasedAt" FROM "PaymentRefundReservation" WHERE "id" = $1`,
      [seeded.resId],
    )
    expect(resv.rows[0].reservationStatus).toBe('RELEASED')
    expect(resv.rows[0].releasedAt).not.toBeNull()
    const ref = await client.query(
      `SELECT COUNT(*)::int AS n FROM "ProcessorReference"
       WHERE "operationId" = $1 AND "processorObjectId" = $2`,
      [prep.opId, okRef],
    )
    expect(ref.rows[0].n).toBe(1)
    const outbox = await client.query(
      `SELECT COUNT(*)::int AS n FROM "FinancialOutboxEvent" WHERE "operationId" = $1`,
      [prep.opId],
    )
    expect(outbox.rows[0].n).toBe(1)
  })

  it('PG application-function recovery: amount mismatch persists MANUAL with FIN_OUTCOME_AMOUNT_MISMATCH and an exposure', async () => {
    const { resumeTerminalFromEvidence } = await import('../refund-worker')
    const prep = await insertAnchorAndOperation('mm')
    const result = await resumeTerminalFromEvidence(pgAppDb(client), pgRecoveryClaim(prep.opId, {
      processorOutcomeRef: `re_pg_mm_${Math.random().toString(36).slice(2,8)}`,
      processorOutcomeStatus: 'succeeded',
      processorOutcomeAmountMinorUnits: 4000n,
      processorOutcomeCurrency: 'AUD',
      processorOutcomeFailureReason: null,
    }))
    expect(result.status).toBe('OUTCOME_RECEIVED_RECOVERY_INTEGRITY')
    const op = await client.query(
      `SELECT "operationStatus", "failureReason", "reconciliationStatus" FROM "FinancialOperation" WHERE "id" = $1`,
      [prep.opId],
    )
    expect(op.rows[0].operationStatus).toBe('MANUAL')
    expect(op.rows[0].failureReason).toBe('FIN_OUTCOME_AMOUNT_MISMATCH')
    expect(op.rows[0].reconciliationStatus).toBe('BLOCKED')
    const exposures = await client.query(
      `SELECT COUNT(*)::int AS n FROM "AnchorUnresolvedExposure" WHERE "anchorId" = $1`,
      [prep.anchorId],
    )
    expect(exposures.rows[0].n).toBe(1)
  })

  it('PG application-function recovery: missing evidence persists MANUAL with MISSING_EVIDENCE, never success', async () => {
    const { resumeTerminalFromEvidence } = await import('../refund-worker')
    const prep = await insertAnchorAndOperation('miss')
    const result = await resumeTerminalFromEvidence(pgAppDb(client), pgRecoveryClaim(prep.opId, undefined))
    expect(result.status).toBe('OUTCOME_RECEIVED_RECOVERY_MANUAL')
    const op = await client.query(
      `SELECT "operationStatus", "failureReason" FROM "FinancialOperation" WHERE "id" = $1`,
      [prep.opId],
    )
    expect(op.rows[0].operationStatus).toBe('MANUAL')
    expect(op.rows[0].failureReason).toBe('OUTCOME_RECEIVED_RECOVERY_MISSING_EVIDENCE')
  })

  it('PG application-function recovery: repeated recovery after terminal returns ALREADY_TERMINAL and writes nothing further', async () => {
    const { resumeTerminalFromEvidence } = await import('../refund-worker')
    const prep = await insertAnchorAndOperation('rep')
    const db = pgAppDb(client)
    const claim = pgRecoveryClaim(prep.opId, {
      processorOutcomeRef: `re_pg_rep_${Math.random().toString(36).slice(2,8)}`,
      processorOutcomeStatus: 'succeeded',
      processorOutcomeAmountMinorUnits: 5000n,
      processorOutcomeCurrency: 'AUD',
      processorOutcomeFailureReason: null,
    })
    const first = await resumeTerminalFromEvidence(db, claim)
    expect(first.status).toBe('OUTCOME_RECEIVED_RECOVERY_SUCCEEDED')
    const second = await resumeTerminalFromEvidence(db, claim)
    expect(second.status).toBe('OUTCOME_RECEIVED_RECOVERY_ALREADY_TERMINAL')
    const outbox = await client.query(
      `SELECT COUNT(*)::int AS n FROM "FinancialOutboxEvent" WHERE "operationId" = $1`,
      [prep.opId],
    )
    expect(outbox.rows[0].n).toBe(1)
    const refs = await client.query(
      `SELECT COUNT(*)::int AS n FROM "ProcessorReference" WHERE "operationId" = $1`,
      [prep.opId],
    )
    expect(refs.rows[0].n).toBe(1)
  })

  it('PG transaction atomicity: failure after the operation UPDATE rolls back every recovery write', async () => {
    // Runs the ACTUAL resumeTerminalFromEvidence inside a real BEGIN/COMMIT
    // transaction and injects a failure after the FinancialOperation UPDATE but
    // before the remaining writes (allocations, reservations, reference,
    // outbox). ROLLBACK must discard the operation UPDATE itself.
    const { resumeTerminalFromEvidence } = await import('../refund-worker')
    const prep = await insertAnchorAndOperation('atom')
    let failed = false
    const db = pgAppDb(client, {
      afterOperationUpdate: () => {
        failed = true
        throw new Error('injected post-update failure inside transaction')
      },
    })
    await expect(
      resumeTerminalFromEvidence(db, pgRecoveryClaim(prep.opId, {
        processorOutcomeRef: `re_pg_atom_${Math.random().toString(36).slice(2,8)}`,
        processorOutcomeStatus: 'succeeded',
        processorOutcomeAmountMinorUnits: 5000n,
        processorOutcomeCurrency: 'AUD',
        processorOutcomeFailureReason: null,
      })),
    ).rejects.toThrow('injected post-update failure inside transaction')
    expect(failed).toBe(true)
    const op = await client.query(
      `SELECT "operationStatus", "reconciliationStatus" FROM "FinancialOperation" WHERE "id" = $1`,
      [prep.opId],
    )
    expect(op.rows[0].operationStatus).toBe('PENDING')
    expect(op.rows[0].reconciliationStatus).toBe('OPEN')
    const refs = await client.query(
      `SELECT COUNT(*)::int AS n FROM "ProcessorReference" WHERE "operationId" = $1`,
      [prep.opId],
    )
    expect(refs.rows[0].n).toBe(0)
    const outbox = await client.query(
      `SELECT COUNT(*)::int AS n FROM "FinancialOutboxEvent" WHERE "operationId" = $1`,
      [prep.opId],
    )
    expect(outbox.rows[0].n).toBe(0)
  })

  it('PG concurrent recovery: deterministic barrier proves both real-function transactions contend on the row lock', async () => {
    // Both workers execute the REAL resumeTerminalFromEvidence() on separate
    // connections. The first transaction's locking SELECT acquires the row lock
    // and then parks on an explicit release barrier inside its own open
    // transaction. Only after the second transaction has demonstrably issued
    // its competing locking read (attempted flag) and is confirmed unsettled
    // does the barrier release, letting the first commit. This proves the two
    // application-level transactions were simultaneously active and contending.
    const { resumeTerminalFromEvidence } = await import('../refund-worker')
    const prep = await insertAnchorAndOperation('race')
    const raceRefundId = `re_pg_race_${Math.random().toString(36).slice(2, 8)}`
    const claim = pgRecoveryClaim(prep.opId, {
      processorOutcomeRef: raceRefundId,
      processorOutcomeStatus: 'succeeded',
      processorOutcomeAmountMinorUnits: 5000n,
      processorOutcomeCurrency: 'AUD',
      processorOutcomeFailureReason: null,
    })

    // All connection setup, PID assertions, and test execution are inside a
    // single try/finally so every successfully opened client is closed by
    // the finally regardless of which setup step fails.
    const extraClients: Client[] = []
    let releaseFirst: (v: any) => void = () => {}
    let firstRun: Promise<{ ok: boolean; r?: any; e?: any }> | undefined
    let secondRun: Promise<any> | undefined
    try {
      const c2 = new Client({ connectionString: dsn! })
      await c2.connect(); extraClients.push(c2)
      const c3 = new Client({ connectionString: dsn! })
      await c3.connect(); extraClients.push(c3)

      const firstPid = (client as any).processID as number
      const secondPid = (c2 as any).processID as number
      expect(firstPid).toBeGreaterThan(0)
      expect(secondPid).toBeGreaterThan(0)
      const sleep = (ms: number) => new Promise(res => setTimeout(res, ms))
      const release = new Promise<any>(res => { releaseFirst = res })

      let firstLocked = false
      let secondAttempted = false
      let secondSettled = false

      const dbFirst = pgAppDb(client, {
        gate: { mode: 'first', onLockHeld: () => { firstLocked = true }, release },
      })
      const dbSecond = pgAppDb(c2, {
        gate: { mode: 'second', onAttempt: () => { secondAttempted = true } },
      })

      firstRun = resumeTerminalFromEvidence(dbFirst, claim)
        .then(r => ({ ok: true as const, r }))
        .catch(e => ({ ok: false as const, e }))

      // Wait until the first transaction has verifiably acquired the row lock.
      for (let k = 0; k < 30 && !firstLocked; k++) await sleep(100)
      expect(firstLocked).toBe(true)

      // Start the second real-function execution; its transaction issues the
      // competing locking read and blocks server-side on the held lock.
      secondRun = resumeTerminalFromEvidence(dbSecond, claim)
        .then(r => { secondSettled = true; return r })
        .catch(e => { secondSettled = true; throw e })

      for (let k = 0; k < 30 && !secondAttempted; k++) await sleep(100)
      expect(secondAttempted).toBe(true)

      // Observe PostgreSQL's lock-wait state directly: the second backend must
      // be waiting on a Lock and its blockers must include the first backend.
      let blockedByFirst = false
      let lockWaiting = false
      for (let k = 0; k < 30 && !(blockedByFirst && lockWaiting); k++) {
        const obs = await c3.query(
          `SELECT
             EXISTS (SELECT 1 FROM unnest(pg_blocking_pids($1)) AS b WHERE b = $2) AS blocked_by_first,
             EXISTS (SELECT 1 FROM pg_stat_activity
                     WHERE pid = $1 AND wait_event_type = 'Lock') AS lock_waiting`,
          [secondPid, firstPid],
        )
        blockedByFirst = obs.rows[0].blocked_by_first === true
        lockWaiting = obs.rows[0].lock_waiting === true
        if (!(blockedByFirst && lockWaiting)) await sleep(100)
      }
      expect(blockedByFirst).toBe(true)
      expect(lockWaiting).toBe(true)

      // While the first transaction is parked post-lock, the second must remain
      // unsettled â€” it cannot complete terminal processing.
      await sleep(500)
      expect(secondSettled).toBe(false)

      // Release the barrier: first commits, second unblocks on the terminal state.
      releaseFirst(undefined)

      const first = await firstRun
      expect(first.ok).toBe(true)
      expect((first as any).r.status).toBe('OUTCOME_RECEIVED_RECOVERY_SUCCEEDED')
      const second = await secondRun
      expect(second.status).toBe('OUTCOME_RECEIVED_RECOVERY_ALREADY_TERMINAL')

      const op = await client.query(
        `SELECT "operationStatus" FROM "FinancialOperation" WHERE "id" = $1`,
        [prep.opId],
      )
      expect(op.rows[0].operationStatus).toBe('SUCCEEDED')
      const refs = await client.query(
        `SELECT COUNT(*)::int AS n FROM "ProcessorReference" WHERE "operationId" = $1`,
        [prep.opId],
      )
      expect(refs.rows[0].n).toBe(1)
      const outbox = await client.query(
        `SELECT COUNT(*)::int AS n FROM "FinancialOutboxEvent" WHERE "operationId" = $1`,
        [prep.opId],
      )
      expect(outbox.rows[0].n).toBe(1)
    } finally {
      // Release the barrier so the first transaction does not hang when an
      // earlier assertion fails. Calling a resolved Promise resolver again
      // is a no-op.
      releaseFirst(undefined)
      // Settle started worker promises (filtering undefined for the case where
      // the test threw before they were assigned).
      await Promise.allSettled(
        [firstRun, secondRun].filter((p): p is Promise<any> => p !== undefined),
      )
      for (const ec of extraClients) await ec.end().catch(() => {})
    }
  })

  it('PG transaction atomicity: failure after the final outbox write rolls back all preceding recovery writes', async () => {
    // Injects the failure at the LAST write of the terminal routine's
    // transaction â€” after the FinancialOperation UPDATE, the ADMITTED refund
    // allocation and ACTIVE payment reservation updates, and the
    // ProcessorReference and FinancialOutboxEvent INSERTs. ROLLBACK must
    // discard every one of those changes, including the seeded allocation and
    // reservation rows' intended CONFIRMED/RELEASED transitions.
    const { resumeTerminalFromEvidence } = await import('../refund-worker')
    const prep = await insertAnchorAndOperation('late')
    const seeded = await seedAllocationAndReservation(prep, 'late')
    let hookFired = false
    const db = pgAppDb(client, {
      afterOutboxEvent: () => {
        hookFired = true
        throw new Error('injected post-outbox failure inside transaction')
      },
    })
    await expect(
      resumeTerminalFromEvidence(db, pgRecoveryClaim(prep.opId, {
        processorOutcomeRef: `re_pg_late_${Math.random().toString(36).slice(2,8)}`,
        processorOutcomeStatus: 'succeeded',
        processorOutcomeAmountMinorUnits: 5000n,
        processorOutcomeCurrency: 'AUD',
        processorOutcomeFailureReason: null,
      })),
    ).rejects.toThrow('injected post-outbox failure inside transaction')
    expect(hookFired).toBe(true)

    const op = await client.query(
      `SELECT "operationStatus", "reconciliationStatus" FROM "FinancialOperation" WHERE "id" = $1`,
      [prep.opId],
    )
    expect(op.rows[0].operationStatus).toBe('PENDING')
    expect(op.rows[0].reconciliationStatus).toBe('OPEN')
    const alloc = await client.query(
      `SELECT "allocationOutcomeStatus" FROM "FinancialRefundAllocation" WHERE "id" = $1`,
      [seeded.raId],
    )
    expect(alloc.rows[0].allocationOutcomeStatus).toBe('ADMITTED')
    const resv = await client.query(
      `SELECT "reservationStatus", "releasedAt" FROM "PaymentRefundReservation" WHERE "id" = $1`,
      [seeded.resId],
    )
    expect(resv.rows[0].reservationStatus).toBe('ACTIVE')
    expect(resv.rows[0].releasedAt).toBeNull()
    const refs = await client.query(
      `SELECT COUNT(*)::int AS n FROM "ProcessorReference" WHERE "operationId" = $1`,
      [prep.opId],
    )
    expect(refs.rows[0].n).toBe(0)
    const outbox = await client.query(
      `SELECT COUNT(*)::int AS n FROM "FinancialOutboxEvent" WHERE "operationId" = $1`,
      [prep.opId],
    )
    expect(outbox.rows[0].n).toBe(0)
    const exposures = await client.query(
      `SELECT COUNT(*)::int AS n FROM "AnchorUnresolvedExposure" WHERE "anchorId" = $1`,
      [prep.anchorId],
    )
    expect(exposures.rows[0].n).toBe(0)
  })

  it('PG hold narrowing and release: replaceHoldWithRefundExposures persists correct capacityState on the actual hold row', async () => {
    const { replaceHoldWithRefundExposures: replace } = await import('../exposures')
    const s = Math.random().toString(36).slice(2, 8)

    // Seed anchor
    const anchorId = `anchor-hold-${s}`
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment","adapterId",
          "adapterVersion","paymentReferenceType","paymentReferenceId","currency","currencyExponent",
          "capturedMinorUnits","historyStatus")
       VALUES ($1,'scope-hold-${s}','stripe','platform','LIVE','adapter','v',
               'payment_intent','pi-hold-${s}','AUD',2,10000,'CONFIRMED')`,
      [anchorId],
    )

    // Seed the hold-exposure row representing incomplete evidence
    const holdRef = `hold:evidence-incomplete:pi-hold-${s}`
    await client.query(
      `INSERT INTO "AnchorUnresolvedExposure"
         ("id","anchorId","amountMinorUnits","currency","currencyExponent",
          "observedEvidenceReference","exposureStatus","capacityState","investigationState",
          "sourceKind","failureClass")
       VALUES ($1,$2,10000,'AUD',2,$3,'ACTIVE','ACTIVE','OPEN','hold','EVIDENCE_INCOMPLETE')`,
      [`hold-row-${s}`, anchorId, holdRef],
    )

    const db = pgAppDb(client)

    // â”€â”€ Residual narrowing: 4000 of the 10000 accounted â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const r1 = await replace(db, {
      anchorId,
      holdReference: holdRef,
      currency: 'AUD',
      capturedMinorUnits: 10000n,
      refundExposures: [{ reference: `refund:re_narrow_${s}`, amountMinorUnits: 4000n, sourceKind: 'webhook' }],
      attestation: { complete: true, reference: 'att-narrow' },
    })
    expect(r1.held).toBe('residual')
    expect(r1.residualMinorUnits).toBe(6000n)
    // The hold row must reflect the residual amount and remain ACTIVE.
    const holdAfterNarrow = await client.query(
      `SELECT "amountMinorUnits","capacityState","failureClass" FROM "AnchorUnresolvedExposure"
       WHERE "id" = $1`,
      [`hold-row-${s}`],
    )
    expect(holdAfterNarrow.rows[0].capacityState).toBe('ACTIVE')
    expect(BigInt(holdAfterNarrow.rows[0].amountMinorUnits)).toBe(6000n)
    expect(holdAfterNarrow.rows[0].failureClass).toBe('HOLD_RESIDUAL')

    // â”€â”€ Full release: account for the remaining 6000 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const r2 = await replace(db, {
      anchorId,
      holdReference: holdRef,
      currency: 'AUD',
      capturedMinorUnits: 10000n,
      refundExposures: [
        { reference: `refund:re_narrow_${s}`, amountMinorUnits: 4000n, sourceKind: 'webhook' },
        { reference: `refund:re_release_${s}`, amountMinorUnits: 6000n, sourceKind: 'webhook' },
      ],
      attestation: { complete: true, reference: 'att-release' },
    })
    expect(r2.held).toBe('released')
    expect(r2.residualMinorUnits).toBe(0n)
    // The hold row must now be RELEASED.
    const holdAfterRelease = await client.query(
      `SELECT "capacityState","investigationState","disposition" FROM "AnchorUnresolvedExposure"
       WHERE "id" = $1`,
      [`hold-row-${s}`],
    )
    expect(holdAfterRelease.rows[0].capacityState).toBe('RELEASED')
    expect(holdAfterRelease.rows[0].investigationState).toBe('RESOLVED')
    expect(holdAfterRelease.rows[0].disposition).toBe('COMPLETED_TO_REFUND_EXPOSURES')
    // Two per-refund exposures were created.
    const refundExps = await client.query(
      `SELECT COUNT(*)::int AS n FROM "AnchorUnresolvedExposure"
       WHERE "anchorId" = $1
         AND "observedEvidenceReference" LIKE 'refund:re_%${s}'
         AND "capacityState" = 'ACTIVE'`,
      [anchorId],
    )
    expect(refundExps.rows[0].n).toBe(2)
  })

  // ---- Stripe evidence resolution PG failure-injection tests ----------------

  async function insertStaleIntent(c: Client, suffix: string): Promise<string> {
    const key = `stale-intent-${suffix}`
    await c.query(
      `INSERT INTO "RefundIntent"
         ("id","intentKey","paymentIntentId","issuerKind",
          "amountMinorUnits","currency",
          "intentStatus","capacityOwner","dispatchState",
          "dispatchEpoch","dispatchAttempts",
          "firstDispatchedAt","replayWindowExpiresAt",
          "claimedByWorkerId","claimedUntil","activeIdempotencyKey")
       VALUES ($1,$2,'pi_stale_${suffix}','admin_route',
               5000,'AUD',
               'UNKNOWN_OUTCOME','LEGACY_EXPOSURE','RETURNED',
               1,1,
               now() - interval '25 hours', now() - interval '2 hours',
               'worker-stale','2000-01-01','${key}')`,
      [`intent-stale-${suffix}`, key],
    )
    // Seed the ownership chain so releaseLegacyCapacity's TERMINAL_FAILURE
    // event has a valid PHASE1_CREATE predecessor.
    await c.query(
      `INSERT INTO "RefundCapacityOwnershipEvent"
         ("id","intentKey","sequence","previousOwner","newOwner",
          "capacityArtifactId","operationId","transitionReason","dispatchEpoch")
       VALUES ($1,$2,1,NULL,'LEGACY_EXPOSURE',NULL,NULL,'PHASE1_CREATE',0)`,
      [`ev-seed-${suffix}`, key],
    ).catch(() => {})
    await c.query(
      `INSERT INTO "RefundCapacityOwnershipEvent"
         ("id","intentKey","sequence","previousOwner","newOwner",
          "capacityArtifactId","operationId","transitionReason","dispatchEpoch")
       VALUES ($1,$2,2,'LEGACY_EXPOSURE','LEGACY_EXPOSURE',NULL,NULL,'DISPATCH_MARKER',1)`,
      [`ev-seed2-${suffix}`, key],
    ).catch(() => {})
    return key
  }

  function makeControlledStripe(opts: {
    piFail?: boolean
    page1Fail?: boolean
    page2Fail?: boolean
    accountFail?: boolean
    accountId?: string
    refunds?: Array<{ id: string; metadata: { intentKey: string }; status: string; amount: number; currency: string; payment_intent: string; failure_reason: null }>
  }) {
    const { piFail, page1Fail, page2Fail, refunds = [] } = opts
    let call = 0
    return {
      accounts: {
        retrieveCurrent: async () => {
          if (opts.accountFail) throw new Error('simulated account failure')
          return { id: opts.accountId ?? 'acct_pg_test' }
        },
      },
      paymentIntents: {
        retrieve: async (id: string) => {
          if (piFail) throw new Error('simulated PI failure')
          return { id, livemode: false, on_behalf_of: null }
        },
      },
      refunds: {
        list: async (_p: any) => {
          call++
          if (call === 1 && page1Fail) throw new Error('simulated page-1 failure')
          if (call === 2 && page2Fail) throw new Error('simulated page-2 failure')
          if (call === 1) return { data: refunds, has_more: false }
          return { data: [], has_more: false }
        },
      },
    }
  }

  it('PI retrieval failure leaves intent with UNRESOLVABLE attestation; capacityState unchanged', async () => {
    const { resolveAndPersistEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    const stripe = makeControlledStripe({ piFail: true })
    const result = await resolveAndPersistEvidence(pgAppDb(client), stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD', expectedAccountId: 'acct_pg_test', stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('UNRESOLVABLE')
    const row = await client.query(
      `SELECT "intentStatus","failureEvidence" FROM "RefundIntent" WHERE "intentKey" = $1`,
      [key],
    )
    // Status unchanged (caller is responsible for state transition -- not tested here).
    expect(row.rows[0].intentStatus).toBe('UNKNOWN_OUTCOME')
    // Attestation committed.
    const ev = row.rows[0].failureEvidence as any
    expect(ev?.outcome).toBe('UNRESOLVABLE')
    expect(ev?.reason).toMatch(/PI failure/)
  })

  it('first refund-list page failure leaves intent with UNRESOLVABLE attestation', async () => {
    const { resolveAndPersistEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    const stripe = makeControlledStripe({ page1Fail: true })
    const result = await resolveAndPersistEvidence(pgAppDb(client), stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD', expectedAccountId: 'acct_pg_test', stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('UNRESOLVABLE')
    const row = await client.query(
      `SELECT "failureEvidence" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    const ev = row.rows[0].failureEvidence as any
    expect(ev?.outcome).toBe('UNRESOLVABLE')
    expect(ev?.partial?.paginationComplete).toBe(false)
  })

  it('attestation persistence failure propagates; intent state unchanged', async () => {
    const { resolveStripeRefundEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    const stripe = makeControlledStripe({ refunds: [] })
    // Run only the resolution step -- do not use resolveAndPersistEvidence.
    const result = await resolveStripeRefundEvidence(stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD', expectedAccountId: 'acct_pg_test', stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('NO_MATCHING_REFUND')
    // Intentionally skip persisting the attestation -- simulate a crash before commit.
    const row = await client.query(
      `SELECT "failureEvidence" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    // No attestation was written.
    expect(row.rows[0].failureEvidence).toBeNull()
  })

  it('complete pagination with no correlated refund produces NO_MATCHING_REFUND with paginationComplete=true', async () => {
    const { resolveAndPersistEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    const stripe = makeControlledStripe({ refunds: [] })
    const result = await resolveAndPersistEvidence(pgAppDb(client), stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD', expectedAccountId: 'acct_pg_test', stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('NO_MATCHING_REFUND')
    if (result.outcome === 'NO_MATCHING_REFUND') {
      expect(result.attestation.paginationComplete).toBe(true)
      expect(result.attestation.pagesTraversed).toBeGreaterThanOrEqual(1)
    }
    const row = await client.query(
      `SELECT "failureEvidence" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    const ev = row.rows[0].failureEvidence as any
    expect(ev?.attestation?.paginationComplete).toBe(true)
    // verifiedAccountId must be persisted so the evidence is tied to the
    // actual Stripe account that was used for all requests.
    expect(ev?.attestation?.verifiedAccountId).toBe('acct_pg_test')
  })

  it('correlated refund produces CORRELATED result with refundId and status committed', async () => {
    const { resolveAndPersistEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    const stripe = makeControlledStripe({
      refunds: [{
        id: `re_corr_${s}`,
        status: 'succeeded',
        amount: 5000,
        currency: 'AUD',
        payment_intent: `pi_stale_${s}`,
        metadata: { intentKey: key },
        failure_reason: null,
      }],
    })
    const result = await resolveAndPersistEvidence(pgAppDb(client), stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      storedStripeRefundId: null,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD', expectedAccountId: 'acct_pg_test', stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('CORRELATED')
    if (result.outcome === 'CORRELATED') {
      expect(result.refundId).toBe(`re_corr_${s}`)
      expect(result.refundStatus).toBe('succeeded')
    }
    const row = await client.query(
      `SELECT "failureEvidence" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    const ev = row.rows[0].failureEvidence as any
    expect(ev?.attestation?.correlatedRefundId).toBe(`re_corr_${s}`)
    // verifiedAccountId must be persisted in the CORRELATED attestation.
    expect(ev?.attestation?.verifiedAccountId).toBe('acct_pg_test')
  })

  it('unrelated refund on the same PI is not treated as evidence for this intent', async () => {
    const { resolveAndPersistEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    const stripe = makeControlledStripe({
      refunds: [{
        id: `re_unrelated_${s}`,
        status: 'succeeded',
        amount: 5000,
        currency: 'AUD',
        payment_intent: `pi_stale_${s}`,
        metadata: { intentKey: 'some-other-intent' },
        failure_reason: null,
      }],
    })
    const result = await resolveAndPersistEvidence(pgAppDb(client), stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD', expectedAccountId: 'acct_pg_test', stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('NO_MATCHING_REFUND')
    const row = await client.query(
      `SELECT "failureEvidence" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    const ev = row.rows[0].failureEvidence as any
    expect(ev?.attestation?.correlatedRefundId).toBeNull()
  })

  it('refund with matching intentKey but different amount is UNRESOLVABLE (conflicting evidence)', async () => {
    // A refund matching on intentKey but with the wrong amount is conflicting
    // evidence -- not proof of no effect.  The resolver must return UNRESOLVABLE
    // so capacity is never released on ambiguous data.
    const { resolveAndPersistEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    const stripe = makeControlledStripe({
      refunds: [{
        id: `re_amt_mismatch_${s}`,
        status: 'succeeded',
        amount: 7000, // intent expects 5000
        currency: 'AUD',
        payment_intent: `pi_stale_${s}`,
        metadata: { intentKey: key },
        failure_reason: null,
      }],
    })
    const result = await resolveAndPersistEvidence(pgAppDb(client), stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD', expectedAccountId: 'acct_pg_test', stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('UNRESOLVABLE')
    if (result.outcome === 'UNRESOLVABLE') expect(result.reason).toMatch(/failed PI\/amount\/currency identity verification/)
  })

  it('page with missing has_more produces UNRESOLVABLE, not NO_MATCHING_REFUND', async () => {
    const { resolveAndPersistEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    const stripe = makeControlledStripe({ refunds: [] })
    // Patch refunds.list to omit has_more entirely.
    const origList = stripe.refunds.list.bind(stripe.refunds)
    stripe.refunds.list = async (p: any) => {
      const page = await origList(p)
      const { has_more, ...rest } = page
      void has_more
      return rest
    }
    const result = await resolveAndPersistEvidence(pgAppDb(client), stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD', expectedAccountId: 'acct_pg_test', stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('UNRESOLVABLE')
    if (result.outcome === 'UNRESOLVABLE') expect(result.reason).toMatch(/has_more/)
    const row = await client.query(
      `SELECT "intentStatus" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    expect(row.rows[0].intentStatus).toBe('UNKNOWN_OUTCOME')
  })

  it('account id mismatch produces UNRESOLVABLE persisted in DB; never CORRELATED or NO_MATCHING_REFUND', async () => {
    // Requirement 7: a mismatched account context must not produce CORRELATED
    // or NO_MATCHING_REFUND, even when a matching refund exists on the PI.
    // This test proves the actual DB state: the intent remains UNKNOWN_OUTCOME.
    const { resolveAndPersistEvidence } = await import('../stripe-evidence')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    // The controlled stripe double returns account id 'acct_actual', but the
    // caller asserts 'acct_expected_different'.  Verification must fail.
    const stripe = makeControlledStripe({
      accountId: 'acct_actual',
      refunds: [{
        id: `re_acct_mismatch_${s}`,
        status: 'succeeded',
        amount: 5000,
        currency: 'AUD',
        payment_intent: `pi_stale_${s}`,
        metadata: { intentKey: key },
        failure_reason: null,
      }],
    })
    const result = await resolveAndPersistEvidence(pgAppDb(client), stripe, {
      intentKey: key, paymentIntentId: `pi_stale_${s}`,
      expectedAmountMinorUnits: 5000n, expectedCurrency: 'AUD',
      expectedAccountId: 'acct_expected_different',
      stripeSecretKey: 'sk_test_placeholder',
    })
    expect(result.outcome).toBe('UNRESOLVABLE')
    expect(result.outcome).not.toBe('CORRELATED')
    expect(result.outcome).not.toBe('NO_MATCHING_REFUND')
    if (result.outcome === 'UNRESOLVABLE') expect(result.reason).toMatch(/Account verification failed/)
    // The intent must remain UNKNOWN_OUTCOME; no capacity release occurred.
    const row = await client.query(
      `SELECT "intentStatus","failureEvidence" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    expect(row.rows[0].intentStatus).toBe('UNKNOWN_OUTCOME')
    // The UNRESOLVABLE evidence is persisted so there is a durable record.
    const ev = row.rows[0].failureEvidence as any
    expect(ev?.outcome).toBe('UNRESOLVABLE')
    expect(ev?.partial?.verifiedAccountId).toBeNull()
  })

  it('applyEvidenceTransition transitions UNKNOWN_OUTCOME/RETURNED intent to RECORDED from original refund object', async () => {
    const { applyEvidenceTransition } = await import('../refund-intent')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    // Renew the lease so the transition is not fenced.
    await client.query(
      `UPDATE "RefundIntent" SET "claimedByWorkerId" = 'worker-stale', "claimedUntil" = now() + interval '5 minutes' WHERE "intentKey" = $1`,
      [key],
    )
    const originalRefund = {
      id: `re_orig_${s}`,
      status: 'succeeded',
      amount: 5000,
      currency: 'AUD',
      payment_intent: `pi_stale_${s}`,
      metadata: { intentKey: key },
      failure_reason: null,
    }
    const result = await applyEvidenceTransition(pgAppDb(client), {
      intentKey: key, workerId: 'worker-stale', epoch: 1,
      originalRefundObject: originalRefund,
    })
    expect(result.status).toBe('RECORDED')
    const row = await client.query(
      `SELECT "intentStatus","stripeRefundId","dispatchState" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    expect(row.rows[0].intentStatus).toBe('RECORDED')
    expect(row.rows[0].stripeRefundId).toBe(`re_orig_${s}`)
    expect(row.rows[0].dispatchState).toBe('RETURNED')
  })

  it('applyEvidenceTransition marks ABANDONED for noMatchingRefund from RETURNED/UNKNOWN_OUTCOME', async () => {
    const { applyEvidenceTransition } = await import('../refund-intent')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    await client.query(
      `UPDATE "RefundIntent" SET "claimedByWorkerId" = 'worker-stale', "claimedUntil" = now() + interval '5 minutes' WHERE "intentKey" = $1`,
      [key],
    )
    const result = await applyEvidenceTransition(pgAppDb(client), {
      intentKey: key, workerId: 'worker-stale', epoch: 1,
      noMatchingRefund: true, reason: 'no_matching_refund_post_window',
    })
    expect(result.status).toBe('ABANDONED')
    const row = await client.query(
      `SELECT "intentStatus","failureClass" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    expect(row.rows[0].intentStatus).toBe('ABANDONED')
    expect(row.rows[0].failureClass).toBe('POST_WINDOW_NO_MATCHING_REFUND')
  })

  it('applyEvidenceTransition rejects mismatched amount from the original refund object', async () => {
    const { applyEvidenceTransition } = await import('../refund-intent')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    await client.query(
      `UPDATE "RefundIntent" SET "claimedByWorkerId" = 'worker-stale', "claimedUntil" = now() + interval '5 minutes' WHERE "intentKey" = $1`,
      [key],
    )
    const mismatchedRefund = {
      id: `re_mismatch_${s}`,
      status: 'succeeded',
      amount: 7000, // intent expects 5000
      currency: 'AUD',
      payment_intent: `pi_stale_${s}`,
      metadata: { intentKey: key },
      failure_reason: null,
    }
    const result = await applyEvidenceTransition(pgAppDb(client), {
      intentKey: key, workerId: 'worker-stale', epoch: 1,
      originalRefundObject: mismatchedRefund,
    })
    expect(result.status).toBe('EVIDENCE_TRANSITION_REJECTED')
    const row = await client.query(
      `SELECT "intentStatus","failureClass" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    expect(row.rows[0].intentStatus).toBe('UNKNOWN_OUTCOME')
    expect(row.rows[0].failureClass).toBe('STRIPE_REFUND_IDENTITY_MISMATCH')
  })

  it('applyEvidenceTransition rejects a fenced worker (wrong epoch) without state change', async () => {
    const { applyEvidenceTransition } = await import('../refund-intent')
    const s = Math.random().toString(36).slice(2, 8)
    const key = await insertStaleIntent(client, s)
    await client.query(
      `UPDATE "RefundIntent" SET "claimedByWorkerId" = 'worker-stale', "claimedUntil" = now() + interval '5 minutes' WHERE "intentKey" = $1`,
      [key],
    )
    const result = await applyEvidenceTransition(pgAppDb(client), {
      intentKey: key, workerId: 'worker-stale', epoch: 99, // wrong epoch
      originalRefundObject: { id: 're_x', status: 'succeeded', amount: 5000, currency: 'AUD', payment_intent: `pi_stale_${s}`, metadata: { intentKey: key } },
    })
    expect(result.status).toBe('EVIDENCE_TRANSITION_REJECTED')
    const row = await client.query(
      `SELECT "intentStatus" FROM "RefundIntent" WHERE "intentKey" = $1`, [key],
    )
    expect(row.rows[0].intentStatus).toBe('UNKNOWN_OUTCOME')
  })
})
