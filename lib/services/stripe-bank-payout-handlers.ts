/**
 * Stripe Connected Account Bank Payout Handlers (P0-A)
 * 
 * These handlers track when Stripe successfully (or fails to) deposit funds
 * into an instructor's bank account. This is separate from the platform transfer.
 * 
 * Flow:
 * 1. DriveBook executes payout → stripe.transfers.create() → money moves to instructor's Stripe balance
 * 2. Stripe automatically schedules bank payout (1-3 business days)
 * 3. payout.paid fires → these handlers record it
 * 
 * Security:
 * - All events MUST have event.account populated (connected account events)
 * - Idempotent upsert prevents duplicate processing
 */

import { prisma } from '@/lib/prisma';
import { logger } from '@/lib/logger';
import { sendAlert } from '@/lib/services/alert-service';
import Stripe from 'stripe';
import { Prisma } from '@prisma/client';

/**
 * Handle payout.paid event (connected account webhook)
 * 
 * This fires when Stripe successfully deposits funds into the connected account's bank.
 * This is 1-3 business days AFTER the platform transfer completed.
 */
export async function handlePayoutPaid(event: Stripe.Event) {
  const payout = event.data.object as Stripe.Payout;
  const connectedAccountId = event.account as string;

  if (!connectedAccountId) {
    logger.error('⛔ payout.paid event missing account field', { payoutId: payout.id });
    throw new Error('payout.paid must be a connected account event with event.account populated');
  }

  logger.info('💰 Processing payout.paid', {
    payoutId: payout.id,
    accountId: connectedAccountId,
    amount: payout.amount,
    currency: payout.currency,
  });

  await prisma.stripeBankPayout.upsert({
    where: { stripePayoutId: payout.id },
    update: {
      status: 'paid',
      paidAt: new Date(payout.arrival_date * 1000),
    },
    create: {
      stripePayoutId: payout.id,
      stripeAccountId: connectedAccountId,
      status: 'paid',
      amount: payout.amount,
      currency: payout.currency,
      arrivalDate: payout.arrival_date ? new Date(payout.arrival_date * 1000) : null,
      paidAt: new Date(payout.arrival_date * 1000),
      automatic: payout.automatic,
      method: payout.method,
      type: payout.type,
      balanceTransactionId: payout.balance_transaction as string | null,
      ...(payout.metadata && { metadata: payout.metadata as Prisma.JsonObject }),
    },
  });

  logger.info('✅ Bank payout recorded as paid', { payoutId: payout.id });
}

/**
 * Handle payout.failed event (connected account webhook)
 * 
 * Bank rejected the payout. Funds are returned to connected account's Stripe balance.
 */
export async function handlePayoutFailed(event: Stripe.Event) {
  const payout = event.data.object as Stripe.Payout;
  const connectedAccountId = event.account as string;

  if (!connectedAccountId) {
    logger.error('⛔ payout.failed event missing account field', { payoutId: payout.id });
    throw new Error('payout.failed must be a connected account event');
  }

  logger.warn('⚠️ Bank payout failed', {
    payoutId: payout.id,
    accountId: connectedAccountId,
    failureCode: payout.failure_code,
    failureMessage: payout.failure_message,
  });

  await prisma.stripeBankPayout.upsert({
    where: { stripePayoutId: payout.id },
    update: {
      status: 'failed',
      failedAt: new Date(),
      failureCode: payout.failure_code ?? null,
      failureMessage: payout.failure_message ?? null,
    },
    create: {
      stripePayoutId: payout.id,
      stripeAccountId: connectedAccountId,
      status: 'failed',
      amount: payout.amount,
      currency: payout.currency,
      arrivalDate: payout.arrival_date ? new Date(payout.arrival_date * 1000) : null,
      failedAt: new Date(),
      failureCode: payout.failure_code ?? null,
      failureMessage: payout.failure_message ?? null,
      automatic: payout.automatic,
      method: payout.method,
      type: payout.type,
      balanceTransactionId: payout.balance_transaction as string | null,
      ...(payout.metadata && { metadata: payout.metadata as Prisma.JsonObject }),
    },
  });

  // Alert admin about failed payout
  await sendAlert({
    severity: 'HIGH',
    category: 'PAYOUT',
    title: 'Instructor Bank Payout Failed',
    message: `Bank rejected payout ${payout.id} for account ${connectedAccountId}. Reason: ${payout.failure_message ?? payout.failure_code}`,
    metadata: {
      payoutId: payout.id,
      accountId: connectedAccountId,
      amount: payout.amount,
      failureCode: payout.failure_code,
    },
  });

  logger.info('✅ Bank payout failure recorded', { payoutId: payout.id });
}

/**
 * Handle payout.canceled event (connected account webhook)
 * 
 * Stripe canceled the payout before it was sent (admin action or Stripe decision).
 */
export async function handlePayoutCanceled(event: Stripe.Event) {
  const payout = event.data.object as Stripe.Payout;
  const connectedAccountId = event.account as string;

  if (!connectedAccountId) {
    logger.error('⛔ payout.canceled event missing account field', { payoutId: payout.id });
    throw new Error('payout.canceled must be a connected account event');
  }

  logger.info('🚫 Bank payout canceled', {
    payoutId: payout.id,
    accountId: connectedAccountId,
  });

  await prisma.stripeBankPayout.upsert({
    where: { stripePayoutId: payout.id },
    update: {
      status: 'canceled',
      canceledAt: new Date(),
    },
    create: {
      stripePayoutId: payout.id,
      stripeAccountId: connectedAccountId,
      status: 'canceled',
      amount: payout.amount,
      currency: payout.currency,
      arrivalDate: payout.arrival_date ? new Date(payout.arrival_date * 1000) : null,
      canceledAt: new Date(),
      automatic: payout.automatic,
      method: payout.method,
      type: payout.type,
      balanceTransactionId: payout.balance_transaction as string | null,
      ...(payout.metadata && { metadata: payout.metadata as Prisma.JsonObject }),
    },
  });

  logger.info('✅ Bank payout cancellation recorded', { payoutId: payout.id });
}
