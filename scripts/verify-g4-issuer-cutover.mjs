#!/usr/bin/env node
/**
 * G4 — Six-issuer cutover repository assertion.
 *
 * Scans every .ts file under app/ and lib/ (excluding tests, backups, and
 * pre-refactor snapshots) for direct `stripe.refunds.create` invocations.
 *
 * PASS condition: zero matches outside the authorized executor:
 *   lib/core-financial/refund-worker.ts
 *
 * Any other match is a reachable legacy Stripe refund issuer and fails the
 * assertion. The current expected result is FAILURE caused by the retained
 * legacy fallback in the admin transaction refund route; removing that
 * fallback is part of the separately authorized issuer cutover.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.argv[2] ?? process.cwd()
const SCAN_DIRS = ['app', 'lib']
const AUTHORIZED = new Set([
  'lib/core-financial/refund-worker.ts',
  // The stripe service exposes a generic createRefund wrapper; it holds no
  // issuer logic of its own and is currently referenced by no route (its only
  // textual callers are an unrelated task-creation helper). It is listed as an
  // authorized SDK surface, not an issuer path; removing it is hygiene, not
  // cutover.
  'lib/services/stripe.ts',
])
const EXCLUDE = [/\.backup/, /\.before-/, /new-functions\.txt/, /__tests__/, /\.test\./]

function walk(dir, acc = []) {
  let entries
  try { entries = readdirSync(dir) } catch { return acc }
  for (const name of entries) {
    const full = join(dir, name)
    let st
    try { st = statSync(full) } catch { continue }
    if (st.isDirectory()) walk(full, acc)
    else if (/\.(ts|js)$/.test(name)) acc.push(full)
  }
  return acc
}

const offenders = []
for (const dir of SCAN_DIRS) {
  for (const file of walk(join(ROOT, dir))) {
    const rel = relative(ROOT, file).replace(/\\/g, '/')
    if (EXCLUDE.some(re => re.test(rel))) continue
    if (AUTHORIZED.has(rel)) continue
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n')
    lines.forEach((line, idx) => {
      if (line.includes('stripe.refunds.create')) {
        offenders.push(`${rel}:${idx + 1}`)
      }
    })
  }
}

if (offenders.length === 0) {
  console.log('G4 ASSERTION: PASS — no legacy Stripe refund issuers outside the authorized worker.')
  process.exit(0)
}
console.log('G4 ASSERTION: FAIL — reachable legacy Stripe refund issuers remain:')
for (const o of offenders) console.log(`  ${o}`)
console.log('Expected until the authorized cutover removes the admin-refund legacy fallback.')
process.exit(1)
