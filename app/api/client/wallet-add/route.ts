import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { walletRateLimit, checkRateLimit, getRateLimitIdentifier } from '@/lib/ratelimit';
import { getAccountBalance, buildAccount, AccountType } from '@/lib/services/ledger';
import { getWalletBalance, getOrCreateWallet } from '@/lib/services/wallet-helpers';
import { sendWalletTopUpReceipt } from '@/lib/services/receipt-bridge';
import { parseTopupMetadata } from '@/lib/services/wallet-topup-fee';
import { inspectWalletTopupReplay } from '@/lib/services/wallet-topup-replay';
import { requireStripePaymentIntentId } from '@/lib/services/stripe-payment-intent';
import { assertStripeObjectLivemode, verifyExpectedPlatformStripeAccount } from '@/lib/services/stripe-account-scope';
import {
  confirmWalletTopupWithLedgerInTx,
  WalletTopupReplayMismatchError,
  withWalletTopupSerializableTransaction,
} from '@/lib/services/wallet-topup-atomic';
import { z } from 'zod';
import { stripe, stripeService } from '@/lib/services/stripe';
import { Prisma } from '@prisma/client';


export const dynamic = 'force-dynamic';

type WalletTopupReplayInput = Parameters<typeof inspectWalletTopupReplay>[0]
type WalletTopupReplayLookup = Omit<WalletTopupReplayInput, 'db'>

async function inspectWalletTopupReplayConsistently(input: WalletTopupReplayLookup) {
  return withWalletTopupSerializableTransaction({
    db: prisma,
    operationName: 'wallet-topup-replay-snapshot',
    run: (tx) => inspectWalletTopupReplay({ ...input, db: tx }),
  })
}

async function exactWalletTopupDuplicateResponse(userId: string, walletTransaction: any) {
  const balance = await getWalletBalance(userId)
  return NextResponse.json({
    success: true,
    duplicate: true,
    wallet: { balance: balance.balance, totalPaid: balance.totalPaid, creditsRemaining: balance.balance },
    transaction: {
      id: walletTransaction.id,
      amount: walletTransaction.amount,
      createdAt: walletTransaction.createdAt,
    },
  })
}

