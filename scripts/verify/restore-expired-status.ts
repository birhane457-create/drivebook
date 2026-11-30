/**
 * Restore correct EXPIRED status for providers whose trial ended without payment.
 *
 * The Nov 17 recovery SQL incorrectly set Subscription.status = 'CANCELLED' for
 * these providers. 'CANCELLED' implies the user chose to cancel. The correct
 * status is 'EXPIRED' — their trial ran out, they never paid, they never cancelled.
 *
 * Criteria for a provider to be restored to EXPIRED:
 *   - Provider.subscriptionStatus = 'CANCELLED'
 *   - Their only subscription row is CANCELLED with no Stripe ID (no payment ever made)
 *   - They are not PENDING approval with an active trial elsewhere
 *
 * Providers with a live Stripe subscription are NOT touched.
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
  console.log('\n━━━ Restore EXPIRED status for lapsed-trial providers ━━━\n');

  // Find all providers currently showing CANCELLED
  const cancelledProviders = await (prisma as any).provider.findMany({
    where: { subscriptionStatus: 'CANCELLED' },
    select: {
      id: true,
      name: true,
      subscriptionStatus: true,
      trialEndsAt: true,
      user: { select: { email: true } },
      subscriptions: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          status: true,
          stripeSubscriptionId: true,
          cancelledAt: true,
        }
      }
    }
  });

  console.log(`CANCELLED providers found: ${cancelledProviders.length}`);

  // Filter: only providers whose trial expired without payment
  // These have ALL subscription rows as CANCELLED with no Stripe ID
  // and their trial end date is in the past
  const toRestore = (cancelledProviders as any[]).filter(p => {
    const hasAnyStripeId = p.subscriptions.some((s: any) => s.stripeSubscriptionId);
    const hasAnyActiveSub = p.subscriptions.some((s: any) =>
      ['ACTIVE', 'TRIAL', 'PAST_DUE'].includes(s.status)
    );
    const trialExpired = p.trialEndsAt && new Date(p.trialEndsAt) < new Date();

    // Restore to EXPIRED if: no Stripe payment ever, no active sub, trial is past
    return !hasAnyStripeId && !hasAnyActiveSub && trialExpired;
  });

  const toLeave = (cancelledProviders as any[]).filter(p => !toRestore.includes(p));

  console.log(`  → Will restore to EXPIRED: ${toRestore.length}`);
  console.log(`  → Will leave as CANCELLED: ${toLeave.length}`);

  if (toLeave.length > 0) {
    console.log('\n  Leaving as CANCELLED (have Stripe payment or no expired trial):');
    for (const p of toLeave) {
      const s = p.subscriptions[0];
      console.log(`    ${p.name} (${p.user?.email}): sub=${s?.status ?? 'none'} stripe=${s?.stripeSubscriptionId ?? 'none'}`);
    }
  }

  if (toRestore.length === 0) {
    console.log('\n✅ Nothing to restore.');
    return;
  }

  console.log('\n  Restoring:');
  for (const p of toRestore) {
    // Update Provider row
    await (prisma as any).provider.update({
      where: { id: p.id },
      data: { subscriptionStatus: 'EXPIRED' }
    });

    // Update all CANCELLED subscription rows that have no Stripe ID back to EXPIRED
    await (prisma as any).subscription.updateMany({
      where: {
        providerId: p.id,
        status: 'CANCELLED',
        stripeSubscriptionId: null,
      },
      data: { status: 'EXPIRED' }
    });

    console.log(`  ✅ ${p.name} (${p.user?.email}): CANCELLED → EXPIRED`);
  }

  // Final counts
  const counts = await Promise.all([
    (prisma as any).provider.count({ where: { subscriptionStatus: 'ACTIVE' } }),
    (prisma as any).provider.count({ where: { subscriptionStatus: 'TRIAL' } }),
    (prisma as any).provider.count({ where: { subscriptionStatus: 'EXPIRED' } }),
    (prisma as any).provider.count({ where: { subscriptionStatus: 'CANCELLED' } }),
  ]);

  console.log('\n━━━ Final Provider.subscriptionStatus counts ━━━');
  console.log(`  ACTIVE:    ${counts[0]}`);
  console.log(`  TRIAL:     ${counts[1]}`);
  console.log(`  EXPIRED:   ${counts[2]}`);
  console.log(`  CANCELLED: ${counts[3]}`);
  console.log('\n  EXPIRED = trial ran out, never paid (correct)');
  console.log('  CANCELLED = user or admin explicitly cancelled a paid subscription (correct)');
}

main().catch(console.error).finally(() => prisma.$disconnect());
