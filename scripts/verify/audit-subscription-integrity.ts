/**
 * Audit: subscription status vs actual payment evidence.
 * Identifies providers whose status says ACTIVE but have no paid Stripe subscription.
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

async function main() {
  const now = new Date();

  // 1. ACTIVE on Provider but no active Subscription row with a Stripe ID
  const activeNoStripe = await (prisma as any).provider.findMany({
    where: {
      subscriptionStatus: 'ACTIVE',
    },
    select: {
      id: true, name: true, subscriptionTier: true, subscriptionStatus: true,
      stripeCustomerId: true, stripeSubscriptionId: true,
      approvalStatus: true, isActive: true,
      user: { select: { email: true } },
      subscriptions: {
        orderBy: { createdAt: 'desc' },
        take: 2,
        select: { id: true, tier: true, status: true, stripeSubscriptionId: true, createdAt: true }
      }
    }
  });

  const suspicious = activeNoStripe.filter((p: any) => {
    const hasPaidSub = p.subscriptions.some((s: any) =>
      s.status === 'ACTIVE' && s.stripeSubscriptionId
    );
    return !hasPaidSub;
  });

  console.log('\n━━━ ACTIVE providers with no paid Stripe subscription row ━━━');
  console.log(`Total ACTIVE providers: ${activeNoStripe.length}`);
  console.log(`Suspicious (ACTIVE but no paid sub row): ${suspicious.length}\n`);

  for (const p of suspicious) {
    console.log(`  ${p.name} (${p.user?.email})`);
    console.log(`    Provider: ${p.subscriptionStatus}/${p.subscriptionTier}  approved=${p.approvalStatus}  stripeCustomer=${p.stripeCustomerId ?? 'none'}`);
    for (const s of p.subscriptions) {
      console.log(`    Sub: ${s.tier}/${s.status}  stripe=${s.stripeSubscriptionId ?? 'none'}  created=${s.createdAt?.toISOString().split('T')[0]}`);
    }
  }

  // 2. TRIAL providers — healthy baseline count
  const trialCount = await (prisma as any).provider.count({ where: { subscriptionStatus: 'TRIAL' } });
  const trialExpiredCount = await (prisma as any).provider.count({
    where: { subscriptionStatus: 'TRIAL', trialEndsAt: { lt: now } }
  });
  const expiredCount = await (prisma as any).provider.count({ where: { subscriptionStatus: 'EXPIRED' } });
  const cancelledCount = await (prisma as any).provider.count({ where: { subscriptionStatus: 'CANCELLED' } });

  console.log('\n━━━ Provider subscriptionStatus counts ━━━');
  console.log(`  ACTIVE:    ${activeNoStripe.length}`);
  console.log(`  TRIAL:     ${trialCount}  (${trialExpiredCount} with expired trial date)`);
  console.log(`  EXPIRED:   ${expiredCount}`);
  console.log(`  CANCELLED: ${cancelledCount}`);

  // 3. Pending approval, no subscription row at all
  const pendingNoSub = await (prisma as any).provider.findMany({
    where: {
      approvalStatus: 'PENDING',
      subscriptionStatus: { in: ['CANCELLED', 'EXPIRED'] }
    },
    select: {
      id: true, name: true, subscriptionStatus: true, approvalStatus: true,
      user: { select: { email: true } },
      _count: { select: { subscriptions: true } }
    }
  });

  console.log(`\n━━━ PENDING approval with CANCELLED/EXPIRED status ━━━`);
  console.log(`Count: ${pendingNoSub.length}`);
  for (const p of pendingNoSub.slice(0, 5) as any[]) {
    console.log(`  ${p.name} (${p.user?.email})  status=${p.subscriptionStatus}  subs=${p._count.subscriptions}`);
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
