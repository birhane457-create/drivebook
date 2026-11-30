/**
 * Check whether Provider.subscriptionStatus is in sync with
 * the most recent Subscription row for each provider.
 * READ-ONLY — no mutations.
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
  // Count Provider rows still showing EXPIRED
  const expiredProviderCount = await (prisma as any).provider.count({
    where: { subscriptionStatus: 'EXPIRED' }
  });

  const cancelledProviderCount = await (prisma as any).provider.count({
    where: { subscriptionStatus: 'CANCELLED' }
  });

  console.log('\n━━━ Provider.subscriptionStatus counts ━━━');
  console.log(`  EXPIRED:   ${expiredProviderCount}  ${expiredProviderCount > 0 ? '⚠️  Provider row not synced with recovery SQL' : '✅'}`);
  console.log(`  CANCELLED: ${cancelledProviderCount}`);

  if (expiredProviderCount === 0) {
    console.log('\n✅ All Provider rows already synced — no action needed.\n');
    return;
  }

  // Show which Provider rows are still EXPIRED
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
        select: { status: true, tier: true, createdAt: true }
      }
    }
  });

  console.log('\n━━━ Provider rows with EXPIRED status (need sync) ━━━');
  for (const p of expiredProviders as any[]) {
    const latestSub = p.subscriptions[0];
    console.log(`  ${p.name} (${p.user?.email})`);
    console.log(`    Provider status: ${p.subscriptionStatus} | Latest sub: ${latestSub?.status ?? 'none'}`);
    console.log(`    ID: ${p.id}`);
  }

  console.log(`\n⚠️  ACTION NEEDED: ${expiredProviderCount} Provider rows need subscriptionStatus updated from EXPIRED → CANCELLED`);
  console.log('  Run: scripts/verify/fix-provider-status-sync.ts');
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
