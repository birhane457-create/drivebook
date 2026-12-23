import Stripe from 'stripe';
import { Decimal } from '@prisma/client/runtime/library';
import { assertStripeObjectLivemode, verifyExpectedPlatformStripeAccount } from '@/lib/services/stripe-account-scope';
import {
  toDecimal,
  toNumber,
  calculatePercentage,
  subtractAmounts,
  roundAmount,
  toFixed,
} from '@/lib/utils/decimal-helpers';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2026-02-25.clover',
});

export { stripe };

interface CreatePaymentIntentParams {
  amount: number | Decimal; // in dollars - accepts Decimal for precision
  providerId?: string; // Optional for wallet purchases
  bookingId?: string; // For booking payments
  transactionId?: string; // For wallet purchases
  walletId?: string; // For wallet purchases
  /**
   * P0-01 FIX: userId of the authenticated user initiating a wallet top-up.
   * Stamped into PaymentIntent metadata so wallet-add can verify ownership:
   * the user submitting the wallet-add request must match the user who created the intent.
   */
  userId?: string;
  customerEmail: string;
  description: string;
  commissionRate?: number; // Per-tier rate from DB ΓÇö falls back to env if not provided
  /**
   * Wallet top-up fee-split metadata.
   * When present, these four fields are stamped into the PI metadata
   * so confirmWalletTopupInTx can verify the breakdown matches the DB record.
   */
  topupAmount?: number;   // wallet credit (before fee)
  platformFee?: number;   // fee kept by DriveBook
  chargeAmount?: number;  // total charged (topupAmount + platformFee)
  feePercent?: number;    // fee rate used
}

interface CreateConnectAccountParams {
  providerId: string;
  email: string;
  name: string;
  phone: string;
}

export class StripeService {
  // commissionRate instance property removed ΓÇö rate is always passed per-call
  // from getCommissionRate() (DB-backed PlatformSettings). No env var fallback needed.

  /**
   * Create a payment intent for a booking or wallet purchase.
   * commissionRate must be passed from getCommissionRate() ΓÇö never rely on a default.
   */
  async createPaymentIntent(params: CreatePaymentIntentParams) {
    const { amount, providerId, bookingId, transactionId, walletId, userId, customerEmail, description, commissionRate, topupAmount, platformFee, chargeAmount, feePercent } = params;

    // Rate must come from DB via getEffectiveCommissionRate(). If somehow omitted, fetch it now.
    let rate = commissionRate;
    if (rate === undefined && providerId) {
      const { getEffectiveCommissionRate } = await import('@/lib/services/platform-pricing');
      const instructor = await import('@/lib/prisma').then(m =>
        m.prisma.provider.findUnique({ where: { id: providerId }, select: { subscriptionTier: true, businessModel: true } })
      );
      // Phase C: SAAS providers get 0% commission; MARKETPLACE get tier rate.
      rate = await getEffectiveCommissionRate(instructor?.subscriptionTier ?? 'BASIC', instructor?.businessModel);
    }
    rate = rate ?? 0;

    // Calculate platform fee using Decimal for exact precision
    const amountDecimal = toDecimal(amount);
    const rateDecimal = toDecimal(rate);
    
    const platformFeeDecimal = providerId 
      ? roundAmount(calculatePercentage(amountDecimal, rateDecimal), 2)
      : toDecimal(0);
    
    const providerPayoutDecimal = providerId 
      ? roundAmount(subtractAmounts(amountDecimal, platformFeeDecimal), 2)
      : toDecimal(0);

    // Convert to numbers for Stripe (cents conversion)
    const amountNum = toNumber(amountDecimal);
    const platformFeeNum = toNumber(platformFeeDecimal);
    const providerPayoutNum = toNumber(providerPayoutDecimal);

    // Convert to cents for Stripe (no floating point errors with Decimal)
    const amountInCents = Math.round(amountNum * 100);

    // Build metadata based on payment type
    const metadata: any = {};
    
    if (bookingId) {
      // Booking payment - use toFixed for exact string representation
      metadata.bookingId = bookingId;
      metadata.providerId = providerId;
      metadata.platformFee = toFixed(platformFeeDecimal, 2);
      metadata.providerPayout = toFixed(providerPayoutDecimal, 2);
      metadata.commissionRate = rate.toFixed(2);
    } else if (transactionId || walletId) {
      // Wallet/package purchase
      if (transactionId) metadata.transactionId = transactionId;
      if (walletId) metadata.walletId = walletId;
      // P0-01 FIX: stamp the authenticated userId so wallet-add can verify ownership.
      // Without this, any user can reuse a succeeded PaymentIntent to credit their wallet.
      if (userId) metadata.userId = userId;
      metadata.type = 'wallet_purchase';
      
      // Wallet top-up fee-split metadata ΓÇö required for new-format validation.
      // confirmWalletTopupInTx rejects PIs missing these fields when the DB row has them.
      if (topupAmount != null) metadata.topupAmount = toFixed(topupAmount, 2);
      if (platformFee != null) metadata.platformFee = toFixed(platformFee, 2);
      if (chargeAmount != null) metadata.chargeAmount = toFixed(chargeAmount, 2);
      if (feePercent != null) metadata.feePercent = feePercent.toFixed(2);
    }

    try {
      const stripeContext = await verifyExpectedPlatformStripeAccount({
        stripe,
        apiKey: process.env.STRIPE_SECRET_KEY,
        expectedAccountId: process.env.STRIPE_EXPECTED_ACCOUNT_ID,
      });
      const paymentIntent = await stripe.paymentIntents.create({
        amount: amountInCents,
        currency: 'aud',
        capture_method: 'automatic',
        ...(customerEmail && customerEmail !== 'customer@example.com' ? { receipt_email: customerEmail } : {}),
        description,
        metadata,
      });
      assertStripeObjectLivemode(paymentIntent.livemode, stripeContext.livemode, 'PaymentIntent');

      return {
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        amount: amountNum,
        platformFee: platformFeeNum,
        providerPayout: providerPayoutNum,
      };
    } catch (error) {
      console.error('Error creating payment intent:', error);
      throw new Error('Failed to create payment intent');
    }
  }

