/**
 * P0 read-only verification: for every provider holding an EXPIRED subscription
 * row, determine:
 *   - the row's Stripe linkage (stripeSubscriptionId / stripeCustomerId)
 *   - live Stripe subscriptions for that provider's customer (if any)
 *   - successful Stripe invoices for that customer (evidence of real charges)
 *
 * NO MUTATIONS. This establishes whether the restored-EXPIRED rows are
 * associated with any live billing before the lifecycle predicate is changed.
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
  const expiredRows = await (prisma as any).subscription.findMany({
    where: { status: 'EXPIRED' },
    include: {
      provider: {
        select: {
          id: true, name: true, subscriptionStatus: true,
          stripeCustomerId: true,
          user: { select: { email: true } },
        }
      }
    }
  });

  console.log(`\n━━━ EXPIRED subscription rows: ${expiredRows.length} ━━━\n`);

  for (const row of expiredRows as any[]) {
    const p = row.provider;
    console.log(`${p.name} (${p.user?.email})`);
    console.log(`  Row: id=${row.id} tier=${row.tier} stripeSub=${row.stripeSubscriptionId ?? 'NONE'} stripeCustomer=${row.stripeCustomerId ?? 'NONE'}`);
    console.log(`  Provider: status=${p.subscriptionStatus} stripeCustomer=${p.stripeCustomerId ?? 'NONE'}`);

    if (!p.stripeCustomerId) {
      console.log(`  Stripe: no customer on provider — no billing possible\n`);
      continue;
    }

    // Live subscriptions for this customer
    for (const status of ['active', 'past_due', 'trialing', 'unpaid', 'incomplete'] as const) {
      const subs = await stripe.subscriptions.list({
        customer: p.stripeCustomerId,
        status: status as any,
        limit: 10,
      });
      for (const s of subs.data) {
        console.log(`  ⚠️  LIVE Stripe sub ${s.id} status=${status} — this provider HAS a live billing relationship`);
      }
    }

    // Successful invoices (evidence of charges)
    const invoices = await stripe.invoices.list({
      customer: p.stripeCustomerId,
      status: 'paid',
      limit: 10,
    });
    if (invoices.data.length > 0) {
      for (const inv of invoices.data) {
        console.log(`  ⚠️  PAID invoice ${inv.id} amount=$${(inv.amount_paid / 100).toFixed(2)} date=${new Date(inv.created * 1000).toISOString().split('T')[0]}`);
      }
    } else {
      console.log(`  Stripe: no paid invoices, no live subs — clean lapsed account`);
    }
    console.log('');
  }

  console.log('━━━ Summary ━━━');
  console.log('  Any provider above with a LIVE Stripe sub or PAID invoice is being billed');
  console.log('  while their local row says EXPIRED — those need the predicate fix to self-heal.');
  console.log('  Providers with no Stripe customer / no invoices are pure lapsed-trial history.');
}

main().catch(console.error).finally(() => prisma.$disconnect());