function isWalletUniqueConflict(error: unknown) {
  return (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') ||
    (error instanceof Error && error.message.startsWith('Duplicate ledger entry detected:'))
}

function isSerializableConflict(error: unknown) {
  return (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') ||
    (error instanceof Error && (
      error.message.includes('40001') ||
      error.message.includes('could not serialize access due to concurrent')
    ))
}

// Input validation — amount here is the chargeAmount (topupAmount + platformFee).
// Min/max are validated against PlatformSettings after Stripe verification, not here,
// because wallet-add receives the charge total, not the requested top-up amount.
// We keep a wide upper bound to avoid rejecting valid charges.
const walletAddSchema = z.object({
  amount: z.number()
    .positive('Amount must be positive')
    .multipleOf(0.01, 'Amount must have at most 2 decimal places'),
  paymentIntentId: z.string()
    .min(3, 'Invalid payment intent')
    .startsWith('pi_', 'Invalid payment intent format')
});

export async function POST(req: NextRequest) {
  let duplicateReplayInput: WalletTopupReplayLookup | null = null
  try {
    const session = await getServerSession(authOptions);
    
    if (!session?.user?.email) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    // FIXED: Rate limiting
    const rateLimitId = getRateLimitIdentifier(
      session!.user!.id,
      req.headers.get('x-forwarded-for'),
      'wallet-add'
    );
    
    const rateLimitResult = await checkRateLimit(walletRateLimit, rateLimitId);
    
    if (!rateLimitResult.success) {
      return NextResponse.json(
        { error: rateLimitResult.error },
        { 
          status: 429,
          headers: rateLimitResult.headers 
        }
      );
    }

    // FIXED: Validate input
    const body = await req.json();
    const { amount, paymentIntentId: suppliedPaymentIntentId } = walletAddSchema.parse(body);
    let paymentIntentId: string;
    try {
      // Validate the identifier before making an outbound Stripe lookup.
      paymentIntentId = requireStripePaymentIntentId(suppliedPaymentIntentId);
    } catch {
      return NextResponse.json({ error: 'Invalid payment intent' }, { status: 400 });
    }

    let stripeContext: Awaited<ReturnType<typeof verifyExpectedPlatformStripeAccount>>;
    try {
      stripeContext = await verifyExpectedPlatformStripeAccount({
        stripe,
        apiKey: process.env.STRIPE_SECRET_KEY,
        expectedAccountId: process.env.STRIPE_EXPECTED_ACCOUNT_ID,
      });
    } catch (error) {
      console.error('[wallet-add] Stripe platform account verification failed', {
        code: (error as { code?: unknown })?.code,
      });
      return NextResponse.json({ error: 'Stripe account verification unavailable' }, { status: 503 });
    }

    const user = await prisma.user.findUnique({
      where: { email: session!.user!.email },
      include: { wallet: true }
    });

    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    // Create wallet if it doesn't exist
    const wallet = await getOrCreateWallet(user.id);

    // P0 FIX #3: Verify paymentIntentId actually succeeded via Stripe API
    // Don't accept any paymentIntentId without Stripe confirmation
    // This prevents fraud where attacker could call wallet-add with a fake/pending intent ID
    let paymentIntent: any;
    let successfulPaymentVerifiedAt: Date | null = null;
    try {
      paymentIntent = await stripeService.retrievePaymentIntent(paymentIntentId);
      
      if (!paymentIntent) {
        return NextResponse.json(
          { error: 'Payment intent not found' },
          { status: 400 }
        );
      }

      // Account identity was verified before the lookup; mode remains a
      // separate property check on the retrieved PaymentIntent.
      assertStripeObjectLivemode(paymentIntent.livemode, stripeContext.livemode, 'PaymentIntent');

      if (paymentIntent.status !== 'succeeded') {
        return NextResponse.json(
          { error: `Payment not confirmed (status: ${paymentIntent.status})` },
          { status: 400 }
        );
      }
      successfulPaymentVerifiedAt = new Date();

      // Amount validation: compare against chargeAmount (topupAmount + platformFee),
      // not the topupAmount alone. For legacy top-ups with no fee metadata, fall back
      // to the submitted amount.
      const metaChargeAmount = paymentIntent.metadata?.chargeAmount
        ? parseFloat(paymentIntent.metadata.chargeAmount)
        : null;
      const expectedChargeAmount = (metaChargeAmount !== null && Number.isFinite(metaChargeAmount))
        ? metaChargeAmount
        : amount;
      const expectedCents = Math.round(expectedChargeAmount * 100);
      if (paymentIntent.amount_received !== expectedCents) {
        return NextResponse.json(
          { error: 'Payment amount mismatch' },
          { status: 400 }
        );
      }
      // ═══════════════════════════════════════════════════════════════════════════
      // P0-01 FIX: Wallet Ownership Enforcement
      // ═══════════════════════════════════════════════════════════════════════════
      //
      // VULNERABILITY (baseline):
      //   Any authenticated user could call this endpoint with ANY succeeded PaymentIntent
      //   and credit their wallet, even if the payment was made by a different user.
      //
      // ATTACK SCENARIO:
      //   1. Attacker creates PaymentIntent for $100, completes payment
      //   2. Victim also creates PaymentIntent for $100, completes payment
      //   3. Attacker calls /api/client/wallet-add with VICTIM's paymentIntentId
      //   4. Attacker receives $100 wallet credit (one payment → two credits)
      //
      // INVARIANT ENFORCED:
      //   A PaymentIntent can ONLY credit the wallet belonging to the user who created it.
      //   We verify ownership via PaymentIntent.metadata.userId (set during creation).
      //
      // DEFENSE IN DEPTH:
      //   - Primary: metadata.userId must match session.user.id (REQUIRED)
      //   - Secondary: metadata.walletId must match user's wallet (belt-and-braces)
      //   - Fail-closed: Reject if metadata is missing/malformed (no fail-open path)
      //
      // ═══════════════════════════════════════════════════════════════════════════

      const metaUserId  = paymentIntent.metadata?.userId;
      const metaWalletId = paymentIntent.metadata?.walletId;

      // PRIMARY OWNERSHIP CHECK: userId must match
      if (!metaUserId) {
        // PaymentIntent has no userId metadata → fail closed
        console.error(
          `[P0-01] PaymentIntent ${paymentIntentId} missing userId metadata — REJECTING`
        );
        return NextResponse.json(
          { error: 'Payment intent is not linked to your account' },
          { status: 403 }
        );
      }

      if (metaUserId !== user.id) {
        // userId mismatch → attacker attempting cross-user credit
        console.error(
          `[P0-01] Ownership violation: intent=${paymentIntentId} ` +
          `meta.userId=${metaUserId} caller=${user.id} — REJECTING`
        );
        return NextResponse.json(
          { error: 'Payment intent belongs to a different account' },
          { status: 403 }
        );
      }

      // SECONDARY OWNERSHIP CHECK: walletId must match (if present)
      if (metaWalletId && metaWalletId !== wallet.id) {
        // WalletId mismatch (shouldn't happen if userId matched, but belt-and-braces)
        console.error(
          `[P0-01] Wallet mismatch: intent=${paymentIntentId} ` +
          `meta.walletId=${metaWalletId} callerWallet=${wallet.id} — REJECTING`
        );
        return NextResponse.json(
          { error: 'Payment intent linked to different wallet' },
          { status: 403 }
        );
      }

      // ═══════════════════════════════════════════════════════════════════════════
      // Ownership verified: PaymentIntent.metadata.userId matches authenticated user
      // Safe to proceed with wallet credit
      // ═══════════════════════════════════════════════════════════════════════════
    } catch (stripeErr) {
      console.error('Stripe verification failed:', stripeErr);
      return NextResponse.json(
        { error: 'Payment verification failed' },
        { status: 400 }
      );
    }
    if (!successfulPaymentVerifiedAt) {
      return NextResponse.json({ error: 'Payment success could not be verified' }, { status: 503 });
    }
    
    // A persisted CREDIT alone is not proof that the top-up completed. Compare
    // the credit, optional fee, and ledger entry before acknowledging a replay.
    const { getWalletCreditValidityMonths } = await import('@/lib/services/platform-pricing')
    const validityMonths = await getWalletCreditValidityMonths()
    // This server timestamp is the stable DriveBook observation of successful
    // payment. If another path commits first, its persisted snapshot wins.
    const paymentSucceededAt = successfulPaymentVerifiedAt
    duplicateReplayInput = {
      walletId: wallet.id,
      userId: user.id,
      paymentIntentId,
      paymentIntentCurrency: paymentIntent.currency,
      transactionId: paymentIntent.metadata?.transactionId ?? null,
      expected: parseTopupMetadata(paymentIntent.metadata, paymentIntent.amount_received / 100),
    }
    const replay = await inspectWalletTopupReplayConsistently(duplicateReplayInput)
    if (replay.kind === 'MISMATCH') {
      console.error(`[wallet-add] Reconciliation required for ${paymentIntentId}: ${replay.code}`);
      return NextResponse.json({
        error: 'Existing payment records do not exactly match this top-up. Manual reconciliation is required.',
        code: 'PAYMENT_RECONCILIATION_REQUIRED',
        reason: replay.code,
      }, { status: 409 });
    }
    if (replay.kind === 'EXACT') {
      return exactWalletTopupDuplicateResponse(user.id, replay.walletTransaction)
    }

    const previousBalance = await getWalletBalance(user.id);
    let pendingTxId = paymentIntent.metadata?.transactionId ?? null;

    // Recovery: when transactionId is absent from the PI metadata, search the DB
    // for a matching pending CREDIT row using the PI id that was sealed into the
    // row's metadata by wallet-topup-intent after PI creation.
    // This covers the case where PI metadata loses transactionId but the DB row
    // still carries the PI id — the reviewer's "T16-2" scenario.
    if (!pendingTxId) {
      const recoveredRow = await prisma.walletTransaction.findFirst({
        where: {
          walletId: wallet.id,
          type:     'CREDIT',
          status:   'PENDING',
          metadata: { path: ['stripePaymentIntentId'], equals: paymentIntentId },
        },
        select: { id: true },
      });

      if (recoveredRow) {
        // Found the pending row by PI id — use it as pendingTxId.
        // The service will cross-check DB amounts against PI metadata.
        pendingTxId = recoveredRow.id;
      } else {
        // No matching pending row found by PI id.
        // Parse PI metadata to determine if this is new-format.
        // If new-format without a recoverable pending row, reject for reconciliation.
        const piAmountForCheck = paymentIntent.amount_received / 100;
        let piIsNewFormat = false;
        try {
          const { parseTopupMetadata } = await import('@/lib/services/wallet-topup-fee');
          const metaCheck = parseTopupMetadata(paymentIntent.metadata, piAmountForCheck);
          piIsNewFormat = metaCheck.hasFeeSplit;
        } catch {
          // parseTopupMetadata threw (partial/invalid metadata) → treat as new-format
          piIsNewFormat = true;
        }

        // hasFeeSplit = true means this is a new-format PI with no recoverable pending row
        if (piIsNewFormat) {
          return NextResponse.json({
            error: 'New-format wallet top-up PaymentIntent has no matching pending transaction. Manual reconciliation required.',
            code: 'NEW_FORMAT_NO_PENDING_ROW',
          }, { status: 422 });
        }

        // hasFeeSplit = false → MIGHT be genuine legacy, but only allow if created before policy date.
        // Policy start: 2026-11-05 00:00:00 UTC (1793836800)
        // PIs created on or after this date must be new-format.
        const POLICY_START_UNIX = 1793836800;
        if (paymentIntent.created >= POLICY_START_UNIX) {
          // Created after policy start → should have been new-format but metadata is stripped
          return NextResponse.json({
            error: 'Wallet top-up PaymentIntent created after policy date has no fee metadata and no matching pending transaction. Manual reconciliation required.',
            code: 'POST_POLICY_MISSING_METADATA',
          }, { status: 422 });
        }

        // Genuine legacy PI (created before policy, no fee metadata, no pending row) → allow legacy fallback
      }
    }

    // Fetch policy before the write transaction. Stripe has already been verified;
    // the transaction below contains only local wallet, fee, and ledger writes.
    const confirmation = await withWalletTopupSerializableTransaction({
      db: prisma,
      operationName: 'wallet-topup-credit-fee-ledger',
      run: (tx) => confirmWalletTopupWithLedgerInTx({
        tx,
        confirmation: {
          walletId: wallet.id,
          paymentIntentId,
          piAmountReceived: paymentIntent.amount_received / 100,
          piMeta: paymentIntent.metadata,
          pendingTxId,
          piCreatedAt: paymentIntent.created,
          paymentSucceededAt,
          getValidityMonths: async () => validityMonths,
        },
        userId: user.id,
        paymentIntentCurrency: paymentIntent.currency,
        createdBy: session!.user!.id,
      }),
    })

    if (confirmation.exactReplay && confirmation.replayWalletTransaction) {
      return exactWalletTopupDuplicateResponse(user.id, confirmation.replayWalletTransaction)
    }

    const { walletTxId, creditAmount } = confirmation;

    // Get updated balance after transaction
    const newBalance = await getWalletBalance(user.id);

    // Send wallet top-up receipt — uses WalletTransaction.id as the traceable receipt reference
    try {
      await sendWalletTopUpReceipt({
        customerName: user.name || user.email,
        customerEmail: user.email,
        receiptId: walletTxId,
        paidAt: new Date(),
        amountAdded: creditAmount,              // what goes into the wallet
        walletBalanceBefore: previousBalance.balance,
        walletBalanceAfter: newBalance.balance,
        stripeRef: paymentIntentId,
        paymentMethod: paymentIntentId ? 'Card' : undefined,
      });
    } catch (receiptErr) {
      console.error('Wallet top-up receipt email failed:', receiptErr);
    }

    // Verify ledger balance matches
    const ledgerBalance = await getAccountBalance(
      buildAccount(AccountType.CLIENT_WALLET, user.id)
    );
    
    if (Math.abs(ledgerBalance - newBalance.balance) > 0.01) {
      console.error(
        `[LEDGER MISMATCH] User ${user.id}: Ledger=${ledgerBalance}, Calculated=${newBalance.balance}`
      );
    }

    return NextResponse.json({
      success: true,
      wallet: {
        balance: newBalance.balance,
        totalPaid: newBalance.totalPaid,
        creditsRemaining: newBalance.balance
      },
      transaction: {
        id: walletTxId,
        amount: creditAmount,
        createdAt: new Date()
      },
      ledger: {
        balance: ledgerBalance,
        verified: Math.abs(ledgerBalance - newBalance.balance) < 0.01
      }
    });

  } catch (error) {
    // Unique and serialization errors are concurrency signals only. A duplicate
    // is acknowledged only after a fresh serializable read verifies every effect.
    const uniqueConflict = isWalletUniqueConflict(error)
    const serializationConflict = isSerializableConflict(error)
    if (error instanceof WalletTopupReplayMismatchError) {
      console.error(`[wallet-add] Reconciliation required for ${duplicateReplayInput?.paymentIntentId ?? 'unknown payment'}: ${error.code}`)
      return NextResponse.json({
        error: 'Existing payment records do not exactly match this top-up. Manual reconciliation is required.',
        code: 'PAYMENT_RECONCILIATION_REQUIRED',
        reason: error.code,
      }, { status: 409 })
    }
    if (uniqueConflict || serializationConflict) {
      console.warn('[wallet-add] Financial transaction conflict; verifying persisted effects')
      if (duplicateReplayInput) {
        try {
          const replay = await inspectWalletTopupReplayConsistently(duplicateReplayInput)
          if (replay.kind === 'EXACT') {
            return exactWalletTopupDuplicateResponse(duplicateReplayInput.userId, replay.walletTransaction)
          }
          if (replay.kind === 'MISMATCH' || uniqueConflict) {
            return NextResponse.json({
              error: 'A financial transaction conflict could not be verified as an exact replay. Manual reconciliation is required.',
              code: 'PAYMENT_RECONCILIATION_REQUIRED',
              reason: replay.kind === 'MISMATCH' ? replay.code : `REPLAY_${replay.kind}`,
            }, { status: 409 })
          }
        } catch (verificationError) {
          console.error('Wallet top-up conflict re-verification failed:', verificationError)
          return NextResponse.json({
            error: 'Unable to verify the existing financial records. Manual reconciliation is required.',
            code: 'PAYMENT_RECONCILIATION_REQUIRED',
          }, { status: 503 })
        }
      }
      if (serializationConflict) {
        return NextResponse.json({
          error: 'Wallet top-up transaction could not be serialized. Retry the same request.',
          code: 'WALLET_TOPUP_RETRYABLE_CONFLICT',
        }, { status: 503 })
      }
      return NextResponse.json(
        { error: 'A unique financial record conflict requires reconciliation.', code: 'PAYMENT_RECONCILIATION_REQUIRED' },
        { status: 409 }
      );
    }

    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: 'Validation failed', details: error.errors },
        { status: 400 }
      );
    }
    console.error('Add wallet credits error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
