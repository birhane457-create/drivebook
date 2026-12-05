/**
 * DEPLOY-001: Verify and optionally apply the chk_cancellation_status constraint fix.
 *
 * Usage:
 *   node scripts/deploy-001-verify-constraint.mjs --check   (read-only: show current state)
 *   node scripts/deploy-001-verify-constraint.mjs --apply   (apply the fix)
 *   node scripts/deploy-001-verify-constraint.mjs --verify  (apply + verify result)
 */
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { PrismaClient } = require('@prisma/client')

const arg = process.argv[2] || '--check'

const url = process.env.DIRECT_URL || process.env.DATABASE_URL
if (!url) {
  console.error('No DATABASE_URL or DIRECT_URL in environment')
  process.exit(1)
}

const prisma = new PrismaClient({
  datasources: { db: { url } },
})

async function getConstraintDef() {
  const rows = await prisma.$queryRawUnsafe(`
    SELECT conname,
           pg_get_constraintdef(oid) AS def
    FROM   pg_constraint
    WHERE  conname = 'chk_cancellation_status'
    LIMIT  1
  `)
  return rows[0] ?? null
}

async function applyFix() {
  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Booking"
      DROP CONSTRAINT IF EXISTS "chk_cancellation_status",
      ADD CONSTRAINT "chk_cancellation_status"
        CHECK ("cancellationStatus" IS NULL
          OR "cancellationStatus" IN ('PENDING', 'APPROVING', 'APPROVED', 'REJECTED'))
  `)
}

try {
  const before = await getConstraintDef()
  console.log('\n── BEFORE ──────────────────────────────────────────────')
  console.log(before ? before.def : '(constraint not found)')

  if (arg === '--check') {
    const hasApproving = before?.def?.includes('APPROVING') ?? false
    console.log('\nResult:', hasApproving
      ? '✅ APPROVING is already in the constraint — no action needed'
      : '❌ APPROVING is MISSING — run with --apply to fix'
    )
    process.exit(hasApproving ? 0 : 1)
  }

  if (arg === '--apply' || arg === '--verify') {
    console.log('\nApplying fix…')
    await applyFix()
    console.log('Done.')
  }

  if (arg === '--verify') {
    const after = await getConstraintDef()
    console.log('\n── AFTER ───────────────────────────────────────────────')
    console.log(after ? after.def : '(constraint not found after apply)')
    const ok = after?.def?.includes('APPROVING') ?? false
    console.log('\nVerification:', ok ? '✅ PASS' : '❌ FAIL — APPROVING still missing')
    process.exit(ok ? 0 : 1)
  }
} catch (err) {
  console.error('Error:', err.message)
  process.exit(1)
} finally {
  await prisma.$disconnect()
}
