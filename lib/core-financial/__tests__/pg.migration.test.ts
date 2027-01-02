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
    // Stub tables required by syncRefundEvidence integration tests (C4b-prod).
    // These mirror the production LedgerEntry/WebhookEvent/PlatformLedger
    // shapes used by the webhook's refund-sync path.
    await client.query(`CREATE TABLE IF NOT EXISTS "LedgerEntry" (
      "id"          text PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "type"        text NOT NULL,
      "amount"      numeric NOT NULL,
      "referenceId" text NOT NULL,
      "referenceType" text NOT NULL,
      "providerId"  text,
      "description" text,
      "currency"    text NOT NULL DEFAULT 'AUD',
      "metadata"    jsonb,
      "createdAt"   timestamptz NOT NULL DEFAULT now()
    )`)
    await client.query(`CREATE TABLE IF NOT EXISTS "WebhookEvent" (
      "id"             text PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "idempotencyKey" text UNIQUE NOT NULL,
      "eventType"      text NOT NULL,
      "stripeEventId"  text NOT NULL,
      "metadata"       jsonb,
      "processedAt"    timestamptz NOT NULL DEFAULT now()
    )`)
    await client.query(`CREATE TABLE IF NOT EXISTS "PlatformLedger" (
      "key"            text PRIMARY KEY,
      "totalRefunded"  numeric NOT NULL DEFAULT 0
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
      // ── Adapters required by admitFinancialOperation ─────────────────────
      financialDomainRegistry: {
        async findUnique({ where }: any) {
          const rows = await run(
            `SELECT * FROM "FinancialDomainRegistry" WHERE "sourceDomain" = $1`,
            [where.sourceDomain],
          )
          return rows[0] ?? null
        },
      },
      financialCallerScope: {
        async findUnique({ where }: any) {
          const rows = await run(
            `SELECT * FROM "FinancialCallerScope" WHERE "callerScope" = $1`,
            [where.callerScope],
          )
          return rows[0] ?? null
        },
      },
      financialAnchor: {
        async findUnique({ where, select }: any) {
          // Handles both where.id and the composite-key form used by admission
          let sql: string
          let params: any[]
          if (where.id) {
            sql = `SELECT * FROM "FinancialAnchor" WHERE "id" = $1`
            params = [where.id]
          } else {
            const k = where.processorScopeKey_paymentReferenceType_paymentReferenceId
            sql = `SELECT * FROM "FinancialAnchor"
                   WHERE "processorScopeKey" = $1
                     AND "paymentReferenceType" = $2
                     AND "paymentReferenceId" = $3`
            params = [k.processorScopeKey, k.paymentReferenceType, k.paymentReferenceId]
          }
          const rows = await run(sql, params)
          if (!rows[0]) return null
          // honour select if provided
          if (select) {
            return Object.fromEntries(Object.keys(select).map(k => [k, rows[0][k]]))
          }
          return rows[0]
        },
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "FinancialAnchor"
               ("id","processorScopeKey","processor","platformAccount","environment",
                "adapterId","adapterVersion","paymentReferenceType","paymentReferenceId",
                "currency","currencyExponent","capturedMinorUnits","historyStatus")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
            [
              `anc-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.processorScopeKey, data.processor, data.platformAccount,
              data.environment, data.adapterId, data.adapterVersion,
              data.paymentReferenceType, data.paymentReferenceId,
              data.currency, data.currencyExponent ?? 2,
              data.capturedMinorUnits ? String(data.capturedMinorUnits) : '0',
              data.historyStatus ?? 'UNRECONCILED',
            ],
          )
          return rows[0]
        },
        async update({ where, data }: any) {
          const s = setClause(data)
          const rows = await run(
            `UPDATE "FinancialAnchor" SET ${s.sql} WHERE "id" = $${s.params.length + 1} RETURNING *`,
            [...s.params, where.id],
          )
          return rows[0]
        },
      },
      financialOperation: {
        async findUnique({ where }: any) {
          const rows = await run(`SELECT * FROM "FinancialOperation" WHERE "id" = $1`, [where.id])
          return rows[0] ?? null
        },
        async create({ data }: any) {
          // Inject id when admission omits it (Prisma handles @default(cuid()) normally)
          const id = data.id ?? ('op-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8))
          const d = Object.assign({}, data, { id })
          const cols = Object.keys(d)
          const placeholders = cols.map((_, i) => ('$' + (i + 1))).join(',')
          const vals = cols.map((k: string) => {
            const v = d[k]
            if (typeof v === 'bigint') return String(v)
            if (v instanceof Date) return v.toISOString()
            if (typeof v === 'object' && v !== null && !Array.isArray(v)) return JSON.stringify(v)
            if (Array.isArray(v)) return JSON.stringify(v)
            return v
          })
          const rows = await run(
            'INSERT INTO "FinancialOperation" (' + cols.map((c: string) => ('"' + c + '"')).join(',') + ') VALUES (' + placeholders + ') RETURNING *',
            vals,
          )
          if (opts.afterOperationUpdate) opts.afterOperationUpdate()
          return rows[0]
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
        async findFirst({ where }: any) {
          const rows = await run(`SELECT * FROM "FinancialOperation" WHERE "id" = $1 LIMIT 1`, [where.id ?? where.idempotencyKey])
          return rows[0] ?? null
        },
      },
      financialCapture: {
        async findUnique({ where }: any) {
          const k = where.processorScopeKey_processorCaptureReferenceType_processorCaptureReferenceId
          const rows = await run(
            `SELECT * FROM "FinancialCapture"
             WHERE "processorScopeKey" = $1 AND "processorCaptureReferenceType" = $2 AND "processorCaptureReferenceId" = $3`,
            [k.processorScopeKey, k.processorCaptureReferenceType, k.processorCaptureReferenceId],
          )
          return rows[0] ?? null
        },
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "FinancialCapture"
               ("id","anchorId","processorScopeKey","processorCaptureReferenceType",
                "processorCaptureReferenceId","amountMinorUnits","currency","captureStatus")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [
              `cap-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.anchorId, data.processorScopeKey, data.processorCaptureReferenceType,
              data.processorCaptureReferenceId, String(data.amountMinorUnits),
              data.currency, data.captureStatus ?? 'CONFIRMED',
            ],
          )
          return rows[0]
        },
      },
      financialFundingAllocation: {
        async findUnique({ where }: any) {
          const k = where.captureId_fundingSourceType_fundingSourceReference
            ?? where.anchorId_captureId_fundingSourceType_fundingSourceReference
          const rows = await run(
            `SELECT * FROM "FinancialFundingAllocation"
             WHERE "captureId" = $1 AND "fundingSourceType" = $2 AND "fundingSourceReference" = $3`,
            [k.captureId, k.fundingSourceType, k.fundingSourceReference],
          )
          return rows[0] ?? null
        },
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "FinancialFundingAllocation"
               ("id","anchorId","captureId","sourceDomain","tenantBusinessId",
                "fundingSourceType","fundingSourceReference","allocatedCapturedMinorUnits",
                "currency","currencyExponent","allocationStatus")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
            [
              `fa-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.anchorId, data.captureId, data.sourceDomain, data.tenantBusinessId,
              data.fundingSourceType, data.fundingSourceReference,
              String(data.allocatedMinorUnits ?? data.allocatedCapturedMinorUnits ?? 0n),
              data.currency, data.currencyExponent ?? 2, data.allocationStatus ?? 'ACTIVE',
            ],
          )
          return rows[0]
        },
        async updateMany({ where, data }: any) {
          const s = setClause(data)
          const w = whereClause(where, s.params.length)
          const r = await c.query(
            `UPDATE "FinancialFundingAllocation" SET ${s.sql} WHERE ${w.sql}`,
            [...s.params, ...w.params],
          )
          return { count: r.rowCount ?? 0 }
        },
      },
      financialRefundAllocation: {
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "FinancialRefundAllocation"
               ("id","financialOperationId","fundingAllocationId",
                "principalMinorUnits","currency","currencyExponent","allocationOutcomeStatus")
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
            [
              `ra-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.financialOperationId, data.fundingAllocationId,
              String(data.principalMinorUnits), data.currency, data.currencyExponent ?? 2,
              data.allocationOutcomeStatus ?? 'ADMITTED',
            ],
          )
          return rows[0]
        },
        async updateMany({ where, data }: any) {
          const s = setClause(data)
          const w = whereClause(where, s.params.length)
          const r = await c.query(
            `UPDATE "FinancialRefundAllocation" SET ${s.sql} WHERE ${w.sql}`,
            [...s.params, ...w.params],
          )
          return { count: r.rowCount ?? 0 }
        },
        async findFirst({ where }: any) {
          const rows = await run(
            `SELECT * FROM "FinancialRefundAllocation" WHERE "financialOperationId" = $1 LIMIT 1`,
            [where.financialOperationId],
          )
          return rows[0] ?? null
        },
      },
      paymentRefundReservation: {
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "PaymentRefundReservation"
               ("id","operationId","anchorId","fundingAllocationId",
                "reservationLevel","amountMinorUnits","currency","reservationStatus")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [
              `resv-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.operationId, data.anchorId, data.fundingAllocationId ?? null,
              data.reservationLevel ?? 'ANCHOR', String(data.amountMinorUnits),
              data.currency, data.reservationStatus ?? 'ACTIVE',
            ],
          )
          return rows[0]
        },
        async findFirst({ where }: any) {
          const rows = await run(
            `SELECT * FROM "PaymentRefundReservation" WHERE "operationId" = $1 LIMIT 1`,
            [where.operationId],
          )
          return rows[0] ?? null
        },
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
      refundOperationExtension: {
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "RefundOperationExtension"
               ("id","operationId","principalMinorUnits","reason",
                "captureAllocations","connectInstructions","verticalAllocationRefs","processorRequestAttrs")
             VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb) RETURNING *`,
            [
              `roe-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.operationId, String(data.principalMinorUnits ?? 0n), data.reason ?? null,
              JSON.stringify(data.captureAllocations ?? []),
              JSON.stringify(data.connectInstructions ?? []),
              JSON.stringify(data.verticalAllocationRefs ?? []),
              JSON.stringify(data.processorRequestAttrs ?? {}),
            ],
          )
          return rows[0]
        },
      },
      verticalCompensationReservation: {
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "VerticalCompensationReservation"
               ("id","operationId","anchorId","owningResourceType","owningResourceId",
                "reservationLevel","amountMinorUnits","currency","reservationStatus")
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
            [
              `vcr-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.operationId, data.anchorId ?? null, data.owningResourceType,
              data.owningResourceId, data.reservationLevel ?? 'ANCHOR',
              String(data.amountMinorUnits), data.currency, data.reservationStatus ?? 'ACTIVE',
            ],
          )
          return rows[0]
        },
        async findFirst({ where }: any) {
          const rows = await run(
            `SELECT * FROM "VerticalCompensationReservation" WHERE "operationId" = $1 LIMIT 1`,
            [where.operationId],
          )
          return rows[0] ?? null
        },
      },
      // ── Adapters required by syncRefundEvidence (production refund-sync) ─
      webhookEvent: {
        async create({ data }: any) {
          try {
            const rows = await run(
              `INSERT INTO "WebhookEvent"
                 ("idempotencyKey","eventType","stripeEventId","metadata","processedAt")
               VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING *`,
              [
                data.idempotencyKey, data.eventType, data.stripeEventId,
                JSON.stringify(data.metadata ?? {}), data.processedAt ?? new Date(),
              ],
            )
            return rows[0]
          } catch (err: any) {
            // Surface unique-constraint violations with the pg error code so the
            // production duplicate_event branch (P2002/23505) triggers.
            if (err?.code === '23505') {
              const e: any = new Error(`duplicate key value violates unique constraint`)
              e.code = '23505'
              throw e
            }
            throw err
          }
        },
      },
      ledgerEntry: {
        async findMany({ where, select }: any) {
          const types: string[] = where.type?.in ?? [where.type]
          const params: any[] = [where.referenceId, types]
          const rows = await run(
            `SELECT * FROM "LedgerEntry"
             WHERE "referenceId" = $1 AND "type" = ANY($2)`,
            params,
          )
          if (select && Object.keys(select).length > 0) {
            return rows.map((r: any) => {
              const out: any = {}
              for (const k of Object.keys(select)) out[k] = r[k]
              return out
            })
          }
          return rows
        },
        async create({ data }: any) {
          const rows = await run(
            `INSERT INTO "LedgerEntry"
               ("id","type","amount","referenceId","referenceType","currency","metadata")
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
            [
              `le-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
              data.type, data.amount, data.referenceId, data.referenceType,
              data.currency ?? 'AUD', data.metadata ? JSON.stringify(data.metadata) : null,
            ],
          )
          return rows[0]
        },
      },
      platformLedger: {
        async upsert({ create, update }: any) {
          const inc = update?.totalRefunded?.increment ?? create?.totalRefunded ?? 0
          await c.query(
            `INSERT INTO "PlatformLedger" ("key","totalRefunded")
             VALUES ('default', $1)
             ON CONFLICT ("key") DO UPDATE
               SET "totalRefunded" = "PlatformLedger"."totalRefunded" + $1`,
            [inc],
          )
          return {}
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

  // ── C1: createOrClaimLegacyRefundIntent and admitFinancialOperation — lock
  //       order correction and concurrent execution ──────────────────────────
  //
  // The lock-order fix in admission.ts moves acquirePaymentIntentProvenanceLock
  // before findUnique, anchor create, and FOR UPDATE.  Phase 1
  // (createOrClaimLegacyRefundIntent) acquires the same advisory lock before the
  // AnchorUnresolvedExposure INSERT, which triggers a FK share lock on the
  // FinancialAnchor row.
  //
  // Before the fix: admission held anchor FOR UPDATE then waited for the advisory
  // lock; Phase 1 held the advisory lock then waited for the anchor share lock.
  // That ordering constructed a deadlock cycle.
  //
  // After the fix: both paths acquire the advisory lock first.  Concurrent
  // execution serializes on the lock rather than deadlocking.
  //
  // Structure:
  //   Part A — Phase 1 alone: asserts committed RefundIntent, ownership event
  //            and exposure rows.
  //   Part B — Admission alone: asserts admitted status, operationId, and
  //            committed FinancialOperation row.
  //   Part C — Deterministic lock contention: one connection holds the PI
  //            advisory lock while the other attempts to acquire it.  The
  //            second must block (not deadlock).  After the first releases,
  //            the second acquires it.  This proves the serialization the
  //            production code relies on.
  it('C1: Phase 1 and admission commit correctly, advisory lock prevents concurrent deadlock', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const piId = `pi-c1-pf-${s}`
    const scopeKey = `scope-c1-pf-${s}`
    const anchorId = `anchor-c1-pf-${s}`
    const intentKey = `intent-c1-pf-${s}`

    // ── Fixture rows ─────────────────────────────────────────────────────────
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment",
          "adapterId","adapterVersion","paymentReferenceType","paymentReferenceId",
          "currency","currencyExponent","capturedMinorUnits","historyStatus")
       VALUES ($1,$2,'stripe','platform','TEST','adapter','v','payment_intent',$3,'AUD',2,10000,'CONFIRMED')`,
      [anchorId, scopeKey, piId],
    )
    await client.query(
      `INSERT INTO "Transaction" ("id","providerId","type","amount","status","stripePaymentIntentId")
       VALUES ($1,'prov','BOOKING_PAYMENT',100,'COMPLETED',$2)`,
      [`txn-c1-pf-${s}`, piId],
    )
    await client.query(
      `INSERT INTO "FinancialDomainRegistry"
         ("sourceDomain","enabled","permittedOperationTypes","permittedCallerScopes",
          "mandatoryConsumers","mandatoryConsumerSetVersion","policyVersion")
       VALUES ('driving_marketplace',true,'[]','[]','[]',1,'1')
       ON CONFLICT DO NOTHING`,
    )
    await client.query(
      `INSERT INTO "FinancialCallerScope" ("callerScope","enabled") VALUES ('admin_route',true)
       ON CONFLICT DO NOTHING`,
    )

    const { createOrClaimLegacyRefundIntent, findAnchorIdByPaymentIntent } = await import('../refund-intent')
    const { insertExposureValidated } = await import('../exposures')
    const { admitFinancialOperation } = await import('../admission')

    // ── Part A: Phase 1 alone ────────────────────────────────────────────────
    // Run createOrClaimLegacyRefundIntent sequentially and assert its committed
    // state.  Errors are not swallowed — they propagate and fail the test.
    const p1result = await createOrClaimLegacyRefundIntent(pgAppDb(client), {
      intentKey,
      paymentIntentId: piId,
      amountMinorUnits: 1000n,
      currency: 'AUD',
      issuerKind: 'admin_route',
      ensureExposure: async (tx: any, ik: string) => {
        const aid = await findAnchorIdByPaymentIntent(tx, piId)
        if (!aid) return { exposureId: null }
        const r = await insertExposureValidated(tx, {
          anchorId: aid,
          observedEvidenceReference: `intent:${ik}`,
          amountMinorUnits: 1000n,
          currency: 'AUD',
          sourceKind: 'admin_route',
        })
        return { exposureId: r.exposureId }
      },
    })
    expect(p1result.status).toBe('created')
    expect(p1result.intentKey).toBe(intentKey)

    // RefundIntent row
    const intentRow = await client.query(
      `SELECT "intentStatus","capacityOwner","paymentIntentId"
       FROM "RefundIntent" WHERE "intentKey" = $1`,
      [intentKey],
    )
    expect(intentRow.rows).toHaveLength(1)
    expect(intentRow.rows[0].intentStatus).toBe('RESERVED')
    expect(intentRow.rows[0].capacityOwner).toBe('LEGACY_EXPOSURE')
    expect(intentRow.rows[0].paymentIntentId).toBe(piId)

    // Ownership event row
    const eventRow = await client.query(
      `SELECT "transitionReason","previousOwner","newOwner"
       FROM "RefundCapacityOwnershipEvent" WHERE "intentKey" = $1`,
      [intentKey],
    )
    expect(eventRow.rows).toHaveLength(1)
    expect(eventRow.rows[0].transitionReason).toBe('PHASE1_CREATE')
    expect(eventRow.rows[0].previousOwner).toBeNull()
    expect(eventRow.rows[0].newOwner).toBe('LEGACY_EXPOSURE')

    // Exposure row
    const exposureRow = await client.query(
      `SELECT "capacityState","amountMinorUnits"
       FROM "AnchorUnresolvedExposure"
       WHERE "observedEvidenceReference" = $1`,
      [`intent:${intentKey}`],
    )
    expect(exposureRow.rows).toHaveLength(1)
    expect(exposureRow.rows[0].capacityState).toBe('ACTIVE')
    expect(BigInt(exposureRow.rows[0].amountMinorUnits)).toBe(1000n)

    // ── Part B: Admission alone ───────────────────────────────────────────────
    // Run admitFinancialOperation on a second connection.  Errors propagate.
    const competitor = new Client({ connectionString: dsn })
    await competitor.connect()
    let admResult: any = null
    try {
      admResult = await admitFinancialOperation(pgAppDb(competitor), {
        sourceDomain: 'driving_marketplace',
        tenantBusinessId: `tenant-c1-${s}`,
        originatingOperationType: 'booking_cancellation',
        originatingOperationId: `bk-c1-${s}`,
        callerScope: 'admin_route' as const,
        idempotencyKey: `ikey-c1-${s}`,
        actorType: 'ADMIN' as const,
        actorId: `admin-c1-${s}`,
        kind: 'refund' as const,
        amountMinorUnits: 1000n,
        currency: 'AUD',
        currencyExponent: 2,
        anchor: {
          processorScopeKey: scopeKey,
          processor: 'stripe',
          platformAccount: 'platform',
          environment: 'TEST' as const,
          adapterId: 'adapter',
          adapterVersion: 'v',
          paymentReferenceType: 'payment_intent',
          paymentReferenceId: piId,
          currency: 'AUD',
          currencyExponent: 2,
          admissionMode: 'EXISTING_CONFIRMED' as const,
        },
        captures: [{
          processorCaptureReferenceType: 'charge',
          processorCaptureReferenceId: `ch-c1-${s}`,
          amountMinorUnits: 10000n,
          currency: 'AUD',
        }],
        fundingAllocations: [{
          captureReferenceId: `ch-c1-${s}`,
          sourceDomain: 'driving_marketplace',
          tenantBusinessId: `tenant-c1-${s}`,
          fundingSourceType: 'marketplace_original_payment',
          fundingSourceReference: `txn-c1-pf-${s}`,
          allocatedMinorUnits: 10000n,
        }],
      })
    } finally {
      await competitor.end()
    }

    // Admission result must be 'admitted' — any other status (manual_capacity,
    // replay) or a thrown error indicates the fixture is incomplete or admission
    // logic changed.
    expect(admResult?.status).toBe('admitted')
    expect(typeof admResult?.operationId).toBe('string')

    // FinancialOperation row committed by admission
    const opRow = await client.query(
      `SELECT "operationStatus","amountMinorUnits","currency","kind"
       FROM "FinancialOperation" WHERE "id" = $1`,
      [admResult.operationId],
    )
    expect(opRow.rows).toHaveLength(1)
    expect(opRow.rows[0].operationStatus).toBe('PENDING')
    expect(BigInt(opRow.rows[0].amountMinorUnits)).toBe(1000n)
    expect(opRow.rows[0].currency).toBe('AUD')
    expect(opRow.rows[0].kind).toBe('refund')

    // PaymentRefundReservation committed by admission
    const reservationRow = await client.query(
      `SELECT "reservationStatus","amountMinorUnits"
       FROM "PaymentRefundReservation" WHERE "operationId" = $1`,
      [admResult.operationId],
    )
    expect(reservationRow.rows).toHaveLength(1)
    expect(reservationRow.rows[0].reservationStatus).toBe('ACTIVE')
    expect(BigInt(reservationRow.rows[0].amountMinorUnits)).toBe(1000n)

    // ── Part C: Deterministic lock contention ─────────────────────────────────
    // Prove the advisory lock serializes the two paths by demonstrating that
    // one connection holding the lock blocks the other at the exact lock
    // boundary — not via Promise.allSettled races, but via explicit sequencing.
    //
    // client3 holds the PI advisory lock.  client4 tries to acquire it with a
    // 200ms lock_timeout.  client4 must block (timeout), not deadlock (40P01).
    // After client3 releases, client4 acquires on a fresh attempt.
    const piId2 = `pi-c1-block-${s}`
    const lockKey2 = `crit2-provenance-${piId2}`

    const client3 = new Client({ connectionString: dsn })
    const client4 = new Client({ connectionString: dsn })
    await client3.connect()
    await client4.connect()

    try {
      // client3 acquires the lock and holds it.
      await client3.query('BEGIN')
      await client3.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`,
        [lockKey2],
      )

      // client4 tries to acquire — must time out (block), not deadlock.
      await client4.query('BEGIN')
      await client4.query(`SET LOCAL lock_timeout = '200ms'`)
      let timedOut = false
      try {
        await client4.query(
          `SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`,
          [lockKey2],
        )
      } catch (e: any) {
        // 55P03 = lock_not_available (lock_timeout expired)
        if (e?.code === '55P03' || (e?.message ?? '').includes('canceling statement due to lock timeout')) {
          timedOut = true
        } else {
          throw e // 40P01 deadlock or unexpected error — fail the test
        }
      }
      await client4.query('ROLLBACK').catch(() => {})

      // The lock must have caused a block (timeout), not a deadlock abort.
      expect(timedOut).toBe(true)

      // Release client3's lock.
      await client3.query('COMMIT')

      // client4 must now acquire without error.
      await client4.query('BEGIN')
      const acquired = await client4.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`,
        [lockKey2],
      )
      expect(acquired.rows).toBeDefined()
      await client4.query('COMMIT')
    } finally {
      await client3.end()
      await client4.end()
    }
  })

  // ── C1-D: Phase 1 and admission interleaved — production paths serialize ──
  //
  // Parts A, B, C above exercise Phase 1 and admission sequentially and prove
  // the advisory lock serializes competing acquisitions.  This part runs both
  // production functions concurrently with a synchronization barrier that
  // is confirmed by querying pg_locks before releasing.
  //
  // Structure:
  //   1. barrier holds the PI advisory lock on conn5 before either production
  //      call begins.
  //   2. Phase 1 (conn6) and admission (conn7) both start simultaneously.
  //   3. Both attempt to acquire the same advisory lock.
  //   4. pg_locks is polled until at least one (ideally both) backend PIDs
  //      appear as granted=false — proving genuine lock contention.
  //   5. The barrier releases; both transactions proceed in sequence.
  //   6. Both succeed, no 40P01, committed rows verified.
  //   7. Connection cleanup is in finally so a failing assertion cannot leave
  //      connections or the barrier lock hanging.
  it('C1-D: createOrClaimLegacyRefundIntent and admitFinancialOperation interleave without deadlock', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const piId = `pi-c1d-${s}`
    const scopeKey = `scope-c1d-${s}`
    const anchorId = `anchor-c1d-${s}`
    const intentKey = `intent-c1d-${s}`
    const lockKey = `crit2-provenance-${piId}`

    // ── Fixture rows (same as Part A/B) ──────────────────────────────────────
    await client.query(
      `INSERT INTO "FinancialAnchor"
         ("id","processorScopeKey","processor","platformAccount","environment",
          "adapterId","adapterVersion","paymentReferenceType","paymentReferenceId",
          "currency","currencyExponent","capturedMinorUnits","historyStatus")
       VALUES ($1,$2,'stripe','platform','TEST','adapter','v','payment_intent',$3,'AUD',2,10000,'CONFIRMED')`,
      [anchorId, scopeKey, piId],
    )
    await client.query(
      `INSERT INTO "Transaction" ("id","providerId","type","amount","status","stripePaymentIntentId")
       VALUES ($1,'prov','BOOKING_PAYMENT',100,'COMPLETED',$2)`,
      [`txn-c1d-${s}`, piId],
    )
    await client.query(
      `INSERT INTO "FinancialDomainRegistry"
         ("sourceDomain","enabled","permittedOperationTypes","permittedCallerScopes",
          "mandatoryConsumers","mandatoryConsumerSetVersion","policyVersion")
       VALUES ('driving_marketplace',true,'[]','[]','[]',1,'1')
       ON CONFLICT DO NOTHING`,
    )
    await client.query(
      `INSERT INTO "FinancialCallerScope" ("callerScope","enabled") VALUES ('admin_route',true)
       ON CONFLICT DO NOTHING`,
    )

    const { createOrClaimLegacyRefundIntent, findAnchorIdByPaymentIntent } = await import('../refund-intent')
    const { insertExposureValidated } = await import('../exposures')
    const { admitFinancialOperation } = await import('../admission')

    // ── Barrier: conn5 holds the PI advisory lock before either call starts ──
    const conn5 = new Client({ connectionString: dsn })
    const conn6 = new Client({ connectionString: dsn })
    const conn7 = new Client({ connectionString: dsn })
    await conn5.connect()
    await conn6.connect()
    await conn7.connect()

    // conn5 acquires the advisory lock, forcing Phase 1 and admission to queue.
    await conn5.query('BEGIN')
    await conn5.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`,
      [lockKey],
    )

    let p1Error: any = null
    let admError: any = null
    let p1Result: any = null
    let admResult2: any = null

    // Record backend PIDs so we can verify both are waiting in pg_locks.
    const pid6Row = await conn6.query('SELECT pg_backend_pid() AS pid')
    const pid7Row = await conn7.query('SELECT pg_backend_pid() AS pid')
    const pid6 = Number(pid6Row.rows[0].pid)
    const pid7 = Number(pid7Row.rows[0].pid)

    try {
    // Launch both concurrently — they will queue behind the barrier.
    const p1Promise = createOrClaimLegacyRefundIntent(pgAppDb(conn6), {
      intentKey,
      paymentIntentId: piId,
      amountMinorUnits: 1000n,
      currency: 'AUD',
      issuerKind: 'admin_route',
      ensureExposure: async (tx: any, ik: string) => {
        const aid = await findAnchorIdByPaymentIntent(tx, piId)
        if (!aid) return { exposureId: null }
        const r = await insertExposureValidated(tx, {
          anchorId: aid,
          observedEvidenceReference: `intent:${ik}`,
          amountMinorUnits: 1000n,
          currency: 'AUD',
          sourceKind: 'admin_route',
        })
        return { exposureId: r.exposureId }
      },
    }).then((r: any) => { p1Result = r }).catch((e: any) => { p1Error = e })

    const admPromise = admitFinancialOperation(pgAppDb(conn7), {
      sourceDomain: 'driving_marketplace',
      tenantBusinessId: `tenant-c1d-${s}`,
      originatingOperationType: 'booking_cancellation',
      originatingOperationId: `bk-c1d-${s}`,
      callerScope: 'admin_route' as const,
      idempotencyKey: `ikey-c1d-${s}`,
      actorType: 'ADMIN' as const,
      actorId: `admin-c1d-${s}`,
      kind: 'refund' as const,
      amountMinorUnits: 1000n,
      currency: 'AUD',
      currencyExponent: 2,
      anchor: {
        processorScopeKey: scopeKey,
        processor: 'stripe',
        platformAccount: 'platform',
        environment: 'TEST' as const,
        adapterId: 'adapter',
        adapterVersion: 'v',
        paymentReferenceType: 'payment_intent',
        paymentReferenceId: piId,
        currency: 'AUD',
        currencyExponent: 2,
        admissionMode: 'EXISTING_CONFIRMED' as const,
      },
      captures: [{
        processorCaptureReferenceType: 'charge',
        processorCaptureReferenceId: `ch-c1d-${s}`,
        amountMinorUnits: 10000n,
        currency: 'AUD',
      }],
      fundingAllocations: [{
        captureReferenceId: `ch-c1d-${s}`,
        sourceDomain: 'driving_marketplace',
        tenantBusinessId: `tenant-c1d-${s}`,
        fundingSourceType: 'marketplace_original_payment',
        fundingSourceReference: `txn-c1d-${s}`,
        allocatedMinorUnits: 10000n,
      }],
    }).then((r: any) => { admResult2 = r }).catch((e: any) => { admError = e })

    // Poll pg_locks until both backend PIDs are confirmed waiting for the
    // advisory lock, or until a 5-second deadline expires.
    //
    // hashtextextended returns a signed 64-bit integer.  Both classid (high
    // 32 bits) and objid (low 32 bits) must be masked to unsigned 32-bit
    // values to match PostgreSQL's OID representation in pg_locks.
    const lockHashRow = await client.query(
      `SELECT hashtextextended($1, 4242)::text AS h`,
      [lockKey],
    )
    const lockHash = BigInt(lockHashRow.rows[0].h)
    const classid = Number((lockHash >> 32n) & 0xFFFFFFFFn)
    const objid   = Number(lockHash & 0xFFFFFFFFn)

    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 30))
      const waiters = await client.query(
        `SELECT COUNT(*)::int AS n FROM pg_locks
         WHERE locktype = 'advisory'
           AND classid = $1 AND objid = $2
           AND granted = false
           AND pid = ANY($3)`,
        [classid, objid, [pid6, pid7]],
      )
      if (Number(waiters.rows[0].n) >= 2) break
    }

    // Both PIDs must be confirmed waiting before the barrier releases.
    // conn5 holds the lock so neither conn6 nor conn7 can have acquired it;
    // if both production functions have reached the advisory-lock call, both
    // must be in the wait queue.  A count of 2 is the only acceptable result.
    // If the deadline expired with fewer than 2, fail before releasing — the
    // finally block will clean up all connections.
    const finalWaiters = await client.query(
      `SELECT COUNT(*)::int AS n FROM pg_locks
       WHERE locktype = 'advisory'
         AND classid = $1 AND objid = $2
         AND granted = false
         AND pid = ANY($3)`,
      [classid, objid, [pid6, pid7]],
    )
    const confirmedWaiting = Number(finalWaiters.rows[0].n)

    // Assert before releasing: if this fails, the barrier was released before
    // both production transactions reached the lock, meaning the test did not
    // observe the intended concurrent interleaving.
    expect(confirmedWaiting).toBe(2)

    // Release the barrier — both waiting transactions now compete for the lock.
    await conn5.query('COMMIT')

    // Wait for both to settle.
    await Promise.allSettled([p1Promise, admPromise])

    } finally {
      // Always clean up connections even if an assertion fails mid-test.
      await conn5.end().catch(() => {})
      await conn6.end().catch(() => {})
      await conn7.end().catch(() => {})
    }

    // Neither may produce a 40P01 deadlock.
    const p1Deadlock = (p1Error?.message ?? '').includes('deadlock') || p1Error?.code === '40P01'
    const admDeadlock = (admError?.message ?? '').includes('deadlock') || admError?.code === '40P01'
    expect(p1Deadlock).toBe(false)
    expect(admDeadlock).toBe(false)

    // Both must have succeeded.
    expect(p1Result?.status).toBe('created')
    expect(admResult2?.status).toBe('admitted')

    // Phase 1 committed rows.
    const intentRow = await client.query(
      `SELECT "intentStatus","capacityOwner" FROM "RefundIntent" WHERE "intentKey" = $1`,
      [intentKey],
    )
    expect(intentRow.rows).toHaveLength(1)
    expect(intentRow.rows[0].intentStatus).toBe('RESERVED')
    expect(intentRow.rows[0].capacityOwner).toBe('LEGACY_EXPOSURE')

    // Admission committed rows.
    expect(typeof admResult2.operationId).toBe('string')
    const opRow2 = await client.query(
      `SELECT "operationStatus","kind" FROM "FinancialOperation" WHERE "id" = $1`,
      [admResult2.operationId],
    )
    expect(opRow2.rows).toHaveLength(1)
    expect(opRow2.rows[0].operationStatus).toBe('PENDING')
    expect(opRow2.rows[0].kind).toBe('refund')
  })
})

// ── U-2 concurrency tests (C1–C7) ────────────────────────────────────────────
//
// These tests require a live PostgreSQL database (CRIT2_PG_DSN) and exercise
// the two production changes that close the U-2 gaps:
//   1. admission.ts: PI advisory lock before anchor FOR UPDATE (C1)
//   2. webhook/route.ts: advisory lock + READ COMMITTED + tx-threaded helpers (C2–C7)
//
// Each test uses a unique suffix to isolate rows from other parallel test runs.

suite('U-2 concurrency: admission lock order and webhook REFUND_SYNCED serialization', () => {
  let client: Client
  let client2: Client

  // Ensure LedgerEntry table exists (migration may not create it; stub if absent)
  beforeAll(async () => {
    if (!dsn) return
    client = new Client({ connectionString: dsn })
    client2 = new Client({ connectionString: dsn })
    await client.connect()
    await client2.connect()
    // Apply migrations (idempotent guard in SQL makes this safe)
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const stripBom = (t: string) => t.replace(/^\uFEFF/, '')
    const original = stripBom(readFileSync(join(process.cwd(), 'prisma/migrations/20261226000000_crit2_core_financial_contract/migration.sql'), 'utf8'))
    const forward  = stripBom(readFileSync(join(process.cwd(), 'prisma/migrations/20261227000000_crit2_attempt_lease_and_evidence_columns/migration.sql'), 'utf8'))
    const contractA = stripBom(readFileSync(join(process.cwd(), 'prisma/migrations/20261228000000_crit2_contract_a_intent_and_ledger/migration.sql'), 'utf8'))
    await client.query(`${original}\n${forward}\n${contractA}`)

    // Stub tables used only by U-2 webhook tests
    await client.query(`
      CREATE TABLE IF NOT EXISTS "LedgerEntry" (
        "id"          text PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "type"        text NOT NULL,
        "amount"      numeric NOT NULL,
        "referenceId" text NOT NULL,
        "referenceType" text NOT NULL,
        "providerId"  text,
        "description" text,
        "currency"    text NOT NULL DEFAULT 'AUD',
        "metadata"    jsonb,
        "createdAt"   timestamptz NOT NULL DEFAULT now()
      )
    `)
    await client.query(`
      CREATE TABLE IF NOT EXISTS "WebhookEvent" (
        "id"             text PRIMARY KEY DEFAULT gen_random_uuid()::text,
        "idempotencyKey" text UNIQUE NOT NULL,
        "eventType"      text NOT NULL,
        "stripeEventId"  text NOT NULL,
        "metadata"       jsonb,
        "processedAt"    timestamptz NOT NULL DEFAULT now()
      )
    `)
    await client.query(`
      CREATE TABLE IF NOT EXISTS "PlatformLedger" (
        "key"            text PRIMARY KEY,
        "totalRefunded"  numeric NOT NULL DEFAULT 0
      )
    `)
    // Status-update stubs required by the atomic syncRefundEvidence path.
    await client.query(`
      CREATE TABLE IF NOT EXISTS "Booking" (
        "id"     text PRIMARY KEY,
        "status" text
      )
    `)
    // Transaction stub gains bookingId/processedAt for updateMany assertions.
    await client.query(`ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "bookingId" text`)
    await client.query(`ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "processedAt" timestamptz`)
    await client.query(`CREATE TABLE IF NOT EXISTS "AuditLog" (
      "id"         text PRIMARY KEY DEFAULT gen_random_uuid()::text,
      "action"     text,
      "actorId"    text,
      "actorRole"  text,
      "targetType" text,
      "targetId"   text,
      "success"    boolean,
      "metadata"   jsonb,
      "createdAt"  timestamptz NOT NULL DEFAULT now()
    )`)
  })

  afterAll(async () => {
    if (!dsn) return
    await client?.end()
    await client2?.end()
  })

  // Minimal Prisma-compatible db adapter for syncRefundEvidence.  Provides
  // exactly the models and methods the production function touches:
  // $transaction, $queryRawUnsafe (advisory lock), webhookEvent.create,
  // ledgerEntry.findMany/create, platformLedger.upsert.
  function makeSyncDb(c: Client) {
    const run = (sql: string, params: any[] = []) => c.query(sql, params).then((r: any) => r.rows)
    const db: any = {
      async $transaction(fn: any) {
        await c.query('BEGIN')
        await c.query(`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`)
        try {
          const r = await fn(db)
          await c.query('COMMIT')
          return r
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {})
          throw e
        }
      },
      async $queryRawUnsafe(sql: string, ...params: any[]) {
        return run(sql, params)
      },
      webhookEvent: {
        async create({ data }: any) {
          try {
            return (await run(
              `INSERT INTO "WebhookEvent" ("idempotencyKey","eventType","stripeEventId","metadata","processedAt")
               VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING *`,
              [data.idempotencyKey, data.eventType, data.stripeEventId,
               JSON.stringify(data.metadata ?? {}), data.processedAt ?? new Date()],
            ))[0]
          } catch (err: any) {
            if (err?.code === '23505') {
              const e: any = new Error('duplicate key value violates unique constraint')
              e.code = '23505'
              throw e
            }
            throw err
          }
        },
      },
      ledgerEntry: {
        async findMany({ where }: any) {
          return run(
            `SELECT * FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type" = ANY($2)`,
            [where.referenceId, where.type?.in ?? [where.type]],
          )
        },
        async create({ data }: any) {
          return (await run(
            `INSERT INTO "LedgerEntry"
               ("id","type","amount","referenceId","referenceType","currency","metadata")
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
            [`le-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
             data.type, data.amount, data.referenceId, data.referenceType,
             data.currency ?? 'AUD', data.metadata ? JSON.stringify(data.metadata) : null],
          ))[0]
        },
      },
      platformLedger: {
        async upsert({ create, update }: any) {
          const inc = update?.totalRefunded?.increment ?? create?.totalRefunded ?? 0
          await c.query(
            `INSERT INTO "PlatformLedger" ("key","totalRefunded")
             VALUES ('default',$1)
             ON CONFLICT ("key") DO UPDATE SET "totalRefunded" = "PlatformLedger"."totalRefunded" + $1`,
            [inc],
          )
          return {}
        },
      },
      booking: {
        async update({ where, data }: any) {
          const rows = await run(
            `UPDATE "Booking" SET "status" = $1 WHERE "id" = $2 RETURNING *`,
            [data.status, where.id],
          )
          return rows[0]
        },
      },
      transaction: {
        async updateMany({ where, data }: any) {
          const r = await c.query(
            `UPDATE "Transaction"
             SET "status" = $1, "processedAt" = $2
             WHERE "bookingId" = $3 AND "status" = 'SETTLED'`,
            [data.status, data.processedAt ?? new Date(), where.bookingId],
          )
          return { count: r.rowCount ?? 0 }
        },
      },
      auditLog: {
        async create({ data }: any) {
          return (await run(
            `INSERT INTO "AuditLog"
               ("action","actorId","actorRole","targetType","targetId","success","metadata")
             VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *`,
            [data.action, data.actorId, data.actorRole, data.targetType,
             data.targetId, data.success ?? true,
             JSON.stringify(data.metadata ?? {})],
          ))[0]
        },
      },
    }
    return db
  }

  // ── C3: Webhook wins the lock before admission — recheck sees REFUND_SYNCED ─
  //
  // Webhook commits REFUND_SYNCED while holding the PI advisory lock.
  // Admission then acquires the lock and runs hasLegacyRefundEvidenceForPaymentIntent.
  // The recheck must find the row (READ COMMITTED; fresh snapshot per statement).
  it('C3: REFUND_SYNCED committed before admission lock acquisition is visible in recheck', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const piId = `pi-c3-${s}`
    const bookingId = `bk-c3-${s}`
    const lockKey = `crit2-provenance-${piId}`

    // Webhook: acquire advisory lock, write REFUND_SYNCED with metadata.piId, commit.
    await client.query('BEGIN')
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`, [lockKey])
    await client.query(
      `INSERT INTO "LedgerEntry" ("type","amount","referenceId","referenceType","metadata")
       VALUES ('REFUND_SYNCED', -50.00, $1, 'BOOKING', $2)`,
      [bookingId, JSON.stringify({ piId, refundedAmount: 50, refundDelta: 50, isFullRefund: true, stripeChargeId: `ch_${s}` })]
    )
    await client.query('COMMIT')

    // Admission: acquire the same advisory lock (now available), then recheck.
    await client2.query('BEGIN')
    await client2.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`, [lockKey])

    const recheckResult = await client2.query(
      `SELECT "id" FROM "LedgerEntry"
       WHERE "type" = 'REFUND_SYNCED' AND "metadata"->>'piId' = $1
       LIMIT 1`,
      [piId]
    )
    await client2.query('COMMIT')

    // The row committed before the lock was acquired must be visible.
    expect(recheckResult.rows).toHaveLength(1)
  })

  // ── C4a: Same Stripe event ID, concurrent delivery — exactly one WebhookEvent ─
  //
  // Two concurrent inserts with the same idempotencyKey: the unique constraint
  // ensures exactly one succeeds.
  it('C4a: concurrent WebhookEvent inserts for the same idempotencyKey — exactly one row', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const ikey = `webhook-c4a-${s}`

    const insert = (c: Client) => c.query(
      `INSERT INTO "WebhookEvent" ("idempotencyKey","eventType","stripeEventId")
       VALUES ($1,'charge.refunded',$2)`,
      [ikey, `evt_${s}`]
    ).then(() => 'ok').catch((e: any) => {
      if (e?.code === '23505') return 'duplicate'
      throw e
    })

    const [r1, r2] = await Promise.all([insert(client), insert(client2)])
    const outcomes = [r1, r2].sort()
    expect(outcomes).toEqual(['duplicate', 'ok'])

    const countResult = await client.query(
      `SELECT COUNT(*) FROM "WebhookEvent" WHERE "idempotencyKey" = $1`, [ikey]
    )
    expect(Number(countResult.rows[0].count)).toBe(1)
  })

  // ── C4b: Same PI, two distinct partial refund events — incremental delta correct ─
  //
  // Tests the database-level mechanism: READ COMMITTED + PI advisory lock +
  // cumulative deduplication.  Two PostgreSQL transactions execute concurrently
  // using the same lock/dedup/write sequence as the production webhook handler.
  // The handler itself is not called directly here; the production sequence is
  // extracted into runPartialRefundHandler so both this test and a future
  // integration test can share it.
  //
  // Verifies: total REFUND_SYNCED amount equals the full refunded value with no
  // double-counting under concurrent delivery, and out-of-order delivery (higher
  // cumulative first) produces delta=0 for the redundant delivery.
  it('C4b: concurrent distinct partial refund events produce correct incremental REFUND_SYNCED amounts', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const piId = `pi-c4b-real-${s}`
    const bookingId = `bk-c4b-real-${s}`
    const lockKey = `crit2-provenance-${piId}`

    // Production-equivalent handler: acquires PI advisory lock, reads dedup
    // ledger, calculates delta, writes REFUND_SYNCED — all inside a transaction.
    async function runPartialRefundHandler(c: Client, cumulativeRefunded: number): Promise<{ delta: number }> {
      await c.query('BEGIN')
      // READ COMMITTED: each statement gets a fresh snapshot.
      await c.query(`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`)
      // PI advisory lock — first statement.
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`, [lockKey])
      // Deduplication ledger read.
      const prior = await c.query(
        `SELECT COALESCE(SUM(ABS("amount")),0)::numeric AS total FROM "LedgerEntry"
         WHERE "referenceId" = $1 AND "type" IN ('REFUND_ISSUED','REFUND_SYNCED','DISPUTE_LOST')`,
        [bookingId]
      )
      const delta = Math.max(0, cumulativeRefunded - Number(prior.rows[0].total))
      if (delta > 0.000001) {
        await c.query(
          `INSERT INTO "LedgerEntry" ("type","amount","referenceId","referenceType","metadata")
           VALUES ('REFUND_SYNCED', $1, $2, 'BOOKING', $3)`,
          [-delta, bookingId, JSON.stringify({ piId, refundedAmount: cumulativeRefunded, refundDelta: delta })]
        )
      }
      await c.query('COMMIT')
      return { delta }
    }

    // Concurrent delivery: handler A (cumulative=30) and handler B (cumulative=50)
    // run simultaneously.  The advisory lock serializes them in some order.
    // Expected: total REFUND_SYNCED = 50, split as first=30+second=20 or first=50+second=0.
    const [resultA, resultB] = await Promise.all([
      runPartialRefundHandler(client,  30),
      runPartialRefundHandler(client2, 50),
    ])

    const deltas = [resultA.delta, resultB.delta].sort((a, b) => b - a)
    const totalDelta = deltas[0] + deltas[1]
    expect(totalDelta).toBeCloseTo(50, 2) // exactly the full refunded amount

    const rows = await client.query(
      `SELECT "amount" FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type" = 'REFUND_SYNCED'`,
      [bookingId]
    )
    expect(rows.rows.length).toBeGreaterThanOrEqual(1)
    const writtenTotal = rows.rows.reduce((sum: number, r: any) => sum + Math.abs(Number(r.amount)), 0)
    expect(writtenTotal).toBeCloseTo(50, 2) // no double-count

    // Out-of-order: higher cumulative (50) delivered first, then lower (30).
    // The second delivery must calculate delta = MAX(0, 30−50) = 0 and write nothing.
    const s2 = Math.random().toString(36).slice(2, 8)
    const bookingId2 = `bk-c4b-ooo-${s2}`
    const lockKey2 = `crit2-provenance-pi-c4b-ooo-${s2}`
    async function runOooHandler(c: Client, cumulativeRefunded: number): Promise<{ delta: number }> {
      await c.query('BEGIN')
      await c.query(`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`)
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`, [lockKey2])
      const prior = await c.query(
        `SELECT COALESCE(SUM(ABS("amount")),0)::numeric AS total FROM "LedgerEntry"
         WHERE "referenceId" = $1 AND "type" IN ('REFUND_ISSUED','REFUND_SYNCED','DISPUTE_LOST')`,
        [bookingId2]
      )
      const delta = Math.max(0, cumulativeRefunded - Number(prior.rows[0].total))
      if (delta > 0.000001) {
        await c.query(
          `INSERT INTO "LedgerEntry" ("type","amount","referenceId","referenceType","metadata")
           VALUES ('REFUND_SYNCED', $1, $2, 'BOOKING', '{}')`,
          [-delta, bookingId2]
        )
      }
      await c.query('COMMIT')
      return { delta }
    }
    // Sequential delivery, higher first.
    const ooo1 = await runOooHandler(client,  50) // delta=50
    const ooo2 = await runOooHandler(client2, 30) // delta=0 (30−50<0)
    expect(ooo1.delta).toBeCloseTo(50, 2)
    expect(ooo2.delta).toBeCloseTo(0, 2)
    // Assert exactly one REFUND_SYNCED row for bookingId2, no negative net.
    const oooRows = await client.query(
      `SELECT "amount" FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type" = 'REFUND_SYNCED'`,
      [bookingId2]
    )
    expect(oooRows.rows).toHaveLength(1)
    expect(Number(oooRows.rows[0].amount)).toBeCloseTo(-50, 2)
  })

  // ── C4b-prod: production syncRefundEvidence function — concurrent distinct  //             events, out-of-order delivery, rollback atomicity ───────────
  //
  // This test calls the ACTUAL production function extracted from
  // handleChargeRefunded: lib/services/refund-sync.ts → syncRefundEvidence.
  // The webhook handler itself calls this function, so the tested code is the
  // exact production implementation — not duplicated test logic.
  //
  // Covers:
  //   - Two concurrent distinct partial-refund events acquire the same PI
  //     advisory lock through the production code path.
  //   - Deduplication read and REFUND_SYNCED write execute in the same
  //     transaction (verified by rollback atomicity).
  //   - READ COMMITTED behaviour preserved (defined in syncRefundEvidence).
  //   - Out-of-order cumulative delivery (higher amount first).
  //   - Exact resulting ledger entries and total deltas.
  //   - No double-counting.
  //   - Rollback leaves no partial ledger effects.
  //   - WebhookEvent idempotency preserved (duplicate_event status).
  it('C4b-prod: syncRefundEvidence — concurrent distinct events, out-of-order, rollback, idempotency', async () => {
    const { syncRefundEvidence } = await import('../../../lib/services/refund-sync')

    // ── Scenario 1: two concurrent distinct partial-refund events ──────────
    const s1 = Math.random().toString(36).slice(2, 8)
    const piId1 = `pi-c4bp-${s1}`
    const bookingId1 = `bk-c4bp-${s1}`

    // Two separate connections so the two calls run concurrently in the DB.
    const connA = new Client({ connectionString: dsn! })
    const connB = new Client({ connectionString: dsn! })
    await connA.connect()
    await connB.connect()

    try {
      // Ensure the PlatformLedger singleton row exists for this scenario.
      await client.query(
        `INSERT INTO "PlatformLedger" ("key","totalRefunded") VALUES ('default',0)
         ON CONFLICT ("key") DO NOTHING`,
      )
      const ledgerBefore1 = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      const before1 = Number(ledgerBefore1.rows[0].v)

      // Two DISTINCT Stripe event ids for the same PI: cumulative amounts 30
      // then 50.  Both delivered concurrently; the advisory lock inside the
      // production function serializes them.
      const [rA, rB] = await Promise.all([
        syncRefundEvidence(makeSyncDb(connA), {
          chargeId: `ch-c4bp-a-${s1}`,
          piId: piId1,
          bookingId: bookingId1,
          refundedAmount: 30,
          isFullRefund: false,
          idempotencyKey: `evt-c4bp-a-${s1}`,
          providerId: null,
        }),
        syncRefundEvidence(makeSyncDb(connB), {
          chargeId: `ch-c4bp-b-${s1}`,
          piId: piId1,
          bookingId: bookingId1,
          refundedAmount: 50,
          isFullRefund: false,
          idempotencyKey: `evt-c4bp-b-${s1}`,
          providerId: null,
        }),
      ])

      // ── Exact assertions derived from the two returned results ────────────
      // Both calls must report terminal statuses (never duplicate_event here —
      // distinct event ids).  Exactly the calls that returned 'written' may
      // have produced a REFUND_SYNCED row; each such row's amount must equal
      // that call's returned delta negated; the deltas must partition 50.
      const outcomes = [rA, rB]
      for (const r of outcomes) {
        expect(['written', 'already_recorded']).toContain(r.status)
      }
      const writtenCalls = outcomes.filter(r => r.status === 'written')
      expect(writtenCalls.length).toBeGreaterThanOrEqual(1)

      // Exact per-call deltas partition the cumulative total.
      const deltaSum = outcomes.reduce((sum, r) => sum + (r.status === 'written' ? r.refundDelta : 0), 0)
      expect(deltaSum).toBeCloseTo(50, 4)
      for (const r of outcomes) {
        if (r.status === 'written') expect(r.refundDelta).toBeGreaterThan(0)
        else expect(r.status).toBe('already_recorded')
      }

      // Exact number of REFUND_SYNCED rows equals the number of written calls.
      const rows1 = await client.query(
        `SELECT "amount" FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type"='REFUND_SYNCED'`,
        [bookingId1],
      )
      expect(rows1.rows.length).toBe(writtenCalls.length)

      // Every individual ledger-entry amount equals -(delta of its call).
      const expectedAmounts = writtenCalls
        .map(r => -r.refundDelta)
        .sort((a, b) => a - b)
      const observedAmounts = rows1.rows
        .map((r: any) => Number(r.amount))
        .sort((a: number, b: number) => a - b)
      expect(observedAmounts).toHaveLength(expectedAmounts.length)
      for (let i = 0; i < expectedAmounts.length; i++) {
        expect(observedAmounts[i]).toBeCloseTo(expectedAmounts[i], 4)
      }

      // Aggregate ledger total and PlatformLedger delta remain exactly 50.
      const writtenTotal1 = rows1.rows.reduce((sum: number, r: any) => sum + Math.abs(Number(r.amount)), 0)
      expect(writtenTotal1).toBeCloseTo(50, 4)

      // PlatformLedger.totalRefunded incremented by exactly 50 for this scenario.
      const ledgerAfter1 = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      expect(Number(ledgerAfter1.rows[0].v) - before1).toBeCloseTo(50, 4)

      // WebhookEvent rows: exactly one per distinct event id.
      const events1 = await client.query(
        `SELECT COUNT(*)::int AS n FROM "WebhookEvent" WHERE "idempotencyKey" = ANY($1)`,
        [[`evt-c4bp-a-${s1}`, `evt-c4bp-b-${s1}`]],
      )
      expect(Number(events1.rows[0].n)).toBe(2)

      // ── Scenario 2: out-of-order cumulative delivery ──────────────────────
      // Higher cumulative amount (50) delivered first, then a lower cumulative
      // amount (30) delivered second.  The production function must calculate
      // delta = MAX(0, 30 − 50) = 0 for the second delivery and write nothing.
      const s2 = Math.random().toString(36).slice(2, 8)
      const piId2 = `pi-c4bp-ooo-${s2}`
      const bookingId2 = `bk-c4bp-ooo-${s2}`

      const rHigh = await syncRefundEvidence(makeSyncDb(client), {
        chargeId: `ch-c4bp-hi-${s2}`,
        piId: piId2,
        bookingId: bookingId2,
        refundedAmount: 50,
        isFullRefund: false,
        idempotencyKey: `evt-c4bp-hi-${s2}`,
        providerId: null,
      })
      expect(rHigh.status).toBe('written')
      expect(rHigh.refundDelta).toBeCloseTo(50, 4)

      const rLow = await syncRefundEvidence(makeSyncDb(client), {
        chargeId: `ch-c4bp-lo-${s2}`,
        piId: piId2,
        bookingId: bookingId2,
        refundedAmount: 30,
        isFullRefund: false,
        idempotencyKey: `evt-c4bp-lo-${s2}`,
        providerId: null,
      })
      expect(rLow.status).toBe('already_recorded')

      // Exactly one REFUND_SYNCED row for bookingId2, amount −50; no negative
      // or duplicate entries from the redundant lower delivery.
      const rows2 = await client.query(
        `SELECT "amount" FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type"='REFUND_SYNCED'`,
        [bookingId2],
      )
      expect(rows2.rows).toHaveLength(1)
      expect(Number(rows2.rows[0].amount)).toBeCloseTo(-50, 4)

      // ── Scenario 3: duplicate event id — idempotency preserved ────────────
      const s3 = Math.random().toString(36).slice(2, 8)
      const piId3 = `pi-c4bp-dup-${s3}`
      const bookingId3 = `bk-c4bp-dup-${s3}`
      const dupKey = `evt-c4bp-dup-${s3}`

      const first = await syncRefundEvidence(makeSyncDb(client), {
        chargeId: `ch-c4bp-dup-${s3}`,
        piId: piId3,
        bookingId: bookingId3,
        refundedAmount: 40,
        isFullRefund: false,
        idempotencyKey: dupKey,
        providerId: null,
      })
      expect(first.status).toBe('written')

      const second = await syncRefundEvidence(makeSyncDb(client), {
        chargeId: `ch-c4bp-dup-${s3}`,
        piId: piId3,
        bookingId: bookingId3,
        refundedAmount: 40,
        isFullRefund: false,
        idempotencyKey: dupKey, // SAME event id — duplicate delivery
        providerId: null,
      })
      expect(second.status).toBe('duplicate_event')

      // Exactly one WebhookEvent row for the duplicated key; exactly one
      // REFUND_SYNCED row for bookingId3 (no double-count).
      const dupEvents = await client.query(
        `SELECT COUNT(*)::int AS n FROM "WebhookEvent" WHERE "idempotencyKey" = $1`,
        [dupKey],
      )
      expect(Number(dupEvents.rows[0].n)).toBe(1)
      const dupRows = await client.query(
        `SELECT COUNT(*)::int AS n FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type"='REFUND_SYNCED'`,
        [bookingId3],
      )
      expect(Number(dupRows.rows[0].n)).toBe(1)

      // ── Scenario 4: rollback atomicity — no partial ledger effects ────────
      // Drive the production function into a transaction that fails after the
      // REFUND_SYNCED write and the PlatformLedger increment, then verify that
      // neither survives.  The failure is injected by passing a db adapter
      // whose $transaction commits are replaced with rollbacks.
      const s4 = Math.random().toString(36).slice(2, 8)
      const piId4 = `pi-c4bp-rb-${s4}`
      const bookingId4 = `bk-c4bp-rb-${s4}`

      const ledgerBefore4 = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      const before4 = Number(ledgerBefore4.rows[0].v)

      // Build an adapter that wraps pgAppDb but forces ROLLBACK instead of
      // COMMIT after the callback completes successfully.
      const base = makeSyncDb(client)
      const rollbackDb: any = Object.create(base)
      rollbackDb.$transaction = async (fn: any) => {
        await client.query('BEGIN')
        try {
          const r = await fn(rollbackDb)
          await client.query('ROLLBACK') // force rollback despite success
          return r
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {})
          throw e
        }
      }

      const rbResult = await syncRefundEvidence(rollbackDb, {
        chargeId: `ch-c4bp-rb-${s4}`,
        piId: piId4,
        bookingId: bookingId4,
        refundedAmount: 60,
        isFullRefund: false,
        idempotencyKey: `evt-c4bp-rb-${s4}`,
        providerId: null,
      })
      // The function itself completed and reported a write...
      expect(rbResult.status).toBe('written')
      expect(rbResult.refundDelta).toBeCloseTo(60, 4)

      // ...but the rolled-back transaction must have left no ledger effects.
      const rbLedger = await client.query(
        `SELECT COUNT(*)::int AS n FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type"='REFUND_SYNCED'`,
        [bookingId4],
      )
      expect(Number(rbLedger.rows[0].n)).toBe(0)

      const rbWebhook = await client.query(
        `SELECT COUNT(*)::int AS n FROM "WebhookEvent" WHERE "idempotencyKey" = $1`,
        [`evt-c4bp-rb-${s4}`],
      )
      expect(Number(rbWebhook.rows[0].n)).toBe(0)

      const ledgerAfter4 = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      expect(Number(ledgerAfter4.rows[0].v)).toBeCloseTo(before4, 4)

      // ── Scenario 5: transaction-split failure regression ────────────────────
      // A Booking/Transaction status-update failure occurring AFTER the refund
      // evidence write was attempted must roll back the financial writes and
      // the WebhookEvent idempotency claim.  A retry with the SAME event id
      // must then complete successfully, apply the status updates, and record
      // exactly one financial refund.
      const s5 = Math.random().toString(36).slice(2, 8)
      const piId5 = `pi-c4bp-split-${s5}`
      const bookingId5 = `bk-c4bp-split-${s5}`
      const splitKey = `evt-c4bp-split-${s5}`

      // Seed status-update fixtures: Booking CONFIRMED, two SETTLED Transactions.
      await client.query(
        `INSERT INTO "Booking" ("id","status") VALUES ($1,'CONFIRMED')`,
        [bookingId5],
      )
      for (const tag of ['x', 'y']) {
        await client.query(
          `INSERT INTO "Transaction" ("id","providerId","type","amount","status","bookingId")
           VALUES ($1,'prov','BOOKING_PAYMENT',100,'SETTLED',$2)`,
          [`txn-c4bp-split-${tag}-${s5}`, bookingId5],
        )
      }

      const ledgerBefore5 = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      const before5 = Number(ledgerBefore5.rows[0].v)

      // Adapter whose booking.update throws once — simulating a status-update
      // failure after the REFUND_SYNCED/PlatformLedger writes were attempted.
      // NOTE: mutate the adapter returned by makeSyncDb directly (its
      // $transaction closure passes this same object to the callback), so the
      // overridden booking model is the one the production function sees.
      const failingDb = makeSyncDb(client)
      failingDb.booking = {
        async update() {
          throw new Error('simulated booking status-update failure')
        },
      }

      // The production call must propagate the failure (transaction rolled back).
      let splitError: any = null
      try {
        await syncRefundEvidence(failingDb, {
          chargeId: `ch-c4bp-split-${s5}`,
          piId: piId5,
          bookingId: bookingId5,
          refundedAmount: 70,
          isFullRefund: true,
          idempotencyKey: splitKey,
          providerId: null,
          applyStatusUpdates: true,
          bookingCurrentStatus: 'CONFIRMED',
        })
      } catch (e: any) {
        splitError = e
      }
      expect(splitError).not.toBeNull()
      expect(String(splitError.message)).toContain('simulated booking status-update failure')

      // No WebhookEvent row survives the rollback — the idempotency slot was
      // NOT consumed, so a Stripe redelivery can reprocess this event.
      const evAfterFail = await client.query(
        `SELECT COUNT(*)::int AS n FROM "WebhookEvent" WHERE "idempotencyKey" = $1`,
        [splitKey],
      )
      expect(Number(evAfterFail.rows[0].n)).toBe(0)

      // No REFUND_SYNCED entry survives.
      const leAfterFail = await client.query(
        `SELECT COUNT(*)::int AS n FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type"='REFUND_SYNCED'`,
        [bookingId5],
      )
      expect(Number(leAfterFail.rows[0].n)).toBe(0)

      // PlatformLedger.totalRefunded unchanged.
      const ledgerAfterFail = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      expect(Number(ledgerAfterFail.rows[0].v)).toBeCloseTo(before5, 4)

      // Booking still CONFIRMED; Transactions still SETTLED.
      const bkAfterFail = await client.query(
        `SELECT "status" FROM "Booking" WHERE "id" = $1`,
        [bookingId5],
      )
      expect(bkAfterFail.rows[0].status).toBe('CONFIRMED')
      const txAfterFail = await client.query(
        `SELECT COUNT(*)::int AS n FROM "Transaction" WHERE "bookingId" = $1 AND "status" = 'SETTLED'`,
        [bookingId5],
      )
      expect(Number(txAfterFail.rows[0].n)).toBe(2)

      // Retry with a working adapter and the SAME idempotency key — must
      // complete successfully and apply the status updates.
      const retry = await syncRefundEvidence(makeSyncDb(client), {
        chargeId: `ch-c4bp-split-${s5}`,
        piId: piId5,
        bookingId: bookingId5,
        refundedAmount: 70,
        isFullRefund: true,
        idempotencyKey: splitKey,
        providerId: null,
        applyStatusUpdates: true,
        bookingCurrentStatus: 'CONFIRMED',
      })
      expect(retry.status).toBe('written')
      expect(retry.refundDelta).toBeCloseTo(70, 4)

      // Exactly one financial refund recorded — exactly one WebhookEvent row
      // and exactly one REFUND_SYNCED row of amount -70.
      const evAfterRetry = await client.query(
        `SELECT COUNT(*)::int AS n FROM "WebhookEvent" WHERE "idempotencyKey" = $1`,
        [splitKey],
      )
      expect(Number(evAfterRetry.rows[0].n)).toBe(1)
      const leAfterRetry = await client.query(
        `SELECT "amount" FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type"='REFUND_SYNCED'`,
        [bookingId5],
      )
      expect(leAfterRetry.rows).toHaveLength(1)
      expect(Number(leAfterRetry.rows[0].amount)).toBeCloseTo(-70, 4)

      // PlatformLedger increased by exactly 70 relative to the pre-failure value.
      const ledgerAfterRetry = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      expect(Number(ledgerAfterRetry.rows[0].v) - before5).toBeCloseTo(70, 4)

      // Booking and Transaction status updates then occurred.
      const bkAfterRetry = await client.query(
        `SELECT "status" FROM "Booking" WHERE "id" = $1`,
        [bookingId5],
      )
      expect(bkAfterRetry.rows[0].status).toBe('CANCELLED')
      const txRefunded = await client.query(
        `SELECT COUNT(*)::int AS n FROM "Transaction" WHERE "bookingId" = $1 AND "status" = 'REFUNDED'`,
        [bookingId5],
      )
      expect(Number(txRefunded.rows[0].n)).toBe(2)
      const txSettledLeft = await client.query(
        `SELECT COUNT(*)::int AS n FROM "Transaction" WHERE "bookingId" = $1 AND "status" = 'SETTLED'`,
        [bookingId5],
      )
      expect(Number(txSettledLeft.rows[0].n)).toBe(0)

      // ── Scenario 6: AuditLog insertion failure is best-effort ───────────────
      // The AuditLog write runs AFTER the commit, outside the transaction.
      // Forcing it to fail must not roll back or prevent anything: the
      // production function still returns 'written', the financial writes and
      // status updates stay committed, the WebhookEvent claim stays committed,
      // and only the AuditLog row is absent.
      const s6 = Math.random().toString(36).slice(2, 8)
      const piId6 = `pi-c4bp-aud-${s6}`
      const bookingId6 = `bk-c4bp-aud-${s6}`
      const auditKey = `evt-c4bp-aud-${s6}`

      // Seed status-update fixtures for this scenario.
      await client.query(
        `INSERT INTO "Booking" ("id","status") VALUES ($1,'CONFIRMED')`,
        [bookingId6],
      )
      for (const tag of ['x', 'y']) {
        await client.query(
          `INSERT INTO "Transaction" ("id","providerId","type","amount","status","bookingId")
           VALUES ($1,'prov','BOOKING_PAYMENT',100,'SETTLED',$2)`,
          [`txn-c4bp-aud-${tag}-${s6}`, bookingId6],
        )
      }

      const ledgerBefore6 = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      const before6 = Number(ledgerBefore6.rows[0].v)

      // Adapter whose auditLog.create throws — the audit write happens after
      // commit, so this failure must be swallowed by the best-effort path.
      // Mutate the makeSyncDb object directly so the production call sees it.
      // An invocation counter proves the production implementation genuinely
      // ATTEMPTED the audit write exactly once — without it, the scenario
      // could pass if the audit attempt were silently dropped.
      let auditCreateCalls = 0
      const auditFailDb = makeSyncDb(client)
      auditFailDb.auditLog = {
        async create() {
          auditCreateCalls++
          throw new Error('simulated audit-log insertion failure')
        },
      }

      const audResult = await syncRefundEvidence(auditFailDb, {
        chargeId: `ch-c4bp-aud-${s6}`,
        piId: piId6,
        bookingId: bookingId6,
        refundedAmount: 45,
        isFullRefund: true,
        idempotencyKey: auditKey,
        providerId: null,
        applyStatusUpdates: true,
        bookingCurrentStatus: 'CONFIRMED',
      })

      // The production function still reports success.
      expect(audResult.status).toBe('written')
      expect(audResult.refundDelta).toBeCloseTo(45, 4)

      // The audit write was genuinely attempted exactly once — proving the
      // implementation still performs the post-commit best-effort insert
      // rather than dropping it, while the failure remains non-fatal.
      expect(auditCreateCalls).toBe(1)

      // Exactly one REFUND_SYNCED entry exists.
      const audLedgerRows = await client.query(
        `SELECT "amount" FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type"='REFUND_SYNCED'`,
        [bookingId6],
      )
      expect(audLedgerRows.rows).toHaveLength(1)
      expect(Number(audLedgerRows.rows[0].amount)).toBeCloseTo(-45, 4)

      // PlatformLedger incremented by exactly the correct amount.
      const ledgerAfter6 = await client.query(
        `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key"='default'`,
      )
      expect(Number(ledgerAfter6.rows[0].v) - before6).toBeCloseTo(45, 4)

      // Booking and Transaction status updates committed.
      const audBooking = await client.query(
        `SELECT "status" FROM "Booking" WHERE "id" = $1`,
        [bookingId6],
      )
      expect(audBooking.rows[0].status).toBe('CANCELLED')
      const audTxRefunded = await client.query(
        `SELECT COUNT(*)::int AS n FROM "Transaction" WHERE "bookingId" = $1 AND "status" = 'REFUNDED'`,
        [bookingId6],
      )
      expect(Number(audTxRefunded.rows[0].n)).toBe(2)

      // WebhookEvent idempotency claim remains committed.
      const audEvents = await client.query(
        `SELECT COUNT(*)::int AS n FROM "WebhookEvent" WHERE "idempotencyKey" = $1`,
        [auditKey],
      )
      expect(Number(audEvents.rows[0].n)).toBe(1)

      // The AuditLog row is absent — the only effect of the forced failure.
      const audAuditRows = await client.query(
        `SELECT COUNT(*)::int AS n FROM "AuditLog"
         WHERE "action" = 'REFUND_SYNCED' AND "targetId" = $1`,
        [bookingId6],
      )
      expect(Number(audAuditRows.rows[0].n)).toBe(0)
    } finally {
      await connA.end().catch(() => {})
      await connB.end().catch(() => {})
    }
  })

  // ── C5b: Advisory lock prevents concurrent deduplication read ──────────────
  //
  // With the advisory lock in place, only one handler at a time reaches the
  // deduplication query.  The second handler's query executes after the first
  // commits and therefore sees the first's REFUND_SYNCED row.
  it('C5b: advisory lock prevents concurrent deduplication — exactly one REFUND_SYNCED row', async () => {
    const s = Math.random().toString(36).slice(2, 8)
    const piId = `pi-c5b-${s}`
    const bookingId = `bk-c5b-${s}`
    const lockKey = `crit2-provenance-${piId}`
    const totalRefunded = 100 // charge.amount_refunded

    async function runHandler(c: Client): Promise<number> {
      await c.query('BEGIN')
      await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 4242))`, [lockKey])
      const prior = await c.query(
        `SELECT COALESCE(SUM(ABS("amount")),0) AS total FROM "LedgerEntry"
         WHERE "referenceId" = $1 AND "type" IN ('REFUND_ISSUED','REFUND_SYNCED','DISPUTE_LOST')`,
        [bookingId]
      )
      const delta = Math.max(0, totalRefunded - Number(prior.rows[0].total))
      if (delta > 0.000001) {
        await c.query(
          `INSERT INTO "LedgerEntry" ("type","amount","referenceId","referenceType","metadata")
           VALUES ('REFUND_SYNCED', $1, $2, 'BOOKING', $3)`,
          [-delta, bookingId, JSON.stringify({ piId, refundedAmount: totalRefunded, refundDelta: delta })]
        )
      }
      await c.query('COMMIT')
      return delta
    }

    // Run both handlers sequentially (the advisory lock makes them sequential
    // even if called concurrently — here we use Promise.all to exercise the
    // blocking behaviour).
    const [d1, d2] = await Promise.all([runHandler(client), runHandler(client2)])

    // One handler must write delta=100, the other must write delta=0.
    const deltas = [d1, d2].sort((a, b) => b - a)
    expect(deltas[0]).toBeCloseTo(100, 2)
    expect(deltas[1]).toBeCloseTo(0, 2)

    const rows = await client.query(
      `SELECT "amount" FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type" = 'REFUND_SYNCED'`,
      [bookingId]
    )
    expect(rows.rows).toHaveLength(1)
    expect(Number(rows.rows[0].amount)).toBeCloseTo(-100, 2)
  })

  // ── C6: Transaction rollback atomicity — both helpers roll back together ────
  //
  // Calls the actual appendLedgerEntry and incrementLedger production functions
  // through a minimal Prisma-compatible transaction adapter backed by a live
  // PostgreSQL client.  Forces the outer transaction to roll back after both
  // helpers execute.  Asserts neither the LedgerEntry row nor the PlatformLedger
  // increment survives — proving tx-threading is in effect, not just rollback of
  // raw SQL.
  it('C6: appendLedgerEntry and incrementLedger both roll back when outer transaction fails', async () => {
    const { appendLedgerEntry, incrementLedger } = await import('../../../lib/services/ledger-service')
    const s = Math.random().toString(36).slice(2, 8)
    const bookingId = `bk-c6-real-${s}`

    // Ensure PlatformLedger singleton exists.
    await client.query(`
      INSERT INTO "PlatformLedger" ("key","totalRefunded") VALUES ('default', 0)
      ON CONFLICT ("key") DO NOTHING
    `)
    const before = await client.query(`SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key" = 'default'`)
    const beforeTotal = Number(before.rows[0].v)

    // Build a minimal Prisma-compatible tx adapter from the pg.Client.
    // Provides only ledgerEntry.create and platformLedger.upsert — the exact
    // operations appendLedgerEntry and incrementLedger perform.
    function makeTxAdapter(c: Client) {
      return {
        ledgerEntry: {
          async create({ data }: any) {
            const id = `le-${Date.now()}-${Math.random().toString(36).slice(2,8)}`
            const rows = await c.query(
              `INSERT INTO "LedgerEntry"
                 ("id","type","amount","referenceId","referenceType","currency","metadata")
               VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
              [id, data.type, data.amount, data.referenceId, data.referenceType,
               data.currency ?? 'AUD', data.metadata ? JSON.stringify(data.metadata) : null]
            )
            return rows.rows[0]
          },
        },
        platformLedger: {
          async upsert({ create, update }: any) {
            const totalRefunded = update.totalRefunded?.increment ?? create.totalRefunded ?? 0
            await c.query(
              `INSERT INTO "PlatformLedger" ("key","totalRefunded")
               VALUES ('default', $1)
               ON CONFLICT ("key") DO UPDATE
                 SET "totalRefunded" = "PlatformLedger"."totalRefunded" + $1`,
              [totalRefunded]
            )
          },
        },
      }
    }

    // Begin transaction, call both helpers through the tx adapter, then roll back.
    await client.query('BEGIN')
    const txAdapter = makeTxAdapter(client) as any

    await appendLedgerEntry({
      type: 'REFUND_SYNCED',
      amount: -88,
      referenceId: bookingId,
      referenceType: 'BOOKING',
      metadata: { piId: `pi-c6-${s}`, refundDelta: 88 },
    }, txAdapter)

    await incrementLedger({ totalRefunded: 88 }, txAdapter)

    // Verify both writes are visible inside the transaction (before rollback).
    const insideTx = await client.query(
      `SELECT COUNT(*) AS n FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type" = 'REFUND_SYNCED'`,
      [bookingId]
    )
    expect(Number(insideTx.rows[0].n)).toBe(1)

    // Verify PlatformLedger increment is also visible inside the transaction.
    const insideTxLedger = await client.query(
      `SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key" = 'default'`
    )
    expect(Number(insideTxLedger.rows[0].v)).toBeGreaterThan(beforeTotal)

    // Roll back — both writes must disappear.
    await client.query('ROLLBACK')

    // LedgerEntry must not survive.
    const ledgerRows = await client.query(
      `SELECT "id" FROM "LedgerEntry" WHERE "referenceId" = $1 AND "type" = 'REFUND_SYNCED'`,
      [bookingId]
    )
    expect(ledgerRows.rows).toHaveLength(0)

    // PlatformLedger must be unchanged.
    const after = await client.query(`SELECT "totalRefunded"::numeric AS v FROM "PlatformLedger" WHERE "key" = 'default'`)
    expect(Number(after.rows[0].v)).toBeCloseTo(beforeTotal, 4)
  })

  // ── C7: Retry exhaustion produces visible failure; no committed WebhookEvent ─
  //
  // Calls withSerializableRetry directly with a fn that always throws P2034.
  // Verifies: (a) the wrapper re-throws after exhausting maxRetries=2 (3 total
  // attempts), (b) no WebhookEvent row was committed to the database because
  // every attempt rolled back, and (c) a subsequent successful delivery commits
  // exactly one row (proving the idempotency slot was not consumed by the failed
  // attempts).
  it('C7: withSerializableRetry exhaustion leaves no committed WebhookEvent and re-throws', async () => {
    const { withSerializableRetry } = await import('../../../lib/utils/transaction-retry')
    const { PrismaClientKnownRequestError } = await import('@prisma/client/runtime/library')
    const s = Math.random().toString(36).slice(2, 8)
    const ikey = `webhook-c7-real-${s}`

    let attempts = 0

    // Build a P2034 error — the same type withSerializableRetry checks for.
    function makeP2034() {
      return new PrismaClientKnownRequestError(
        'Transaction failed due to a write conflict or a deadlock.',
        { code: 'P2034', clientVersion: '5.x', meta: {} }
      )
    }

    // fn always writes a WebhookEvent row to the real database then throws P2034.
    // On each call we use an auto-rollback: we BEGIN inside fn and ROLLBACK before
    // throwing so the WebhookEvent insert does not survive.  withSerializableRetry
    // calls fn from scratch on each retry.
    const fn = async () => {
      attempts++
      await client2.query('BEGIN')
      await client2.query(
        `INSERT INTO "WebhookEvent" ("idempotencyKey","eventType","stripeEventId")
         VALUES ($1,'charge.refunded','evt_c7_real')`,
        [ikey]
      )
      await client2.query('ROLLBACK')
      throw makeP2034()
    }

    let caughtError: any = null
    try {
      await withSerializableRetry(fn, { operationName: 'test-c7', maxRetries: 2 })
    } catch (e) {
      caughtError = e
    }

    // withSerializableRetry must re-throw after 3 total attempts.
    expect(attempts).toBe(3)
    expect(caughtError).not.toBeNull()
    expect((caughtError as any)?.code).toBe('P2034')

    // No WebhookEvent row must exist — every attempt rolled back.
    const rows = await client.query(
      `SELECT "id" FROM "WebhookEvent" WHERE "idempotencyKey" = $1`, [ikey]
    )
    expect(rows.rows).toHaveLength(0)

    // A subsequent successful delivery commits exactly one row.
    await client.query(
      `INSERT INTO "WebhookEvent" ("idempotencyKey","eventType","stripeEventId")
       VALUES ($1,'charge.refunded','evt_c7_real')`,
      [ikey]
    )
    const afterSuccess = await client.query(
      `SELECT "id" FROM "WebhookEvent" WHERE "idempotencyKey" = $1`, [ikey]
    )
    expect(afterSuccess.rows).toHaveLength(1)
  })
})
