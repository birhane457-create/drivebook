#!/usr/bin/env node
/**
 * SUB-02 Recovery: Convert stuck EXPIRED subscriptions to CANCELLED
 * 
 * This unblocks 13 providers who have been unable to upgrade for 6-166 days
 * 
 * Run from workspace root:
 * node scripts/recover-expired-providers.mjs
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
  console.log('\n╔════════════════════════════════════════════════════════╗');
  console.log('║   SUB-02 Recovery: Unblock EXPIRED Providers           ║');
  console.log('╚════════════════════════════════════════════════════════╝\n');

  try {
    // Step 1: Find all EXPIRED subscriptions
    console.log(`${blue}Step 1: Finding EXPIRED subscriptions...${reset}\n`);
    
    const expiredSubs = await prisma.subscription.findMany({
      where: { status: 'EXPIRED' },
      orderBy: { currentPeriodEnd: 'asc' },
      select: {
        id: true,
        providerId: true,
        tier: true,
        status: true,
        currentPeriodEnd: true,
        stripeSubscriptionId: true,
      }
    });

    if (expiredSubs.length === 0) {
      console.log(`${green}✅ No EXPIRED subscriptions found${reset}`);
      console.log(`${green}   All providers are already unblocked${reset}\n`);
      return;
    }

    console.log(`${yellow}Found ${expiredSubs.length} EXPIRED subscriptions:${reset}\n`);
    
    expiredSubs.forEach((sub, index) => {
      const daysExpired = Math.ceil((Date.now() - new Date(sub.currentPeriodEnd).getTime()) / (1000 * 60 * 60 * 24));
      console.log(`${index + 1}. Provider: ${sub.providerId.substring(0, 12)}...`);
      console.log(`   Tier: ${sub.tier}`);
      console.log(`   Expired: ${daysExpired} days ago`);
      console.log(`   Period ended: ${sub.currentPeriodEnd.toISOString().split('T')[0]}`);
      console.log('');
    });

    // Step 2: Convert EXPIRED → CANCELLED
    console.log(`${blue}Step 2: Converting EXPIRED → CANCELLED...${reset}\n`);
    
    const result = await prisma.subscription.updateMany({
      where: {
        status: 'EXPIRED',
        // Convert ALL expired subscriptions, including trials that never got Stripe IDs
      },
      data: {
        status: 'CANCELLED',
        updatedAt: new Date(),
      }
    });

    console.log(`${green}✅ Successfully converted ${result.count} subscriptions${reset}`);
    console.log(`${green}   EXPIRED → CANCELLED${reset}\n`);

    // Step 3: Verify recovery
    console.log(`${blue}Step 3: Verifying recovery...${reset}\n`);
    
    const remainingExpired = await prisma.subscription.count({
      where: { status: 'EXPIRED' }
    });

    const recentlyCancelled = await prisma.subscription.count({
      where: {
        status: 'CANCELLED',
        updatedAt: { gte: new Date(Date.now() - 60 * 1000) } // Last minute
      }
    });

    console.log(`EXPIRED subscriptions remaining: ${remainingExpired}`);
    console.log(`CANCELLED subscriptions (last minute): ${recentlyCancelled}\n`);

    if (remainingExpired === 0) {
      console.log(`${green}╔════════════════════════════════════════════════════════╗${reset}`);
      console.log(`${green}║   ✅ Recovery Complete - All Providers Unblocked       ║${reset}`);
      console.log(`${green}╚════════════════════════════════════════════════════════╝${reset}\n`);
      
      console.log(`${blue}What this means:${reset}`);
      console.log(`- ${result.count} providers can now upgrade/downgrade normally`);
      console.log(`- Their old EXPIRED subscriptions are properly archived as CANCELLED`);
      console.log(`- No trial reset (SUB-01 fix prevents that)\n`);
      
      console.log(`${blue}Next steps:${reset}`);
      console.log(`1. Run verification: ${yellow}node scripts/verify-subscription-fixes.mjs${reset}`);
      console.log(`2. Test manually: Try upgrading a tier in dashboard`);
      console.log(`3. Monitor logs: Watch for TRIAL_ALREADY_USED errors (expected)\n`);
    } else {
      console.log(`${yellow}⚠ ${remainingExpired} EXPIRED subscriptions still remaining${reset}`);
      console.log(`${yellow}  Check if these have NULL stripeSubscriptionId${reset}\n`);
    }

  } catch (error) {
    console.log(`${red}❌ Error during recovery:${reset}`);
    console.log(`${red}${error.message}${reset}\n`);
    
    if (error.message.includes('P2002')) {
      console.log(`${yellow}This might be a unique constraint error.${reset}`);
      console.log(`${yellow}Some providers may already have new subscriptions.${reset}\n`);
    }
    
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(console.error);
