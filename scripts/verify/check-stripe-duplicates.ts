/**
 * Read-only: list ALL Stripe subscriptions for every customer in the DB.
 * Shows if a provider has been charged multiple times.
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
  // Get all providers with a Stripe customer ID
  const providers = await (prisma as any).provider.findMany({
    where: { stripeCustomerId: { not: null } },
    select: {
      id: true, name: true, stripeCustomerId: true,
      subscriptionStatus: true, subscriptionTier: true,
      user: { select: { email: true } },
      subscriptions: {
        select: { id: true, status: true, tier: true, stripeSubscriptionId: true }
      }
    }
  });

  console.log(`\n━━━ Stripe subscription audit for ${providers.length} providers ━━━\n`);

  let duplicatesFound = false;

  for (const p of providers as any[]) {
    // List ALL subscriptions for this customer in Stripe (all statuses)
    const stripeSubs = await stripe.subscriptions.list({
      customer: p.stripeCustomerId,
      limit: 10,
      // no status filter — get everything
    });

    const allStatuses = ['active', 'past_due', 'trialing', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid'];
    let allSubs: Stripe.Subscription[] = [];

    // Fetch each status separately since list() without status filter returns only active+trialing
    for (const status of allStatuses) {
      const res = await stripe.subscriptions.list({
        customer: p.stripeCustomerId,
        status: status as any,
        limit: 10,
      });
      allSubs.push(...res.data);
    }

    // Deduplicate by ID
    const seen = new Set<string>();
    const uniqueSubs = allSubs.filter(s => { if (seen.has(s.id)) return false; seen.add(s.id); return true; });

    const activeSubs = uniqueSubs.filter(s => ['active', 'past_due', 'trialing'].includes(s.status));
    const isDuplicate = activeSubs.length > 1;
    if (isDuplicate) duplicatesFound = true;

    const icon = isDuplicate ? '❌ DUPLICATE' : activeSubs.length === 1 ? '✅' : '○';

    console.log(`${icon}  ${p.name} (${p.user?.email})`);
    console.log(`     DB: ${p.subscriptionStatus}/${p.subscriptionTier}  customer=${p.stripeCustomerId}`);

    for (const s of uniqueSubs) {
      const amount = (s.items.data[0]?.plan?.amount ?? 0) / 100;
      const interval = s.items.data[0]?.plan?.interval ?? '?';
      const periodEnd = new Date((s as any).current_period_end * 1000).toISOString().split('T')[0];
      console.log(`     Stripe: ${s.id}  status=${s.status}  $${amount}/${interval}  ends=${periodEnd}`);
    }

    // Also check DB subscription rows
    if (p.subscriptions.length > 1) {
      console.log(`     ⚠️  ${p.subscriptions.length} DB subscription rows:`);
      for (const r of p.subscriptions) {
        console.log(`       DB row: ${r.tier}/${r.status}  stripe=${r.stripeSubscriptionId ?? 'none'}`);
      }
    }

    console.log('');
  }

  if (duplicatesFound) {
    console.log('❌ DUPLICATES FOUND — provider is being charged twice. Cancel the duplicate in Stripe immediately.');
  } else {
    console.log('✅ No duplicate active subscriptions found.');
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
