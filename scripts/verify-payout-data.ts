/**
 * Verify payout data before adding unique constraint
 * 
 * Run: npx tsx scripts/verify-payout-data.ts
 */

import dotenv from 'dotenv';
dotenv.config();

import { prisma } from '../lib/prisma';

async function verifyPayoutData() {
  console.log('🔍 Verifying payout data before migration...\n');

  // 1. Count payout records
  const payoutCount = await prisma.payout.count();
  console.log(`📊 Total Payout records: ${payoutCount}`);

  // 2. Count payout transactions
  const payoutTxnCount = await prisma.payoutTransaction.count();
  console.log(`📊 Total PayoutTransaction records: ${payoutTxnCount}`);

  // 3. Check for Stripe transfer IDs
  const withStripeIds = await prisma.payout.count({
    where: { stripeTransferId: { not: null } }
  });
  console.log(`💳 Payouts with Stripe transfer IDs: ${withStripeIds}`);

  // 4. Check for PAID status
  const paidPayouts = await prisma.payout.count({
    where: { status: 'PAID' }
  });
  console.log(`✅ PAID payouts: ${paidPayouts}`);

  // 5. Check ledger entries related to payouts
  const payoutLedgerEntries = await prisma.ledgerEntry.count({
    where: { referenceType: 'PAYOUT' }
  });
  console.log(`📒 Ledger entries (type: PAYOUT): ${payoutLedgerEntries}`);

  // 6. Check for duplicate transactionIds in PayoutTransaction
  const duplicates = await prisma.$queryRaw<{ transactionId: string; count: bigint }[]>`
    SELECT "transactionId", COUNT(*) as count
    FROM "PayoutTransaction"
    GROUP BY "transactionId"
    HAVING COUNT(*) > 1
  `;
  
  if (duplicates.length > 0) {
    console.log(`\n⚠️  Found ${duplicates.length} transactions in multiple payouts:`);
    for (const dup of duplicates) {
      console.log(`   Transaction ${dup.transactionId}: appears ${dup.count} times`);
    }
  } else {
    console.log(`\n✅ No duplicate transactionIds found`);
  }

  // 7. Summary
  console.log('\n📋 Summary:');
  if (payoutCount === 0 && payoutTxnCount === 0) {
    console.log('✅ Database is clean — safe to add unique constraint');
  } else if (withStripeIds === 0 && paidPayouts === 0 && payoutLedgerEntries === 0) {
    console.log('✅ All records are test data (no Stripe IDs, no PAID status, no ledger)');
    console.log('   Safe to delete and add constraint');
  } else {
    console.log('⚠️  Found financial records — review before proceeding:');
    console.log(`   - ${withStripeIds} payouts have Stripe transfer IDs`);
    console.log(`   - ${paidPayouts} payouts are marked PAID`);
    console.log(`   - ${payoutLedgerEntries} ledger entries exist`);
  }

  await prisma.$disconnect();
}

verifyPayoutData().catch(console.error);
