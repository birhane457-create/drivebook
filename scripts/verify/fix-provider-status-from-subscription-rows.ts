/**
 * One-time fix: sync Provider.subscriptionStatus to match the actual
 * Subscription row status.
 *
 * The Nov 17 recovery SQL updated Subscription.status (EXPIRED → CANCELLED)
 * but never updated Provider.subscriptionStatus. This script closes that gap.
 *
 * Rule applied:
 *   If a provider's Provider.subscriptionStatus = 'EXPIRED'
 *   AND their most recent Subscription row = 'CANCELLED' with no Stripe ID
 *   → set Provider.subscriptionStatus = 'CANCELLED'
 *
 * Safe: only touches providers with no active/paid subscription.
 * Idempotent: re-running has no effect.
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
  console.log('\n━━━ Sync Provider.subscriptionStatus from Subscription rows ━━━\n');

  // Find all providers where Provider says EXPIRED
  // but their subscription row(s) are all CANCELLED with no Stripe ID
  const expiredProviders = await (prisma as any).provider.findMany({
    where: { subscriptionStatus: 'EXPIRED' },
    select: {
      id: true,
      name: true,
      subscriptionStatus: true,
      subscriptionTier: true,
      user: { select: { email: true } },
      subscriptions: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { id: true, status: true, stripeSubscriptionId: true }
      }
    }
  });

  console.log(`EXPIRED providers found: ${expiredProviders.length}`);

  const toFix = (expiredProviders as any[]).filter(p => {
    const latestSub = p.subscriptions[0];
    // Only fix if latest sub is CANCELLED with no Stripe ID (recovery SQL artifact)
    return latestSub?.status === 'CANCELLED' && !latestSub?.stripeSubscriptionId;
  });

  const toLeave = (expiredProviders as any[]).filter(p => !toFix.includes(p));

  console.log(`  → Will update to CANCELLED: ${toFix.length}`);
  console.log(`  → Will leave unchanged:     ${toLeave.length}`);

  if (toLeave.length > 0) {
    console.log('\n  Leaving unchanged (have Stripe sub or different state):');
    for (const p of toLeave) {
      const s = p.subscriptions[0];
      console.log(`    ${p.name}: sub=${s?.status ?? 'none'} stripe=${s?.stripeSubscriptionId ?? 'none'}`);
    }
  }

  if (toFix.length === 0) {
    console.log('\n✅ Nothing to fix — all EXPIRED providers are already consistent.');
    return;
  }

  console.log('\n  Updating:');
  for (const p of toFix) {
    await (prisma as any).provider.update({
      where: { id: p.id },
      data: { subscriptionStatus: 'CANCELLED' }
    });
    console.log(`  ✅ ${p.name} (${p.user?.email}): EXPIRED → CANCELLED`);
  }

  // Final verification
  const stillExpired = await (prisma as any).provider.count({ where: { subscriptionStatus: 'EXPIRED' } });
  const nowCancelled = await (prisma as any).provider.count({ where: { subscriptionStatus: 'CANCELLED' } });

  console.log(`\n━━━ Final counts ━━━`);
  console.log(`  EXPIRED:   ${stillExpired}  ${stillExpired === 0 ? '✅' : '⚠️  check the remaining ones'}`);
  console.log(`  CANCELLED: ${nowCancelled}`);
}

main().catch(console.error).finally(() => prisma.$disconnect());
