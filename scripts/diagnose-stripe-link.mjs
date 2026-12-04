#!/usr/bin/env node
/**
 * Diagnose Stripe linking issue for provider
 * 
 * Checks:
 * 1. Provider.stripeCustomerId
 * 2. Subscription.stripeSubscriptionId
 * 3. Subscription.stripeCustomerId
 * 4. Live Stripe state
 */

import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';

const prisma = new PrismaClient();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-11-20.acacia',
});

// ANSI colors
const green = '\x1b[32m';
const red = '\x1b[31m';
const yellow = '\x1b[33m';
const blue = '\x1b[36m';
const reset = '\x1b[0m';

async function main() {
  const providerId = 'cmp8bq7s70001qby7fceboaoo'; // Debesay's provider ID

  console.log('\n╔════════════════════════════════════════════════════════╗');
  console.log('║   Stripe Linking Diagnosis                             ║');
  console.log('╚════════════════════════════════════════════════════════╝\n');

  try {
    // Step 1: Check Provider record
    console.log(`${blue}Step 1: Checking Provider record...${reset}\n`);
    
    const provider = await prisma.provider.findUnique({
      where: { id: providerId },
      select: {
        id: true,
        name: true,
        subscriptionTier: true,
        subscriptionStatus: true,
        stripeCustomerId: true,
        user: {
          select: {
            email: true,
          }
        }
      }
    });

    if (!provider) {
      console.log(`${red}❌ Provider not found${reset}\n`);
      return;
    }

    console.log('Provider:');
    console.log(`  ID: ${provider.id}`);
    console.log(`  Name: ${provider.name}`);
    console.log(`  Email: ${provider.user?.email || 'N/A'}`);
    console.log(`  Tier: ${provider.subscriptionTier}`);
    console.log(`  Status: ${provider.subscriptionStatus}`);
    console.log(`  Stripe Customer ID: ${provider.stripeCustomerId || red + 'NOT LINKED' + reset}`);
    console.log('');

    // Step 2: Check Subscription records
    console.log(`${blue}Step 2: Checking Subscription records...${reset}\n`);
    
    const subscriptions = await prisma.subscription.findMany({
      where: { providerId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        tier: true,
        status: true,
        stripeSubscriptionId: true,
        stripeCustomerId: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        createdAt: true,
      }
    });

    console.log(`Found ${subscriptions.length} subscription record(s):\n`);
    
    subscriptions.forEach((sub, index) => {
      console.log(`${index + 1}. Subscription ${sub.id.substring(0, 12)}...`);
      console.log(`   Tier: ${sub.tier}`);
      console.log(`   Status: ${sub.status}`);
      console.log(`   Stripe Sub ID: ${sub.stripeSubscriptionId || red + 'NOT LINKED' + reset}`);
      console.log(`   Stripe Customer ID: ${sub.stripeCustomerId || red + 'NOT LINKED' + reset}`);
      console.log(`   Period: ${sub.currentPeriodStart?.toISOString().split('T')[0]} → ${sub.currentPeriodEnd?.toISOString().split('T')[0]}`);
      console.log(`   Created: ${sub.createdAt.toISOString().split('T')[0]}`);
      console.log('');
    });

    // Step 3: Check live Stripe state
    console.log(`${blue}Step 3: Checking live Stripe state...${reset}\n`);
    
    const knownCustomerId = 'cus_UkgHmh6JnvgHQr';
    const knownSubId = 'sub_1UhJtjPFqwsHwRMqjzq6Fld3';

    console.log(`Known Stripe Customer: ${knownCustomerId}`);
    console.log(`Known Stripe Sub: ${knownSubId}\n`);

    try {
      const customer = await stripe.customers.retrieve(knownCustomerId);
      console.log(`${green}✅ Stripe Customer exists${reset}`);
      console.log(`   Email: ${customer.email}`);
      console.log(`   Name: ${customer.name}`);
      console.log('');
    } catch (err) {
      console.log(`${red}❌ Stripe Customer not found: ${err.message}${reset}\n`);
    }

    try {
      const subscription = await stripe.subscriptions.retrieve(knownSubId);
      console.log(`${green}✅ Stripe Subscription exists${reset}`);
      console.log(`   Status: ${subscription.status}`);
      console.log(`   Customer: ${subscription.customer}`);
      console.log(`   Current period: ${new Date(subscription.current_period_start * 1000).toISOString().split('T')[0]} → ${new Date(subscription.current_period_end * 1000).toISOString().split('T')[0]}`);
      
      if (subscription.items.data[0]) {
        console.log(`   Price: ${subscription.items.data[0].price.id}`);
        console.log(`   Amount: $${subscription.items.data[0].price.unit_amount / 100}`);
      }
      console.log('');
    } catch (err) {
      console.log(`${red}❌ Stripe Subscription not found: ${err.message}${reset}\n`);
    }

    // Step 4: Identify the issue
    console.log(`${blue}Step 4: Issue Analysis${reset}\n`);

    const issues = [];
    const fixes = [];

    if (!provider.stripeCustomerId) {
      issues.push('Provider.stripeCustomerId is NULL');
      fixes.push(`UPDATE "Provider" SET "stripeCustomerId" = '${knownCustomerId}' WHERE "id" = '${providerId}'`);
    }

    subscriptions.forEach((sub) => {
      if (!sub.stripeSubscriptionId && sub.status === 'ACTIVE') {
        issues.push(`Subscription ${sub.id} has no stripeSubscriptionId`);
        fixes.push(`UPDATE "Subscription" SET "stripeSubscriptionId" = '${knownSubId}', "stripeCustomerId" = '${knownCustomerId}' WHERE "id" = '${sub.id}'`);
      }
    });

    if (issues.length === 0) {
      console.log(`${green}✅ No issues found — all Stripe IDs are linked!${reset}\n`);
    } else {
      console.log(`${yellow}Found ${issues.length} issue(s):${reset}\n`);
      issues.forEach((issue, i) => {
        console.log(`${i + 1}. ${issue}`);
      });
      console.log('');

      console.log(`${blue}Suggested fixes:${reset}\n`);
      fixes.forEach((fix, i) => {
        console.log(`${i + 1}. ${fix};`);
      });
      console.log('');
    }

  } catch (error) {
    console.log(`${red}❌ Error: ${error.message}${reset}\n`);
    console.error(error);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(console.error);
