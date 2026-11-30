/**
 * Stripe Reconciliation Script — Recovered Providers
 * 
 * Purpose: Compare local database state vs live Stripe state for the 13 providers
 *          that were recovered from EXPIRED status.
 * 
 * Safety: READ-ONLY — no mutations to database or Stripe.
 * 
 * Expected findings:
 * - Local DB shows CANCELLED status (recovery script already applied)
 * - Stripe shows canceled status (subscriptions ended naturally)
 * - No drift expected (both sources agree subscription is cancelled)
 * 
 * Run with: npx ts-node --esm scripts/verify/stripe-reconciliation-recovered-providers.ts
 */

import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load STRIPE_SECRET_KEY from .env.local
const envPath = join(__dirname, '../../.env.local');
const envContent = readFileSync(envPath, 'utf-8');
const stripeKeyMatch = envContent.match(/STRIPE_SECRET_KEY=(.+)/);
const STRIPE_SECRET_KEY = stripeKeyMatch ? stripeKeyMatch[1].trim() : null;

if (!STRIPE_SECRET_KEY) {
  console.error('❌ STRIPE_SECRET_KEY not found in .env.local');
  process.exit(1);
}

const prisma = new PrismaClient();
const stripe = new Stripe(STRIPE_SECRET_KEY, { 
  apiVersion: '2024-11-20.acacia' as any 
});

interface ReconciliationResult {
  providerId: string;
  providerName: string;
  localStatus: string;
  localTier: string;
  localPeriodEnd: Date | null;
  stripeSubscriptionId: string | null;
  stripeStatus: string | null;
  stripePeriodEnd: Date | null;
  drift: string[];
  error: string | null;
}

async function main() {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stripe Reconciliation — Recovered EXPIRED Providers');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  console.log('Step 1: Identify providers recovered from EXPIRED status...\n');

  // Find all subscriptions that are CANCELLED with Stripe IDs
  // These may include the recovered providers + any naturally cancelled subscriptions
  const cancelledWithStripeId = await prisma.subscription.findMany({
    where: {
      status: 'CANCELLED',
      stripeSubscriptionId: { not: null }
    },
    include: {
      provider: {
        select: {
          id: true,
          name: true,
          businessName: true,
          subscriptionStatus: true,
          subscriptionTier: true,
          user: { select: { email: true } }
        }
      }
    },
    orderBy: { updatedAt: 'desc' },
    take: 20  // Limit to 20 most recent for this reconciliation
  });

  if (cancelledWithStripeId.length === 0) {
    console.log('⚠️  No CANCELLED subscriptions with Stripe IDs found.');
    console.log('    The database may not have any subscriptions to reconcile.\n');
    await prisma.$disconnect();
    return;
  }

  console.log(`Found ${cancelledWithStripeId.length} CANCELLED subscriptions with Stripe IDs.\n`);
  console.log('Reconciling with Stripe (showing up to 20 most recent)...\n');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  const results: ReconciliationResult[] = [];

  for (const sub of cancelledWithStripeId) {
    const result: ReconciliationResult = {
      providerId: sub.providerId,
      providerName: (sub.provider as any).businessName || (sub.provider as any).name,
      localStatus: (sub.provider as any).subscriptionStatus,
      localTier: (sub.provider as any).subscriptionTier,
      localPeriodEnd: sub.currentPeriodEnd,
      stripeSubscriptionId: sub.stripeSubscriptionId,
      stripeStatus: null,
      stripePeriodEnd: null,
      drift: [],
      error: null
    };

    // Fetch live Stripe data
    if (sub.stripeSubscriptionId) {
      try {
        const stripeSub = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
        result.stripeStatus = stripeSub.status;
        result.stripePeriodEnd = stripeSub.current_period_end 
          ? new Date(stripeSub.current_period_end * 1000) 
          : null;

        // Check for drift
        const normalizedStripeStatus = stripeSub.status.toUpperCase().replace('CANCELED', 'CANCELLED');
        
        if (result.localStatus !== normalizedStripeStatus) {
          result.drift.push(`Status: DB=${result.localStatus} Stripe=${normalizedStripeStatus}`);
        }

        if (result.localPeriodEnd && result.stripePeriodEnd) {
          const timeDiff = Math.abs(result.localPeriodEnd.getTime() - result.stripePeriodEnd.getTime());
          if (timeDiff > 60000) { // More than 1 minute difference
            result.drift.push(`Period end: DB=${result.localPeriodEnd.toISOString()} Stripe=${result.stripePeriodEnd.toISOString()}`);
          }
        }

      } catch (err: any) {
        result.error = err.message || 'Failed to fetch from Stripe';
        if (err.code === 'resource_missing') {
          result.error = 'Subscription not found in Stripe (may have been deleted)';
        }
      }
    } else {
      result.error = 'No Stripe subscription ID on record';
    }

    results.push(result);
  }

  // Display results
  console.log('═══════════════════════════════════════════════════════════════════\n');
  console.log('  RECONCILIATION RESULTS\n');
  console.log('═══════════════════════════════════════════════════════════════════\n');

  let perfectMatch = 0;
  let withDrift = 0;
  let withError = 0;

  for (const r of results) {
    console.log(`Provider: ${r.providerName} (${r.providerId})`);
    console.log(`  Local:  ${r.localTier} - ${r.localStatus} ${r.localPeriodEnd ? `(ends ${r.localPeriodEnd.toISOString().split('T')[0]})` : ''}`);
    
    if (r.error) {
      console.log(`  Stripe: ❌ ${r.error}`);
      withError++;
    } else if (r.stripeStatus) {
      console.log(`  Stripe: ${r.stripeStatus} ${r.stripePeriodEnd ? `(ends ${r.stripePeriodEnd.toISOString().split('T')[0]})` : ''}`);
      
      if (r.drift.length > 0) {
        console.log(`  ⚠️  DRIFT DETECTED:`);
        r.drift.forEach(d => console.log(`      - ${d}`));
        withDrift++;
      } else {
        console.log(`  ✅ MATCH — No drift detected`);
        perfectMatch++;
      }
    }
    
    console.log('');
  }

  console.log('═══════════════════════════════════════════════════════════════════\n');
  console.log('  SUMMARY\n');
  console.log('═══════════════════════════════════════════════════════════════════\n');
  console.log(`Total reconciled:    ${results.length}`);
  console.log(`Perfect match:       ${perfectMatch} ✅`);
  console.log(`Drift detected:      ${withDrift} ⚠️`);
  console.log(`Errors:              ${withError} ❌`);
  console.log('');

  if (withDrift > 0) {
    console.log('⚠️  DRIFT DETECTED — Review the differences above.');
    console.log('    Common causes:');
    console.log('    - Webhook processing lag (Stripe updated, DB not synced yet)');
    console.log('    - Manual DB updates (recovery script) not reflected in Stripe');
    console.log('    - Timezone differences in period end times\n');
    console.log('    Action: Run force-sync via admin UI for providers with drift.\n');
  } else if (withError > 0) {
    console.log('❌ ERRORS DETECTED — Some providers could not be reconciled.');
    console.log('    Common causes:');
    console.log('    - Stripe subscription deleted');
    console.log('    - Invalid Stripe subscription ID in database');
    console.log('    - Network issues\n');
    console.log('    Action: Review error messages above. May require manual investigation.\n');
  } else {
    console.log('✅ ALL PROVIDERS RECONCILED SUCCESSFULLY — No drift detected.\n');
  }

  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
  console.log('  Reconciliation complete. This was a READ-ONLY operation.\n');
  console.log('  No changes were made to the database or Stripe.\n');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
