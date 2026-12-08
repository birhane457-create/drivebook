// Baseline the Japan test DB for Prisma migrations.
// Resolves P3005: schema exists (via db push) but _prisma_migrations is empty.
//
// Approach: resolve all 56 existing migrations as "already applied" EXCEPT
// the new one (20261209000000_add_business_service_name_unique), which will
// then run for real. This is the standard production-baseline procedure:
// https://pris.ly/d/migrate-baseline
import { PrismaClient } from '@prisma/client'
import { readdirSync, readFileSync, existsSync } from 'fs'
import { join } from 'path'

const prisma = new PrismaClient()
const MIGRATIONS_DIR = join(process.cwd(), 'prisma', 'migrations')
const NEW_MIGRATION = '20261209000000_add_business_service_name_unique'

async function main() {
  // Collect all migration directories
  const entries = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort()
  console.log(`Found ${entries.length} migration directories`)

  // Ensure _prisma_migrations table exists
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "checksum" TEXT NOT NULL,
      "finished_at" TIMESTAMPTZ,
      "migration_name" TEXT NOT NULL,
      "logs" TEXT,
      "rolled_back_at" TIMESTAMPTZ,
      "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    );
  `)

  // Check current state
  const existing = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int as c FROM "_prisma_migrations"`)
  console.log(`Existing migration records: ${existing[0].c}`)

  if (existing[0].c > 0) {
    console.log('Migrations already recorded — nothing to baseline')
    return
  }

  // Mark all migrations except the new one as applied
  const toBaseline = entries.filter(name => name !== NEW_MIGRATION)
  console.log(`Baselining ${toBaseline.length} migrations as applied`)

  for (const name of toBaseline) {
    const checksumFile = join(MIGRATIONS_DIR, name, 'migration.sql')
    if (!existsSync(checksumFile)) {
      console.warn(`  ⚠ ${name}: no migration.sql, skipping`)
      continue
    }
    // Read the SQL content for a stable checksum basis (Prisma uses its own hash;
    // we record the length-based pseudo-checksum — for baselining this is only
    // informational; the critical part is the applied record existing)
    const sql = readFileSync(checksumFile, 'utf-8')
    const pseudoChecksum = `baseline-${Buffer.byteLength(sql)}-${name.slice(0, 8)}`

    await prisma.$executeRawUnsafe(
      `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "applied_steps_count", "started_at")
       VALUES (gen_random_uuid()::text, $1, now(), $2, 1, now())`,
      pseudoChecksum, name
    )
    console.log(`  ✓ ${name}`)
  }

  console.log(`\nBaselined. The new migration (${NEW_MIGRATION}) is NOT marked as applied.`)
  console.log('Run: npx prisma migrate deploy  →  it should apply only the new migration.')
}

main().catch(e => { console.error(e.message); process.exit(1) }).finally(() => prisma.$disconnect())
