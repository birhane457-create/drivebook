import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const schema = readFileSync(resolve(root, 'prisma/schema.prisma'), 'utf8')
const holdMigration = readFileSync(
  resolve(root, 'prisma/migrations/20261220000000_wallet_payment_reconciliation_holds/migration.sql'),
  'utf8',
)
const paymentIntentMigration = readFileSync(
  resolve(root, 'prisma/migrations/20261220000001_wallet_payment_intent_type_unique/migration.sql'),
  'utf8',
)

describe('wallet payment M3-3 migration contract', () => {
  it('models a globally unique nullable Checkout Session identity and source identity', () => {
    expect(schema).toMatch(/checkoutSessionId\s+String\?\s+@unique/)
    expect(schema).toMatch(/@@unique\(\[sourceType, sourceId\]\)/)
    expect(holdMigration).toContain('"WalletPaymentReconciliationHold_checkoutSessionId_key"')
    expect(holdMigration).toContain('"WalletPaymentReconciliationHold_sourceType_sourceId_key"')
    expect(holdMigration).toContain('"checkoutSessionId" = "sourceId"')
  })

  it('constrains hold states, lease ownership, attempts and terminal timestamps', () => {
    expect(holdMigration).toContain("'PENDING', 'PROCESSING', 'RETRY_WAIT', 'MANUAL_REVIEW', 'RESOLVED', 'CLOSED_NO_PAYMENT'")
    expect(holdMigration).toContain('"WalletPaymentReconciliationHold_lease_state_check"')
    expect(holdMigration).toContain('"WalletPaymentReconciliationHold_attemptCount_check"')
    expect(holdMigration).toContain('"WalletPaymentReconciliationHold_resolved_state_check"')
  })

  it('protects review history from update, delete and truncate', () => {
    expect(schema).toMatch(/model WalletPaymentHoldReview[\s\S]*?onDelete: Restrict/)
    expect(holdMigration).toContain('BEFORE UPDATE OR DELETE ON public."WalletPaymentHoldReview"')
    expect(holdMigration).toContain('BEFORE TRUNCATE ON public."WalletPaymentHoldReview"')
    expect(holdMigration).toContain('append-only')
    expect(holdMigration).toContain('CREATE TABLE public."WalletPaymentReconciliationHold"')
    expect(holdMigration).toContain('CREATE TABLE public."WalletPaymentHoldReview"')
    expect(holdMigration).toContain('ON public."WalletPaymentHoldReview"')
  })

  it('replaces global PaymentIntent uniqueness with separate CREDIT and subsidy indexes', () => {
    expect(paymentIntentMigration).toContain('DROP INDEX public."WalletTransaction_stripePaymentIntentId_unique"')
    expect(paymentIntentMigration).toMatch(/CREATE UNIQUE INDEX "WalletTransaction_credit_stripePaymentIntentId_unique"[\s\S]*?WHERE "type" = 'CREDIT'/)
    expect(paymentIntentMigration).toMatch(/CREATE UNIQUE INDEX "WalletTransaction_platformSubsidy_stripePaymentIntentId_unique"[\s\S]*?WHERE "type" = 'PLATFORM_SUBSIDY'/)
    expect(paymentIntentMigration).not.toMatch(/WHERE "type" = 'DEBIT'/)
    expect(paymentIntentMigration).not.toContain('DROP INDEX IF EXISTS "WalletTransaction_platformFee_pi_unique"')
  })

  it('preserves missing and JSON-null PaymentIntent metadata while rejecting malformed present IDs', () => {
    expect(paymentIntentMigration).toContain(`OR NOT ("metadata" ? 'stripePaymentIntentId')`)
    expect(paymentIntentMigration).toContain(`OR "metadata" -> 'stripePaymentIntentId' = 'null'::jsonb`)
    expect(paymentIntentMigration).toContain('COLLATE "C"')
    expect(paymentIntentMigration).toContain(`jsonb_typeof("metadata" -> 'stripePaymentIntentId') IS DISTINCT FROM 'string'`)
    expect(paymentIntentMigration).toContain('Malformed WalletTransaction PaymentIntent metadata exists')
  })

  it('requires every PLATFORM_SUBSIDY row to carry a valid PaymentIntent ID', () => {
    expect(paymentIntentMigration).toContain('"type" = \'PLATFORM_SUBSIDY\'')
    expect(paymentIntentMigration).toContain('PLATFORM_SUBSIDY rows without a valid PaymentIntent ID exist')
    expect(paymentIntentMigration).toContain('"metadata" IS NOT NULL')
    expect(paymentIntentMigration).toContain('AND "metadata" ? \'stripePaymentIntentId\'')
    expect(paymentIntentMigration).toContain('AND "metadata" -> \'stripePaymentIntentId\' <> \'null\'::jsonb')
    expect(paymentIntentMigration).toMatch(/"type" <> 'PLATFORM_SUBSIDY'[\s\S]*?jsonb_typeof\("metadata" -> 'stripePaymentIntentId'\) = 'string'/)
    expect(paymentIntentMigration).toMatch(/"type" <> 'PLATFORM_SUBSIDY'[\s\S]*?COLLATE "C" ~ '\^pi_\[A-Za-z0-9\]\+\$'/)
  })

  it('preflights duplicate same-type funding effects and unrecognized unique indexes under a write lock', () => {
    expect(paymentIntentMigration).toContain('LOCK TABLE public."WalletTransaction" IN SHARE ROW EXCLUSIVE MODE')
    expect(paymentIntentMigration).toContain(`GROUP BY "type", "metadata" ->> 'stripePaymentIntentId'`)
    expect(paymentIntentMigration).toContain('Duplicate CREDIT or PLATFORM_SUBSIDY PaymentIntent records exist')
    expect(paymentIntentMigration).toContain('Unrecognized PaymentIntent unique index')
  })

  it('requires the exact valid historical global index and rejects absent or pre-existing replacement indexes', () => {
    expect(paymentIntentMigration).toContain('Expected public.WalletTransaction_stripePaymentIntentId_unique is missing')
    expect(paymentIntentMigration).toContain('old_index_unique IS DISTINCT FROM TRUE')
    expect(paymentIntentMigration).toContain('old_index_valid IS DISTINCT FROM TRUE')
    expect(paymentIntentMigration).toContain('old_index_ready IS DISTINCT FROM TRUE')
    expect(paymentIntentMigration).toContain('old_index_expression IS DISTINCT FROM')
    expect(paymentIntentMigration).toContain('old_index_predicate IS DISTINCT FROM')
    expect(paymentIntentMigration).toContain("old_index_expression IS DISTINCT FROM 'metadata->>''stripePaymentIntentId'''")
    expect(paymentIntentMigration).toContain("old_index_predicate IS DISTINCT FROM 'metadata->>''stripePaymentIntentId''ISNOTNULL'")
    expect(paymentIntentMigration).toContain('A replacement PaymentIntent index already exists')
    expect(paymentIntentMigration).toContain('DROP INDEX public."WalletTransaction_stripePaymentIntentId_unique"')
    expect(paymentIntentMigration).not.toContain('DROP INDEX IF EXISTS')
  })

  it('qualifies wallet table operations against public schema', () => {
    expect(paymentIntentMigration).toContain('LOCK TABLE public."WalletTransaction"')
    expect(paymentIntentMigration).toContain('ALTER TABLE public."WalletTransaction"')
    expect(paymentIntentMigration).toContain('ON public."WalletTransaction"')
    expect(paymentIntentMigration).toContain('FROM pg_catalog.pg_indexes')
  })
})
