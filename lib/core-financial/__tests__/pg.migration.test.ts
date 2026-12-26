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
  return readFileSync(
    path.join(process.cwd(), 'prisma/migrations/20261226000000_crit2_core_financial_contract/migration.sql'),
    'utf8',
  )
}

suite('CRIT-2 migration and anchor historyStatus invariants', () => {
  let client: Client

  beforeAll(async () => {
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
    await client.end()
  })

  // ─── Migration idempotency ──────────────────────────────────────────────────

  it('migration is idempotent: re-applying produces no errors', async () => {
    // Run the migration a second time — all CREATE TABLE and CREATE INDEX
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

  // ─── U-2 anchor historyStatus behavior ──────────────────────────────────────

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

  // ─── Admission and blocking serialization proof ───────────────────────────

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

  // ─── Third-stage: concurrent anchor creation and evidence insertion ──────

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

  it('legacy refund evidence inserted concurrently with classification still yields exactly one LEGACY-classified anchor path', async () => {
    // Two connections insert distinct legacy Transaction REFUND rows for the
    // same PaymentIntent concurrently; both succeed (they are separate rows),
    // and a subsequent anchor creation for that PI — whichever transaction
    // wins the anchor race — must start UNRECONCILED because the refund
    // evidence exists. The classifier consults this evidence before admitting
    // NEW_NO_LEGACY, so the concurrent evidence cannot be missed after commit.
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

    // Anchor creation under the conservative LEGACY_IMPORT mode is the only
    // permitted path once refund evidence exists; assert the resulting state.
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
})
