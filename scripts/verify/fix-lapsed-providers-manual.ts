/**
 * One-time fix: Link the confirmed Stripe subscriptions to the two lapsed
 * provider accounts that completed checkout but whose webhook never created
 * a new DB row (old code had no Provider.update in the create path).
 *
 * Reads live Stripe state for each provider, updates:
 *   - Subscription row: status, stripe IDs, tier, amounts, period
 *   - Provider row: subscriptionStatus, subscriptionTier, stripeCustomerId
 *
 * Safe to re-run — idempotent.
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

// Known Stripe customer IDs for each provider
const PROVIDERS = [
  { providerId: 'cmsfje2hp000hv997n9nh7t83', stripeCustomerId: 'cus_ViyVIcuoLNfjt2', name: 'birhane4457' },
  { providerId: 'cmt09fg3u0003l94t8rpc4han', stripeCustomerId: 'cus_Viz8q4sbJg2E4I', name: 'debesay0304' },
];

const priceToTier: Record<string, string> = {
  [process.env.STRIPE_BASIC_MONTHLY_PRICE_ID  || '']: 'BASIC',
  [process.env.STRIPE_BASIC_ANNUAL_PRICE_ID   || '']: 'BASIC',
  [process.env.STRIPE_PRO_MONTHLY_PRICE_ID    || '']: 'PRO',
  [process.env.STRIPE_PRO_ANNUAL_PRICE_ID     || '']: 'PRO',
  [process.env.STRIPE_STUDIO_MONTHLY_PRICE_ID || '']: 'STUDIO',
  [process.env.STRIPE_STUDIO_ANNUAL_PRICE_ID  || '']: 'STUDIO',
  [process.env.STRIPE_PREMIUM_MONTHLY_PRICE_ID|| '']: 'PREMIUM',
  [process.env.STRIPE_PREMIUM_ANNUAL_PRICE_ID || '']: 'PREMIUM',
};

async function main() {
  console.log('\n━━━ Manual fix: link lapsed providers to their Stripe subscriptions ━━━\n');

  for (const { providerId, stripeCustomerId, name } of PROVIDERS) {
    console.log(`\nProcessing ${name} (${providerId})...`);

    // 1. Find the active Stripe subscription for this customer
    const customerSubs = await stripe.subscriptions.list({
      customer: stripeCustomerId,
      status: 'active',
      limit: 1,
      expand: ['data.items.data.price'],
    });

    if (customerSubs.data.length === 0) {
      console.log(`  ⚠️  No active Stripe subscription found for ${stripeCustomerId} — skipping`);
      continue;
    }

    const stripeSub = customerSubs.data[0] as any;
    const stripeSubId = stripeSub.id;
    const priceId = stripeSub.items?.data?.[0]?.price?.id;
    const tier = priceToTier[priceId] || stripeSub.metadata?.tier || 'BASIC';
    const normalStatus = stripeSub.status === 'active' ? 'ACTIVE' : stripeSub.status.toUpperCase();
    const monthlyAmount = (stripeSub.items?.data?.[0]?.price?.unit_amount ?? 0) / 100;
    const billingCycle = stripeSub.items?.data?.[0]?.price?.recurring?.interval === 'year' ? 'annual' : 'monthly';
    const currentPeriodStart = new Date(stripeSub.current_period_start * 1000);
    const currentPeriodEnd   = new Date(stripeSub.current_period_end   * 1000);
    const cancelAtPeriodEnd  = stripeSub.cancel_at_period_end ?? false;

    console.log(`  Stripe sub: ${stripeSubId}  status=${normalStatus}  tier=${tier}  ${billingCycle} $${monthlyAmount}`);
    console.log(`  Period: ${currentPeriodStart.toISOString().split('T')[0]} → ${currentPeriodEnd.toISOString().split('T')[0]}`);

    // 2. Find the existing subscription row (most recent, any status)
    const existingRow = await (prisma as any).subscription.findFirst({
      where: { providerId },
      orderBy: { createdAt: 'desc' },
    });

    if (!existingRow) {
      console.log(`  ❌ No subscription row found in DB — creating one`);
      await (prisma as any).subscription.create({
        data: {
          providerId,
          stripeSubscriptionId: stripeSubId,
          stripeCustomerId,
          tier,
          status: normalStatus,
          monthlyAmount,
          billingCycle,
          currentPeriodStart,
          currentPeriodEnd,
          cancelAtPeriodEnd,
          lastWebhookEventId: 'manual-fix',
        },
      });
      console.log(`  ✅ Subscription row created`);
    } else {
      // 3. Update the existing row
      await (prisma as any).subscription.update({
        where: { id: existingRow.id },
        data: {
          stripeSubscriptionId: stripeSubId,
          stripeCustomerId,
          tier,
          status: normalStatus,
          monthlyAmount,
          billingCycle,
          currentPeriodStart,
          currentPeriodEnd,
          cancelAtPeriodEnd,
          cancelledAt: null,
          lastWebhookEventId: 'manual-fix',
        },
      });
      console.log(`  ✅ Subscription row updated: ${existingRow.id}  ${existingRow.tier}/${existingRow.status} → ${tier}/${normalStatus}`);
    }

    // 4. Update the Provider row
    await (prisma as any).provider.update({
      where: { id: providerId },
      data: {
        subscriptionStatus: normalStatus,
        subscriptionTier: tier,
        stripeCustomerId,
      },
    });
    console.log(`  ✅ Provider updated: status=${normalStatus} tier=${tier}`);
  }

  // 5. Final verification
  console.log('\n━━━ Final state ━━━\n');
  for (const { providerId, name } of PROVIDERS) {
    const p = await (prisma as any).provider.findUnique({
      where: { id: providerId },
      select: { subscriptionStatus: true, subscriptionTier: true, stripeCustomerId: true },
    });
    const rows = await (prisma as any).subscription.findMany({
      where: { providerId },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    const r = rows[0];
    console.log(`${name}: Provider=${p?.subscriptionStatus}/${p?.subscriptionTier}  Sub=${r?.status}/${r?.tier} stripe=${r?.stripeSubscriptionId ?? 'none'}`);
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
