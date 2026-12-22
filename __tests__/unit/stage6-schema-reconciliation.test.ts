/**
 * C3-0E Stage 6 — schema/migration reconciliation regression tests.
 *
 * Locks in the four independently authorised corrections delivered on this
 * branch, and guards the December 8 exclusion boundary:
 *
 *   1. PlatformSettings.saasPaymentsEnabled model field exists (mirrors the
 *      tracked 20261212000000_add_saas_payments_flag migration column).
 *   2. Provider declares @@index([businessId]) (mirrors the index created by
 *      the tracked WLA-012 FK migration).
 *   3. Provider.minAdvanceHours schema default is 2, the drift-alignment
 *      script also defaults to 2, and a tracked guarded migration now owns
 *      the column.
 *   4. The Customer tail-reconciliation migration exists and converges
 *      soft-delete state with existence guards.
 *   5. The December 8 voice_callback_inbox candidate migration is NOT present
 *      in the executable chain — it stays parked until owner provenance and
 *      a _prisma_migrations checksum comparison confirm it.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const schema = readFileSync(join(root, 'prisma', 'schema.prisma'), 'utf-8')
const drift = readFileSync(join(root, 'scripts', 'test-db-drift-alignment.sql'), 'utf-8')
const migrationsDir = join(root, 'prisma', 'migrations')

function readMigration(name: string): string {
  const p = join(migrationsDir, name, 'migration.sql')
  if (!existsSync(p)) return ''
  return readFileSync(p, 'utf-8')
}

/** Extract a top-level Prisma model block by name. */
function modelBlock(source: string, name: string): string {
  const start = source.indexOf(`model ${name} {`)
  if (start === -1) return ''
  const end = source.indexOf('\n}', start)
  return source.slice(start, end + 2)
}

// ─── 1. saasPaymentsEnabled ───────────────────────────────────────────────────

describe('Stage 6 — PlatformSettings.saasPaymentsEnabled', () => {
  it('model declares the gate field with a false default', () => {
    const block = modelBlock(schema, 'PlatformSettings')
    expect(block).not.toBe('')
    expect(block).toMatch(/saasPaymentsEnabled\s+Boolean\s+@default\(false\)/)
  })

  it('tracked migration owns the column with the same default', () => {
    const sql = readMigration('20261212000000_add_saas_payments_flag')
    expect(sql).toContain('saasPaymentsEnabled')
    expect(sql).toContain('DEFAULT false')
  })
})

// ─── 2. Provider businessId index ─────────────────────────────────────────────

describe('Stage 6 — Provider.businessId index', () => {
  it('Provider model declares @@index([businessId])', () => {
    const block = modelBlock(schema, 'Provider')
    expect(block).not.toBe('')
    expect(block).toContain('@@index([businessId])')
  })

  it('tracked FK migration creates the index', () => {
    const sql = readMigration('20261103000001_wla_012_provider_business_fk')
    expect(sql).toContain('CREATE INDEX "Provider_businessId_idx"')
  })

  it('forward repair migration exists and is guarded/fail-closed', () => {
    const sql = readMigration('20261221000001_stage6_provider_businessid_index')
    expect(sql).not.toBe('')
    expect(sql).toContain('Provider_businessId_idx')
    expect(sql).toContain('to_regclass')
    expect(sql).toContain('RAISE EXCEPTION')
    expect(sql).toContain('RAISE NOTICE')
  })
})

// ─── 3. minAdvanceHours default authority ─────────────────────────────────────

describe('Stage 6 — minAdvanceHours default 2', () => {
  it('schema declares default(2) on the Provider model', () => {
    const block = modelBlock(schema, 'Provider')
    expect(block).not.toBe('')
    expect(block).toMatch(/minAdvanceHours\s+Int\s+@default\(2\)/)
  })

  it('schema declares default(2) on the BusinessSettings model', () => {
    const block = modelBlock(schema, 'BusinessSettings')
    expect(block).not.toBe('')
    expect(block).toMatch(/minAdvanceHours\s+Int\s+@default\(2\)/)
  })

  it('schema declares default(2) on the BusinessService model', () => {
    const block = modelBlock(schema, 'BusinessService')
    expect(block).not.toBe('')
    expect(block).toMatch(/minAdvanceHours\s+Int\s+@default\(2\)/)
  })

  it('drift script no longer defaults to 24 and normalises the column default', () => {
    expect(drift).toContain('minAdvanceHours')
    expect(drift).not.toContain('DEFAULT 24')
    expect(drift).toContain('DEFAULT 2')
    expect(drift).toContain('SET DEFAULT 2')
  })

  it('tracked guarded migration owns the Provider column and normalises the default', () => {
    const sql = readMigration('20261221000000_stage6_provider_min_advance_hours')
    expect(sql).not.toBe('')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS "minAdvanceHours"')
    expect(sql).toContain('DEFAULT 2')
    expect(sql).toContain('SET DEFAULT 2')
  })
})

// ─── 4. Customer tail reconciliation ─────────────────────────────────────────

describe('Stage 6 — Customer state reconcile migration', () => {
  it('exists and converges soft-delete state under existence guards', () => {
    const sql = readMigration('20261221000002_stage6_customer_state_reconcile')
    expect(sql).not.toBe('')
    expect(sql).toContain('to_regclass')
    expect(sql).toContain('"deletedAt" TIMESTAMP(3)')
    expect(sql).toContain('"deletedBy" TEXT')
    expect(sql).toContain('Customer_preferredProviderId_deletedAt_idx')
    expect(sql).toContain('Customer_email_deletedAt_idx')
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS')
    expect(sql).toContain('CREATE INDEX IF NOT EXISTS')
  })

  it('does not create the Customer table (bootstrap bridging is orchestration-side)', () => {
    const sql = readMigration('20261221000002_stage6_customer_state_reconcile')
    expect(sql).not.toContain('CREATE TABLE')
  })
})

// ─── 5. December 8 exclusion boundary ────────────────────────────────────────

describe('Stage 6 — December 8 candidate exclusion', () => {
  it('voice_callback_inbox migration directory is absent from the executable chain', () => {
    const dirs = readdirSync(migrationsDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
    expect(dirs).not.toContain('20261208000000_voice_callback_inbox')
  })

  it('schema still carries the VoiceCallback model the candidate would create', () => {
    // Parity context for the parked candidate: main already models the table,
    // so the candidate remains a schema-consistent artifact awaiting provenance
    // and checksum confirmation — not a schema gap.
    const block = modelBlock(schema, 'VoiceCallback')
    expect(block).not.toBe('')
    expect(block).toContain('callbackNumber')
  })
})