  /**
   * Create a Stripe Connect account for an instructor
   */
  async createConnectAccount(params: CreateConnectAccountParams) {
    const { providerId, email, name, phone } = params;

    try {
      const account = await stripe.accounts.create({
        type: 'express',
        country: 'AU',
        email,
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        business_type: 'individual',
        metadata: {
          providerId,
        },
      });

      return {
        accountId: account.id,
        onboardingUrl: await this.createAccountLink(account.id),
      };
    } catch (error) {
      console.error('Error creating Connect account:', error);
      throw new Error('Failed to create Connect account');
    }
  }

  /**
   * Create an account link for onboarding
   */
  async createAccountLink(accountId: string) {
    try {
      const accountLink = await stripe.accountLinks.create({
        account: accountId,
        refresh_url: `${process.env.NEXTAUTH_URL}/dashboard/profile`,
        return_url: `${process.env.NEXTAUTH_URL}/dashboard/profile?stripe_onboarding=success`,
        type: 'account_onboarding',
      });

      return accountLink.url;
    } catch (error) {
      console.error('Error creating account link:', error);
      throw new Error('Failed to create account link');
    }
  }

  /**
   * Retrieve payment intent
   */
  async getPaymentIntent(paymentIntentId: string) {
    try {
      return await stripe.paymentIntents.retrieve(paymentIntentId);
    } catch (error) {
      console.error('Error retrieving payment intent:', error);
      throw new Error('Failed to retrieve payment intent');
    }
  }

  /**
   * Retrieve payment intent (alias for getPaymentIntent)
   */
  async retrievePaymentIntent(paymentIntentId: string) {
    return this.getPaymentIntent(paymentIntentId);
  }

  /**
   * Create a refund
   */
  async createRefund(paymentIntentId: string, amount?: number | Decimal) {
    try {
      // Convert amount to cents if provided
      let amountInCents: number | undefined;
      if (amount !== undefined) {
        const amountDecimal = toDecimal(amount);
        const amountNum = toNumber(amountDecimal);
        amountInCents = Math.round(amountNum * 100);
      }

      const refund = await stripe.refunds.create({
        payment_intent: paymentIntentId,
        amount: amountInCents,
      });

      return {
        refundId: refund.id,
        amount: refund.amount / 100,
        status: refund.status,
      };
    } catch (error) {
      console.error('Error creating refund:', error);
      throw new Error('Failed to create refund');
    }
  }

  /**
   * Verify webhook signature
   */
  verifyWebhookSignature(payload: string, signature: string): Stripe.Event {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET!;
    
    try {
      return stripe.webhooks.constructEvent(payload, signature, webhookSecret);
    } catch (error) {
      console.error('Webhook signature verification failed:', error);
      throw new Error('Invalid webhook signature');
    }
  }
}

export const stripeService = new StripeService();