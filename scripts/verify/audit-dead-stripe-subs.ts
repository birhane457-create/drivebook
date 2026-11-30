/**
 * Read-only audit: find providers with a stripeSubscriptionId that no longer
 * exists in Stripe. These are stale test-data records.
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

async function main() {
  // All providers with a Stripe sub ID on their row
  const providers = await (prisma as any).provider.findMany({
    where: { stripeSubscriptionId: { not: null } },
    select: {
      id: true, name: true, subscriptionStatus: true, subscriptionTier: true,
      stripeSubscriptionId: true, stripeCustomerId: true,
      user: { select: { email: true } },
    }
  });

  console.log(`\nChecking ${providers.length} providers with a Stripe subscription ID...\n`);

  const dead: any[] = [];
  const alive: any[] = [];

  for (const p of providers as any[]) {
    try {
      await stripe.subscriptions.retrieve(p.stripeSubscriptionId);
      alive.push(p);
    } catch (err: any) {
      if (err?.code === 'resource_missing' || err?.statusCode === 404) {
        dead.push({ ...p, stripeError: 'No such subscription' });
      } else {
        dead.push({ ...p, stripeError: err?.message ?? 'Unknown error' });
      }
    }
  }

  console.log(`━━━ Results ━━━`);
  console.log(`  Live in Stripe:   ${alive.length} ✅`);
  console.log(`  Dead/not found:   ${dead.length} ${dead.length > 0 ? '⚠️' : '✅'}`);

  if (dead.length > 0) {
    console.log(`\n━━━ Dead Stripe subscriptions (stale test data) ━━━`);
    for (const p of dead) {
      console.log(`  ${p.name} (${p.user?.email})`);
      console.log(`    Status: ${p.subscriptionStatus}/${p.subscriptionTier}`);
      console.log(`    Dead sub: ${p.stripeSubscriptionId}`);
      console.log(`    Error: ${p.stripeError}`);
    }
    console.log(`\n  Action: Use admin Override Tier to set correct status, then clear dead Stripe IDs.`);
  }

  if (alive.length > 0) {
    console.log(`\n━━━ Live Stripe subscriptions ━━━`);
    for (const p of alive) {
      console.log(`  ${p.name} (${p.user?.email})  ${p.subscriptionStatus}/${p.subscriptionTier}  ${p.stripeSubscriptionId}`);
    }
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
