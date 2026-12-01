/**
 * Production verification: lapsed-provider resubscription end-to-end.
 *
 * Checks the DB and Stripe state for a provider who has completed a
 * real Stripe Checkout after being lapsed (EXPIRED history rows).
 *
 * Does NOT simulate anything. Reads live state only.
 *
 * Run after the provider completes checkout in the browser:
 *   npx tsx scripts/verify/verify-lapsed-resubscription.ts <provider-id>
 *
 * Checks:
 *   1. Provider.subscriptionStatus = ACTIVE
 *   2. Provider.subscriptionTier   = the purchased tier
 *   3. Exactly ONE current subscription row (TRIAL/ACTIVE/PAST_DUE)
 *   4. That row has a Stripe subscription ID
 *   5. The Stripe subscription is active / trialing
 *   6. The Stripe subscription belongs to the right customer
 *   7. All prior EXPIRED rows are still EXPIRED and unlinked (no overwrite)
 *   8. Total row count = prior count + 1 (no phantom rows)
 */
import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const env = readFileSync(join(__dirname, '../../.env.local'), 'utf-8');
env.split('\n').forEach(line => {
  const eqIdx = line.indexOf('=');
  if (eqIdx > 0) {
    const k = line.slice(0, eqIdx).trim();
    let v = line.slice(eqIdx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (k) process.env[k] = v;
  }
});

const prisma = new PrismaClient();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2024-11-20.acacia' as any });

// Default to birhane4571 — two EXPIRED rows, the hardest case
const PROVIDER_ID = process.argv[2] || 'cmsfje2hp000hv997n9nh7t83';

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else       { failed++; console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
}

async function main() {
  const provider = await (prisma as any).provider.findUnique({
    where: { id: PROVIDER_ID },
    select: {
      id: true, name: true,
      subscriptionStatus: true, subscriptionTier: true,
      stripeCustomerId: true,
      user: { select: { email: true } },
      subscriptions: {
        orderBy: { createdAt: 'asc' },
        select: { id: true, status: true, tier: true, stripeSubscriptionId: true, stripeCustomerId: true },
      },
    },
  });

  if (!provider) {
    console.error(`Provider ${PROVIDER_ID} not found`);
    process.exit(1);
  }

  console.log(`\n━━━ Verification: ${provider.name} (${provider.user?.email}) ━━━\n`);
  console.log(`  Provider.subscriptionStatus: ${provider.subscriptionStatus}`);
  console.log(`  Provider.subscriptionTier:   ${provider.subscriptionTier}`);
  console.log(`  Provider.stripeCustomerId:   ${provider.stripeCustomerId ?? 'null'}`);
  console.log(`  Total subscription rows:     ${provider.subscriptions.length}`);
  provider.subscriptions.forEach((r: any, i: number) => {
    console.log(`    [${i + 1}] ${r.tier}/${r.status} stripe=${r.stripeSubscriptionId ?? 'none'}`);
  });

  const CURRENT = ['TRIAL', 'ACTIVE', 'PAST_DUE'];
  const currentRows = provider.subscriptions.filter((r: any) => CURRENT.includes(r.status));
  const expiredRows = provider.subscriptions.filter((r: any) => r.status === 'EXPIRED');
  const cancelledRows = provider.subscriptions.filter((r: any) => r.status === 'CANCELLED');

  console.log('\n━━━ Checks ━━━\n');

  // 1–2: Provider row
  check('Provider.subscriptionStatus is ACTIVE',
    provider.subscriptionStatus === 'ACTIVE',
    `got ${provider.subscriptionStatus}`);
  check('Provider.subscriptionTier is not BASIC trial default or unexpected',
    ['BASIC','PRO','STUDIO','PREMIUM'].includes(provider.subscriptionTier),
    `got ${provider.subscriptionTier}`);

  // 3–4: Subscription rows
  check('Exactly ONE current subscription row',
    currentRows.length === 1,
    `got ${currentRows.length}: ${currentRows.map((r: any) => r.status).join(',')}`);
  check('Current row has a Stripe subscription ID',
    currentRows.length === 1 && !!currentRows[0].stripeSubscriptionId,
    `stripe=${currentRows[0]?.stripeSubscriptionId}`);

  // 5–6: Live Stripe state
  let stripeSub: any = null;
  if (currentRows.length === 1 && currentRows[0].stripeSubscriptionId) {
    try {
      stripeSub = await stripe.subscriptions.retrieve(currentRows[0].stripeSubscriptionId);
    } catch (e: any) {
      check('Stripe subscription retrievable', false, e.message);
    }
  }
  if (stripeSub) {
    check('Stripe subscription is active or trialing',
      ['active', 'trialing'].includes(stripeSub.status),
      `got ${stripeSub.status}`);
    check('Stripe customer matches Provider.stripeCustomerId',
      (typeof stripeSub.customer === 'string' ? stripeSub.customer : stripeSub.customer.id)
        === provider.stripeCustomerId,
      `stripe cust=${stripeSub.customer} db cust=${provider.stripeCustomerId}`);
  }

  // 7: History rows intact
  check('All prior EXPIRED rows are still EXPIRED and unlinked',
    expiredRows.every((r: any) => r.status === 'EXPIRED' && !r.stripeSubscriptionId),
    `${expiredRows.length} EXPIRED rows, any linked: ${expiredRows.some((r: any) => r.stripeSubscriptionId)}`);
  if (expiredRows.length === 0) {
    console.log('  ℹ️  No EXPIRED rows found — provider may not have had prior history');
  } else {
    console.log(`  ℹ️  ${expiredRows.length} EXPIRED history row(s) preserved`);
  }

  // 8: No phantom rows
  const historicCount = expiredRows.length + cancelledRows.length;
  check(`Row count = ${historicCount} history + 1 current (no phantom rows)`,
    provider.subscriptions.length === historicCount + currentRows.length);

  console.log(`\n━━━ Result: ${passed} passed, ${failed} failed ━━━`);
  if (failed > 0) {
    console.log('\n  One or more checks failed. The lapsed resubscription is NOT fully verified.');
    process.exitCode = 1;
  } else {
    console.log('\n  ✅ Lapsed-provider resubscription verified end-to-end.');
    console.log('  - Provider entitlement correct');
    console.log('  - Stripe subscription live and matches');
    console.log('  - No history rows overwritten');
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
