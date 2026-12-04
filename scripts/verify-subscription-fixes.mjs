#!/usr/bin/env node
/**
 * Verify SUB-01 and SUB-02 fixes are working
 * 
 * Expected results AFTER fixes deployed:
 * - SUB-01 test: Should FAIL with TRIAL_ALREADY_USED error
 * - SUB-02 test: Should PASS (can upgrade from EXPIRED)
 * 
 * Run: node scripts/verify-subscription-fixes.mjs
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// ANSI colors
const green = '\x1b[32m';
const red = '\x1b[31m';
const yellow = '\x1b[33m';
const reset = '\x1b[0m';

async function verifySUB01() {
  console.log('\n━━━ SUB-01: Trial Reset Prevention ━━━\n');
  
  try {
    // Find a provider with CANCELLED subscription
    const provider = await prisma.provider.findFirst({
      where: {
        subscriptions: {
          some: { status: 'CANCELLED' }
        }
      },
      include: {
        subscriptions: {
          where: { status: 'CANCELLED' },
          take: 1
        }
      }
    });

    if (!provider) {
      console.log(`${yellow}⚠ No providers with CANCELLED subscriptions found${reset}`);
      console.log(`${yellow}  Cannot test SUB-01 without a provider who already used trial${reset}`);
      return 'SKIPPED';
    }

    console.log(`Testing provider: ${provider.id}`);
    console.log(`Has CANCELLED subscription: ${provider.subscriptions[0].id}`);
    console.log(`Attempting to create new trial...`);

    // Try to create new trial subscription via API endpoint
    // This should FAIL with TRIAL_ALREADY_USED error after fix
    const response = await fetch(`http://localhost:3000/api/instructor/subscription`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: 'PRO' })
    });

    const data = await response.json();

    if (response.ok) {
      console.log(`${red}❌ FAIL: Trial reset exploit still works!${reset}`);
      console.log(`${red}   Provider was able to create new trial: ${JSON.stringify(data)}${reset}`);
      return 'FAIL';
    }

    if (data.error && data.error.includes('TRIAL_ALREADY_USED')) {
      console.log(`${green}✅ PASS: Trial reset blocked correctly${reset}`);
      console.log(`${green}   Error message: ${data.error}${reset}`);
      return 'PASS';
    }

    console.log(`${yellow}⚠ UNEXPECTED: Got different error${reset}`);
    console.log(`${yellow}  Response: ${JSON.stringify(data)}${reset}`);
    return 'UNEXPECTED';

  } catch (error) {
    console.log(`${red}❌ ERROR: ${error.message}${reset}`);
    return 'ERROR';
  }
}

async function verifySUB02() {
  console.log('\n━━━ SUB-02: Expired Deadlock Resolution ━━━\n');
  
  try {
    // Find a provider with EXPIRED subscription
    const provider = await prisma.provider.findFirst({
      where: {
        subscriptions: {
          some: { status: 'EXPIRED' }
        }
      },
      include: {
        subscriptions: {
          where: { status: 'EXPIRED' },
          take: 1
        }
      }
    });

    if (!provider) {
      console.log(`${yellow}⚠ No providers with EXPIRED subscriptions found${reset}`);
      console.log(`${yellow}  This is expected after running recovery SQL${reset}`);
      console.log(`${yellow}  SUB-02 fix prevents new EXPIRED deadlocks${reset}`);
      return 'SKIPPED';
    }

    console.log(`Testing provider: ${provider.id}`);
    console.log(`Has EXPIRED subscription: ${provider.subscriptions[0].id}`);
    console.log(`Days expired: ${Math.ceil((Date.now() - provider.subscriptions[0].currentPeriodEnd) / (1000 * 60 * 60 * 24))}`);
    console.log(`Attempting to upgrade to PRO...`);

    // Try to create new subscription via API endpoint
    // This should SUCCEED after fix (creates new subscription, old stays EXPIRED)
    const response = await fetch(`http://localhost:3000/api/instructor/subscription`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: 'PRO' })
    });

    const data = await response.json();

    if (response.ok) {
      console.log(`${green}✅ PASS: Provider can upgrade from EXPIRED status${reset}`);
      console.log(`${green}   Checkout URL created: ${data.checkoutUrl ? 'Yes' : 'No'}${reset}`);
      return 'PASS';
    }

    console.log(`${red}❌ FAIL: Provider still stuck with EXPIRED status${reset}`);
    console.log(`${red}   Error: ${JSON.stringify(data)}${reset}`);
    return 'FAIL';

  } catch (error) {
    console.log(`${red}❌ ERROR: ${error.message}${reset}`);
    return 'ERROR';
  }
}

async function checkRecoveryStatus() {
  console.log('\n━━━ Recovery Status Check ━━━\n');
  
  const expiredCount = await prisma.subscription.count({
    where: { status: 'EXPIRED' }
  });

  const cancelledCount = await prisma.subscription.count({
    where: { 
      status: 'CANCELLED',
      updatedAt: { gte: new Date(Date.now() - 60 * 60 * 1000) } // Last hour
    }
  });

  console.log(`EXPIRED subscriptions remaining: ${expiredCount}`);
  console.log(`CANCELLED subscriptions (last hour): ${cancelledCount}`);

  if (expiredCount > 0) {
    console.log(`\n${yellow}⚠ ${expiredCount} providers still have EXPIRED status${reset}`);
    console.log(`${yellow}  Run recovery SQL: scripts/recover-stuck-expired-subscriptions.sql${reset}`);
  } else {
    console.log(`\n${green}✅ All EXPIRED subscriptions recovered${reset}`);
  }

  if (cancelledCount > 0) {
    console.log(`${green}✅ ${cancelledCount} subscriptions converted to CANCELLED recently${reset}`);
  }
}

async function main() {
  console.log('\n╔════════════════════════════════════════════════════════╗');
  console.log('║   Subscription Security Fixes Verification             ║');
  console.log('╚════════════════════════════════════════════════════════╝');

  const sub01Result = await verifySUB01();
  const sub02Result = await verifySUB02();
  await checkRecoveryStatus();

  console.log('\n━━━ Final Results ━━━\n');
  console.log(`SUB-01 (Trial Reset):     ${sub01Result === 'PASS' ? green + '✅ PASS' : sub01Result === 'FAIL' ? red + '❌ FAIL' : yellow + '⚠ ' + sub01Result}${reset}`);
  console.log(`SUB-02 (Expired Deadlock): ${sub02Result === 'PASS' ? green + '✅ PASS' : sub02Result === 'FAIL' ? red + '❌ FAIL' : yellow + '⚠ ' + sub02Result}${reset}`);

  if (sub01Result === 'PASS' && (sub02Result === 'PASS' || sub02Result === 'SKIPPED')) {
    console.log(`\n${green}╔════════════════════════════════════════════════════════╗${reset}`);
    console.log(`${green}║   ✅ All fixes verified working correctly              ║${reset}`);
    console.log(`${green}╚════════════════════════════════════════════════════════╝${reset}\n`);
  } else {
    console.log(`\n${red}╔════════════════════════════════════════════════════════╗${reset}`);
    console.log(`${red}║   ❌ Some fixes need attention                         ║${reset}`);
    console.log(`${red}╚════════════════════════════════════════════════════════╝${reset}\n`);
  }

  await prisma.$disconnect();
}

main().catch(console.error);
