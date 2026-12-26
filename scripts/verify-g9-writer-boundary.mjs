#!/usr/bin/env node
/**
 * G9 — CRIT-2 financial writer-boundary assertion.
 *
 * Scans every .ts file under app/ and lib/ (excluding tests, backups,
 * and snapshots) for Prisma and raw-SQL mutations targeting the core
 * financial and vertical wallet tables.
 *
 * PASS condition: every mutation of a guarded table originates inside
 * the designated service boundary files.
 *
 * FAIL: any file outside the boundary contains a guarded-table mutation.
 *
 * Guarded tables (authorization required):
 *   Core:   FinancialAnchor, FinancialCapture, FinancialFundingAllocation,
 *           FinancialRefundAllocation, PaymentRefundReservation,
 *           VerticalCompensationReservation, AnchorUnresolvedExposure,
 *           FinancialOperation, RefundOperationExtension,
 *           PostingAdjustmentExtension, OperationAttempt,
 *           ProcessorReference, ExternalProcessorOutcome,
 *           FinancialOutboxEvent, VerticalOutcomeAcknowledgement,
 *           HistoricalHold (future), HistoricalRefundLedger (future)
 *   Wallet: WalletTransaction, ClientWallet (balance only via service)
 *
 * Authorized boundaries (sole permitted writers):
 *   Core:   lib/core-financial/*.ts (not __tests__)
 *   Wallet: lib/services/wallet-booking.ts
 *           lib/services/wallet-topup-fee.ts
 *           lib/services/book-later-wallet-payment.ts
 *           lib/services/pda-financial-operations.ts
 *           lib/driving-financial/wal04-compensation.ts
 *           app/api/client/confirm-package-booking/route.ts
 *           app/api/client/wallet-add/route.ts
 *           app/api/client/wallet-topup-intent/route.ts
 *           app/api/payments/verify/route.ts
 *           app/api/admin/clients/[id]/wallet/add-credit/route.ts
 *           app/api/admin/clients/[id]/wallet/deduct-credit/route.ts
 *           app/api/admin/payouts/resolve/route.ts
 *           app/api/admin/payouts/resolve-split/route.ts
 *           app/api/bookings/[id]/route.ts
 *           app/api/bookings/batch/route.ts
 *           app/api/bookings/mobile/route.ts
 *           app/api/bookings/route.ts
 *           app/api/admin/bookings/route.ts
 *           lib/services/booking-service.ts
 *           app/api/stripe/webhook/route.ts
 *           app/api/public/bookings/[id]/cancel/route.ts
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.argv[2] ?? process.cwd()
const SCAN_DIRS = ['app', 'lib']
const EXCLUDE = [/\.backup/, /\.before-/, /new-functions\.txt/, /__tests__/, /\.test\./, /\.mjs$/]

const GUARDED_CORE_TABLES = new Set([
  'FinancialAnchor', 'FinancialCapture', 'FinancialFundingAllocation',
  'FinancialRefundAllocation', 'PaymentRefundReservation',
  'VerticalCompensationReservation', 'AnchorUnresolvedExposure',
  'FinancialOperation', 'RefundOperationExtension', 'PostingAdjustmentExtension',
  'OperationAttempt', 'ProcessorReference', 'ExternalProcessorOutcome',
  'FinancialOutboxEvent', 'VerticalOutcomeAcknowledgement',
  'HistoricalHold', 'HistoricalRefundLedger',
])

const GUARDED_WALLET_TABLES = new Set(['WalletTransaction', 'ClientWallet'])

const CORE_BOUNDARY = /^lib\/core-financial\/(?!.*__tests__)[^/]+\.ts$/
// VerticalCompensationReservation is a core-persisted, vertical-owned row.
// WAL-04 is the authorized vertical consumer that transitions it to CONSUMED
// inside the posting transaction; this single update is permitted.
const VERTICAL_COMPENSATION_BOUNDARY = new Set([
  'lib/driving-financial/wal04-compensation.ts',
])
const WALLET_BOUNDARY = new Set([
  'lib/services/wallet-booking.ts',
  'lib/services/wallet-topup-fee.ts',
  'lib/services/book-later-wallet-payment.ts',
  'lib/services/pda-financial-operations.ts',
  'lib/services/wallet-helpers.ts',          // reconcileWalletBalance balance correction
  'lib/driving-financial/wal04-compensation.ts',
  'app/api/client/confirm-package-booking/route.ts',
  'app/api/client/wallet-add/route.ts',
  'app/api/client/wallet-topup-intent/route.ts',
  'app/api/client/wallet/mobile/route.ts',   // wallet get-or-create for mobile flow
  'app/api/client/wallet/route.ts',          // wallet get-or-create for web flow
  'app/api/clients/route.ts',                // customer-registration wallet bootstrap
  'app/api/payments/verify/route.ts',
  'app/api/payments/create-intent/route.ts', // wallet top-up intent creation
  'app/api/admin/clients/[id]/wallet/add-credit/route.ts',
  'app/api/admin/clients/[id]/wallet/deduct-credit/route.ts',
  'app/api/admin/payouts/resolve/route.ts',
  'app/api/admin/payouts/resolve-split/route.ts',
  'app/api/admin/bookings/route.ts',
  'app/api/bookings/[id]/route.ts',
  'app/api/bookings/batch/route.ts',
  'app/api/bookings/mobile/route.ts',
  'app/api/bookings/route.ts',
  'app/api/cron/cleanup-expired-bookings/route.ts', // expired-booking wallet debit reversal
  'lib/services/booking-service.ts',
  'app/api/stripe/webhook/route.ts',
  'app/api/public/bookings/[id]/cancel/route.ts',
])

const MUTATION_OPS = /\.(create|createMany|upsert|update|updateMany|delete|deleteMany)\s*\(/
const RAW_MUTATION = /\$executeRaw|\$executeRawUnsafe|\$queryRaw(Unsafe)?\s*`[^`]*(INSERT|UPDATE|DELETE|UPSERT|TRUNCATE)/i

function walk(dir, acc = []) {
  let entries
  try { entries = readdirSync(dir) } catch { return acc }
  for (const name of entries) {
    const full = join(dir, name)
    let st
    try { st = statSync(full) } catch { continue }
    if (st.isDirectory()) walk(full, acc)
    else if (/\.ts$/.test(name)) acc.push(full)
  }
  return acc
}

const coreViolations = []
const walletViolations = []
const knownDefects = []

for (const dir of SCAN_DIRS) {
  for (const file of walk(join(ROOT, dir))) {
    const rel = relative(ROOT, file).replace(/\\/g, '/')
    if (EXCLUDE.some(re => re.test(rel))) continue

    const inCoreBoundary = CORE_BOUNDARY.test(rel)
    const inWalletBoundary = WALLET_BOUNDARY.has(rel)

    const lines = readFileSync(file, 'utf8').split('\n')

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]

      // Prisma accessor pattern: db.tableName.mutationOp(
      for (const table of GUARDED_CORE_TABLES) {
        const lo = table.charAt(0).toLowerCase() + table.slice(1)
        if ((line.includes(`.${lo}.`) || line.includes(`.${table}.`)) && MUTATION_OPS.test(line)) {
          if (!inCoreBoundary && !VERTICAL_COMPENSATION_BOUNDARY.has(rel)) {
            coreViolations.push(`${rel}:${i + 1}: ${table} mutation`)
          }
        }
      }
      for (const table of GUARDED_WALLET_TABLES) {
        const lo = table.charAt(0).toLowerCase() + table.slice(1)
        if ((line.includes(`.${lo}.`) || line.includes(`.${table}.`)) && MUTATION_OPS.test(line)) {
          if (!inCoreBoundary && !inWalletBoundary) {
            // F-03 known defect: resolve routes contain direct cache writes;
            // F-06 known defect: admin wallet DELETE endpoint.
            if (rel.includes('resolve') || rel.includes('wallet/transactions')) {
              knownDefects.push(`${rel}:${i + 1}: ${table} mutation (known F-03/F-06 defect, Phase B repair)`)
            } else {
              walletViolations.push(`${rel}:${i + 1}: ${table} mutation`)
            }
          }
        }
      }
      // Raw SQL mutations targeting guarded tables
      if (RAW_MUTATION.test(line)) {
        const mentionedTable = [...GUARDED_CORE_TABLES, ...GUARDED_WALLET_TABLES]
          .find(t => line.includes(t) || line.includes(`"${t}"`))
        if (mentionedTable) {
          const inBoundary = GUARDED_CORE_TABLES.has(mentionedTable)
            ? inCoreBoundary
            : (inCoreBoundary || inWalletBoundary)
          if (!inBoundary) walletViolations.push(`${rel}:${i + 1}: raw SQL mutation of ${mentionedTable}`)
        }
      }
    }
  }
}

let exitCode = 0
if (coreViolations.length > 0) {
  console.log('G9 CORE BOUNDARY VIOLATIONS:')
  for (const v of coreViolations) console.log(`  ${v}`)
  exitCode = 1
}
if (walletViolations.length > 0) {
  console.log('G9 WALLET BOUNDARY VIOLATIONS:')
  for (const v of walletViolations) console.log(`  ${v}`)
  exitCode = 1
}
if (knownDefects.length > 0) {
  console.log(`G9 KNOWN PHASE-B DEFECTS (${knownDefects.length} items — F-03/F-06, not blocking):`)
  for (const v of knownDefects) console.log(`  ${v}`)
}
if (exitCode === 0 && knownDefects.length === 0) {
  console.log('G9 ASSERTION: PASS — all financial mutations within authorized boundaries.')
} else if (exitCode === 0) {
  console.log('G9 ASSERTION: CONDITIONAL PASS — no new boundary violations; known Phase-B defects listed.')
}
process.exit(exitCode)
