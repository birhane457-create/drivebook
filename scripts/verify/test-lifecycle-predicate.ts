/**
 * P0 remediation tests: the shared CURRENT_SUBSCRIPTION_STATUSES definition.
 *
 * Invokes processSubscriptionEvent directly with synthetic Stripe events
 * against scratch providers. Covers the reviewer's required cases:
 *   1. Resubscription with ONE EXPIRED history row      → must succeed via create path
 *   2. Resubscription with MULTIPLE history rows        → must succeed, no row overwritten
 *   3. First webhook BEFORE checkout completion          → TRIAL row must be attachable
 *   4. True duplicate (different live Stripe ID)        → must be rejected
 *   5. No historical row is ever modified
 *
 * Runs against the real DB (scratch data, fully cleaned up).
 * The root prisma client is passed as `tx` — single-threaded, so FOR UPDATE
 * lock semantics are irrelevant to the logic under test.
 */
import { PrismaClient } from '@prisma/client';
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

// Loaded inside main() so env is populated first; tsx resolves the @/ aliases
let processSubscriptionEvent: any;

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
}

function syntheticEvent(subId: string, customerId: string, status: string, tier: string, created = Math.floor(Date.now() / 1000)) {
  return {
    id: `evt_test_${subId}`,
    type: 'customer.subscription.created',
    created,
    data: {
      object: {
        id: subId,
        object: 'subscription',
        customer: customerId,
        status,
        metadata: { tier },
        current_period_start: created,
        current_period_end: created + 30 * 24 * 3600,
        items: {
          data: [{
            price: {
              id: 'price_test_x',
              unit_amount: 2900,
              recurring: { interval: 'month' },
            },
            current_period_start: created,
            current_period_end: created + 30 * 24 * 3600,
          }],
        },
      },
    },
  } as any;
}

async function makeScratchProvider(label: string, customer: string) {
  const user = await prisma.user.create({
    data: {
      email: `lifecycle-test-${Date.now()}-${label}@example.com`,
      name: `Lifecycle Test ${label}`,
      role: 'PROVIDER',
      emailVerified: true,
    },
  });
  const provider = await (prisma as any).provider.create({
    data: {
      user: { connect: { id: user.id } },
      name: `Lifecycle Test ${label}`,
      phone: '+61400000000',
      hourlyRate: 60,
      subscriptionTier: 'BASIC',
      subscriptionStatus: 'EXPIRED',
      stripeCustomerId: customer,
    },
  });
  return { user, provider };
}

async function cleanup(providerIds: string[], userIds: string[]) {
  for (const pid of providerIds) {
    await (prisma as any).subscription.deleteMany({ where: { providerId: pid } });
    await (prisma as any).provider.delete({ where: { id: pid } });
  }
  for (const uid of userIds) {
    await prisma.user.delete({ where: { id: uid } });
  }
}

