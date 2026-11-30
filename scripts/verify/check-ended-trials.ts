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
    // Strip surrounding quotes that Next.js env files allow
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (k) process.env[k] = v;
  }
});

const prisma = new PrismaClient();

async function main() {
  const now = new Date();

  // 1. Providers whose trial has ended but no ACTIVE subscription
  const providers = await (prisma as any).provider.findMany({
    where: {
      trialEndsAt: { lt: now },
      subscriptionStatus: { in: ['TRIAL', 'EXPIRED', 'CANCELLED'] }
    },
    select: {
      id: true,
      name: true,
      subscriptionTier: true,
      subscriptionStatus: true,
      trialEndsAt: true,
      user: { select: { email: true } },
      subscriptions: {
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: {
          id: true,
          tier: true,
          status: true,
          trialEndsAt: true,
          currentPeriodEnd: true,
          stripeSubscriptionId: true,
          createdAt: true
        }
      }
    },
    orderBy: { trialEndsAt: 'desc' },
    take: 10
  });

  console.log('\n━━━ Providers: trial ended, not yet ACTIVE ━━━');
  console.log('Count:', providers.length);

  for (const p of providers as any[]) {
    const daysAgo = Math.floor((now.getTime() - new Date(p.trialEndsAt).getTime()) / 86400000);
    console.log('');
    console.log('  Name:   ', p.name);
    console.log('  Email:  ', p.user?.email ?? '(none)');
    console.log('  ID:     ', p.id);
    console.log('  Status: ', p.subscriptionStatus, '| Tier:', p.subscriptionTier);
    console.log('  Trial ended:', p.trialEndsAt?.toISOString().split('T')[0], `(${daysAgo}d ago)`);
    if (p.subscriptions.length === 0) {
      console.log('  Subscriptions: none');
    }
    for (const s of p.subscriptions) {
      console.log(`  Sub: ${s.tier} ${s.status} created=${s.createdAt?.toISOString().split('T')[0]} stripe=${s.stripeSubscriptionId ?? 'none'}`);
    }
  }

  // 2. SUB-01 check: does hasUsedTrial return true for each?
  console.log('\n━━━ SUB-01 trial-used check for each provider ━━━');
  for (const p of providers as any[]) {
    const completedSubs = p.subscriptions.filter((s: any) =>
      ['ACTIVE', 'CANCELLED', 'PAST_DUE'].includes(s.status)
    );
    const accountAgeDays = Math.floor((now.getTime() - new Date(p.trialEndsAt).getTime()) / 86400000);
    const isOldAccount = accountAgeDays > 15;
    const hasUsedTrial = completedSubs.length > 0 || isOldAccount;
    console.log(`  ${p.name}: hasUsedTrial=${hasUsedTrial} (completedSubs=${completedSubs.length}, isOldAccount=${isOldAccount})`);
  }

  // 3. Summary: any still in raw EXPIRED state?
  const expiredCount = await (prisma as any).subscription.count({ where: { status: 'EXPIRED' } });
  console.log('\n━━━ Remaining EXPIRED subscriptions in DB ━━━');
  console.log('  Count:', expiredCount, expiredCount === 0 ? '✅ clean' : '⚠️  still present');
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
