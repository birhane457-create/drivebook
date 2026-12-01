/**
 * One-time backfill: sync Business.subscriptionTier with the linked
 * Provider's current tier.
 *
 * Business records were created at various points with the tier the
 * provider had AT CREATION TIME. Nothing kept them in sync, so a provider
 * who upgraded after their Business record was created has a stale
 * Business tier — which gates entitlement UI (Business Setup custom
 * domain "Studio+ required") incorrectly.
 *
 * A lifecycle sync has been added (subscription-lifecycle.ts update and
 * create paths, admin override route) so this backfill is one-time.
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
  const businesses = await (prisma as any).business.findMany({
    select: {
      id: true, name: true, subscriptionTier: true,
      providers: { select: { id: true, name: true, subscriptionTier: true } },
    },
  });

  console.log(`\n━━━ Business tier sync — ${businesses.length} business record(s) ━━━\n`);

  let updated = 0, skipped = 0, orphans = 0;

  for (const biz of businesses as any[]) {
    if (!biz.providers || biz.providers.length === 0) {
      orphans++;
      console.log(`  ⚪ ${biz.name} — no linked providers, skipping`);
      continue;
    }

    // Use the highest-tier linked provider (a business's entitlement follows its owner)
    const tierRank: Record<string, number> = { BASIC: 0, PRO: 1, STUDIO: 2, PREMIUM: 3 };
    let highestTier = 'BASIC';
    for (const p of biz.providers) {
      if ((tierRank[p.subscriptionTier] ?? 0) > (tierRank[highestTier] ?? 0)) {
        highestTier = p.subscriptionTier;
      }
    }

    if (biz.subscriptionTier === highestTier) {
      skipped++;
      console.log(`  ✅ ${biz.name} — already ${highestTier}`);
    } else {
      await (prisma as any).business.update({
        where: { id: biz.id },
        data: { subscriptionTier: highestTier },
      });
      updated++;
      console.log(`  🔧 ${biz.name}: ${biz.subscriptionTier} → ${highestTier}`);
    }
  }

  console.log(`\n━━━ Result: ${updated} updated, ${skipped} already in sync, ${orphans} orphans ━━━`);
}

main().catch(console.error).finally(() => prisma.$disconnect());