async function main() {
  const created: { p: string[]; u: string[] } = { p: [], u: [] };

  try {
    ({ processSubscriptionEvent } = await import('../../lib/services/subscription-lifecycle'));

    console.log('\n━━━ Scenario 1: resubscription with ONE EXPIRED history row ━━━\n');
    const s1 = await makeScratchProvider('s1', 'cus_test_s1');
    created.p.push(s1.provider.id); created.u.push(s1.user.id);

    const expiredRow = await (prisma as any).subscription.create({
      data: {
        providerId: s1.provider.id,
        tier: 'BASIC', status: 'EXPIRED',
        monthlyAmount: 0, billingCycle: 'monthly',
        currentPeriodStart: new Date(Date.now() - 40 * 24 * 3600 * 1000),
        currentPeriodEnd: new Date(Date.now() - 20 * 24 * 3600 * 1000),
      },
    });

    const r1 = await processSubscriptionEvent(prisma as any, syntheticEvent('sub_NEW_1', 'cus_test_s1', 'active', 'BASIC'), 'cus_test_s1');

    check('event allowed', r1.allowed === true, `reason=${r1.reason}`);
    const rows1 = await (prisma as any).subscription.findMany({ where: { providerId: s1.provider.id } });
    check('new ACTIVE row created', rows1.some((r: any) => r.status === 'ACTIVE' && r.stripeSubscriptionId === 'sub_NEW_1'));
    check('EXPIRED history row untouched',
      rows1.find((r: any) => r.id === expiredRow.id)?.status === 'EXPIRED' &&
      rows1.find((r: any) => r.id === expiredRow.id)?.stripeSubscriptionId === null);
    const p1 = await (prisma as any).provider.findUnique({ where: { id: s1.provider.id } });
    check('provider synced to ACTIVE/BASIC', p1.subscriptionStatus === 'ACTIVE' && p1.subscriptionTier === 'BASIC',
      `got ${p1.subscriptionStatus}/${p1.subscriptionTier}`);

    console.log('\n━━━ Scenario 2: resubscription with MULTIPLE history rows ━━━\n');
    const s2 = await makeScratchProvider('s2', 'cus_test_s2');
    created.p.push(s2.provider.id); created.u.push(s2.user.id);

    const h1 = await (prisma as any).subscription.create({
      data: {
        providerId: s2.provider.id, tier: 'BASIC', status: 'EXPIRED',
        monthlyAmount: 0, billingCycle: 'monthly',
        currentPeriodStart: new Date(Date.now() - 80 * 24 * 3600 * 1000),
        currentPeriodEnd: new Date(Date.now() - 60 * 24 * 3600 * 1000),
      },
    });
    const h2 = await (prisma as any).subscription.create({
      data: {
        providerId: s2.provider.id, tier: 'PRO', status: 'EXPIRED',
        monthlyAmount: 0, billingCycle: 'monthly',
        currentPeriodStart: new Date(Date.now() - 40 * 24 * 3600 * 1000),
        currentPeriodEnd: new Date(Date.now() - 20 * 24 * 3600 * 1000),
      },
    });

    const r2 = await processSubscriptionEvent(prisma as any, syntheticEvent('sub_NEW_2', 'cus_test_s2', 'active', 'BASIC'), 'cus_test_s2');

    check('event allowed', r2.allowed === true, `reason=${r2.reason}`);
    const rows2 = await (prisma as any).subscription.findMany({ where: { providerId: s2.provider.id } });
    check('new ACTIVE row created', rows2.some((r: any) => r.status === 'ACTIVE' && r.stripeSubscriptionId === 'sub_NEW_2'));
    check('NO history row received the Stripe ID (no updateMany-style overwrite)',
      rows2.filter((r: any) => r.stripeSubscriptionId === 'sub_NEW_2').length === 1);
    check('both history rows still EXPIRED, unlinked',
      h1 && h2 && rows2.find((r: any) => r.id === h1.id)?.status === 'EXPIRED' &&
      rows2.find((r: any) => r.id === h2.id)?.status === 'EXPIRED' &&
      rows2.find((r: any) => r.id === h1.id)?.stripeSubscriptionId === null &&
      rows2.find((r: any) => r.id === h2.id)?.stripeSubscriptionId === null);

    console.log('\n━━━ Scenario 3: FIRST webhook arrives BEFORE checkout completion ━━━\n');
    const s3 = await makeScratchProvider('s3', 'cus_test_s3');
    created.p.push(s3.provider.id); created.u.push(s3.user.id);

    // Trial row, no Stripe ID — checkout.session.completed has NOT claimed it yet
    const trialRow = await (prisma as any).subscription.create({
      data: {
        providerId: s3.provider.id, tier: 'BASIC', status: 'TRIAL',
        monthlyAmount: 0, billingCycle: 'monthly',
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 14 * 24 * 3600 * 1000),
        trialEndsAt: new Date(Date.now() + 14 * 24 * 3600 * 1000),
        stripeSubscriptionId: null,
      },
    });

    const r3 = await processSubscriptionEvent(prisma as any, syntheticEvent('sub_FIRST', 'cus_test_s3', 'active', 'BASIC'), 'cus_test_s3');

    check('first event ALLOWED (trial row attachable)', r3.allowed === true, `reason=${r3.reason}`);
    const t3 = await (prisma as any).subscription.findUnique({ where: { id: trialRow.id } });
    check('TRIAL row updated, Stripe ID attached',
      t3.status === 'ACTIVE' && t3.stripeSubscriptionId === 'sub_FIRST',
      `got ${t3.status}/${t3.stripeSubscriptionId}`);
    check('no second row created (attachment, not create)',
      (await (prisma as any).subscription.count({ where: { providerId: s3.provider.id } })) === 1);
    const p3 = await (prisma as any).provider.findUnique({ where: { id: s3.provider.id } });
    check('provider synced to ACTIVE', p3.subscriptionStatus === 'ACTIVE');

    console.log('\n━━━ Scenario 4: TRUE duplicate (different live Stripe ID) ━━━\n');
    const s4 = await makeScratchProvider('s4', 'cus_test_s4');
    created.p.push(s4.provider.id); created.u.push(s4.user.id);

    await (prisma as any).subscription.create({
      data: {
        providerId: s4.provider.id, tier: 'BASIC', status: 'ACTIVE',
        monthlyAmount: 29, billingCycle: 'monthly',
        stripeSubscriptionId: 'sub_LIVE_A',
        stripeCustomerId: 'cus_test_s4',
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 30 * 24 * 3600 * 1000),
      },
    });
    await (prisma as any).provider.update({
      where: { id: s4.provider.id },
      data: { subscriptionStatus: 'ACTIVE', subscriptionTier: 'BASIC' },
    });

    const r4 = await processSubscriptionEvent(prisma as any, syntheticEvent('sub_DUP_B', 'cus_test_s4', 'active', 'PRO'), 'cus_test_s4');

    check('duplicate REJECTED', r4.allowed === false, `reason=${r4.reason}`);
    check('rejection reason is the duplicate invariant',
      r4.reason === 'one-current-subscription-invariant-new-stripe-id-rejected', r4.reason);
    const rows4 = await (prisma as any).subscription.findMany({ where: { providerId: s4.provider.id } });
    check('legitimate subscription untouched',
      rows4.length === 1 && rows4[0].stripeSubscriptionId === 'sub_LIVE_A' && rows4[0].tier === 'BASIC');
    const p4 = await (prisma as any).provider.findUnique({ where: { id: s4.provider.id } });
    check('provider still ACTIVE/BASIC', p4.subscriptionStatus === 'ACTIVE' && p4.subscriptionTier === 'BASIC');

    console.log('\n━━━ Summary ━━━');
    console.log(`  ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await cleanup(created.p, created.u);
    await prisma.$disconnect();
  }
}

main().catch(async (e) => {
  console.error('Fatal:', e);
  await prisma.$disconnect();
  process.exit(1);
});
