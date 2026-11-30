#!/usr/bin/env node
/**
 * Test the admin subscription API response
 * Run this while dev server is running: node scripts/test-admin-subscription-api.mjs
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// ANSI colors
const green = '\x1b[32m';
const red = '\x1b[31m';
const yellow = '\x1b[33m';
const blue = '\x1b[36m';
const reset = '\x1b[0m';

async function main() {
  const providerId = 'cmp8bq7s70001qby7fceboaoo';

  console.log('\n╔════════════════════════════════════════════════════════╗');
  console.log('║   Test Admin Subscription API Logic                    ║');
  console.log('╚════════════════════════════════════════════════════════╝\n');

  try {
    // Simulate what the API does
    console.log(`${blue}Fetching provider data...${reset}\n`);

    const instructor = await prisma.provider.findUnique({
      where: { id: providerId },
      select: {
        id: true,
        name: true,
        subscriptionTier: true,
        subscriptionStatus: true,
        stripeCustomerId: true,
        stripeSubscriptionId: true, // This column in Provider table
        trialEndsAt: true,
        user: { select: { email: true } },
        subscriptions: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            tier: true,
            status: true,
            monthlyAmount: true,
            billingCycle: true,
            currentPeriodStart: true,
            currentPeriodEnd: true,
            trialEndsAt: true,
            cancelAtPeriodEnd: true,
            cancelledAt: true,
            stripeCustomerId: true,
            stripeSubscriptionId: true, // This column in Subscription table
            createdAt: true,
          },
        },
      }
    });

    if (!instructor) {
      console.log(`${red}❌ Provider not found${reset}\n`);
      return;
    }

    console.log('Provider table data:');
    console.log(`  subscriptionTier: ${instructor.subscriptionTier}`);
    console.log(`  subscriptionStatus: ${instructor.subscriptionStatus}`);
    console.log(`  stripeCustomerId: ${instructor.stripeCustomerId}`);
    console.log(`  stripeSubscriptionId (Provider): ${instructor.stripeSubscriptionId || red + 'NULL' + reset}`);
    console.log('');

    console.log(`Found ${instructor.subscriptions.length} subscription record(s):\n`);
    
    instructor.subscriptions.forEach((sub, index) => {
      console.log(`${index + 1}. Subscription ${sub.id.substring(0, 12)}...`);
      console.log(`   tier: ${sub.tier}`);
      console.log(`   status: ${sub.status}`);
      console.log(`   stripeSubscriptionId (Subscription): ${sub.stripeSubscriptionId || red + 'NULL' + reset}`);
      console.log(`   stripeCustomerId (Subscription): ${sub.stripeCustomerId || red + 'NULL' + reset}`);
      console.log('');
    });

    // Apply the fix logic
    console.log(`${blue}Applying fix logic...${reset}\n`);
    
    const activeSubscription = instructor.subscriptions.find((s) => 
      ['TRIAL', 'ACTIVE', 'PAST_DUE'].includes(s.status)
    );

    console.log('Active subscription found:');
    if (activeSubscription) {
      console.log(`  ${green}✅ Yes${reset}`);
      console.log(`  ID: ${activeSubscription.id}`);
      console.log(`  Tier: ${activeSubscription.tier}`);
      console.log(`  Status: ${activeSubscription.status}`);
      console.log(`  stripeSubscriptionId: ${activeSubscription.stripeSubscriptionId || red + 'NULL' + reset}`);
    } else {
      console.log(`  ${red}❌ No active subscription found${reset}`);
    }
    console.log('');

    const stripeSubscriptionId = activeSubscription?.stripeSubscriptionId || instructor.stripeSubscriptionId;

    console.log('Final stripeSubscriptionId to use:');
    if (stripeSubscriptionId) {
      console.log(`  ${green}✅ ${stripeSubscriptionId}${reset}`);
    } else {
      console.log(`  ${red}❌ NULL (not linked)${reset}`);
    }
    console.log('');

    // Simulate API response
    console.log(`${blue}Simulated API response:${reset}\n`);
    
    const response = {
      provider: {
        id: instructor.id,
        name: instructor.name,
        email: instructor.user?.email,
        subscriptionTier: instructor.subscriptionTier,
        subscriptionStatus: instructor.subscriptionStatus,
        stripeCustomerId: instructor.stripeCustomerId,
        stripeSubscriptionId: stripeSubscriptionId,
        trialEndsAt: instructor.trialEndsAt,
      },
      subscriptions: instructor.subscriptions,
    };

    console.log('response.provider.stripeSubscriptionId:', response.provider.stripeSubscriptionId || red + 'NULL' + reset);
    console.log('');

    if (response.provider.stripeSubscriptionId) {
      console.log(`${green}╔════════════════════════════════════════════════════════╗${reset}`);
      console.log(`${green}║   ✅ FIX WORKING - Stripe ID will display in UI        ║${reset}`);
      console.log(`${green}╚════════════════════════════════════════════════════════╝${reset}\n`);
    } else {
      console.log(`${red}╔════════════════════════════════════════════════════════╗${reset}`);
      console.log(`${red}║   ❌ ISSUE PERSISTS - Stripe ID still NULL             ║${reset}`);
      console.log(`${red}╚════════════════════════════════════════════════════════╝${reset}\n`);
    }

  } catch (error) {
    console.log(`${red}❌ Error: ${error.message}${reset}\n`);
    console.error(error);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(console.error);
