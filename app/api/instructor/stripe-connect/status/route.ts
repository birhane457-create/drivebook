import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import Stripe from 'stripe';

export const dynamic = 'force-dynamic';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2026-02-25.clover',
});

/**
 * GET /api/instructor/stripe-connect/status
 *
 * Fetches real-time Stripe Connect account status including:
 * - Account verification status
 * - Outstanding requirements
 * - Charges/payouts enabled status
 * - Deadline for completing requirements
 *
 * This solves CONNECT-07 from the audit - no real-time status checking.
 */
export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.providerId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const provider = await prisma.provider.findUnique({
      where: { id: session.user.providerId },
      select: {
        id: true,
        stripeAccountId: true,
      },
    });

    if (!provider) {
      return NextResponse.json({ error: 'Provider not found' }, { status: 404 });
    }

    if (!provider.stripeAccountId) {
      return NextResponse.json({
        connected: false,
        message: 'No Stripe account connected yet',
      });
    }

    // Fetch real-time account details from Stripe
    const account = await stripe.accounts.retrieve(provider.stripeAccountId);

    const response = {
      connected: true,
      stripeAccountId: account.id,
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
      detailsSubmitted: account.details_submitted,
      
      // Requirements
      currentlyDue: account.requirements?.currently_due || [],
      eventuallyDue: account.requirements?.eventually_due || [],
      pastDue: account.requirements?.past_due || [],
      pendingVerification: account.requirements?.pending_verification || [],
      disabled_reason: account.requirements?.disabled_reason || null,
      current_deadline: account.requirements?.current_deadline || null,
      
      // Status summary
      isComplete: (
        account.details_submitted &&
        account.charges_enabled &&
        account.payouts_enabled &&
        (!account.requirements?.currently_due || account.requirements.currently_due.length === 0)
      ),
      
      // Requirements summary message
      requirementsSummary: account.requirements?.currently_due?.length 
        ? `${account.requirements.currently_due.length} requirement(s) outstanding`
        : account.requirements?.eventually_due?.length
          ? `Account verified, but ${account.requirements.eventually_due.length} requirement(s) will be needed eventually`
          : 'Account fully verified',
    };

    return NextResponse.json(response);
  } catch (error: any) {
    console.error('Stripe Connect status error:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to fetch account status' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/instructor/stripe-connect/status
 * 
 * Creates a new account link for continuing onboarding when requirements are outstanding
 */
export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.providerId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const provider = await prisma.provider.findUnique({
      where: { id: session.user.providerId },
      select: { stripeAccountId: true },
    });

    if (!provider?.stripeAccountId) {
      return NextResponse.json({ error: 'No Stripe account found' }, { status: 404 });
    }

    const baseUrl = process.env.NEXTAUTH_URL || 'http://localhost:3000';

    // Generate a new onboarding link (for continuing incomplete setup)
    const accountLink = await stripe.accountLinks.create({
      account: provider.stripeAccountId,
      refresh_url: `${baseUrl}/dashboard/settings/payout?stripe=refresh`,
      return_url: `${baseUrl}/dashboard/settings/payout?stripe=success`,
      type: 'account_onboarding',
    });

    return NextResponse.json({ url: accountLink.url });
  } catch (error: any) {
    console.error('Stripe Connect continue setup error:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to create setup link' },
      { status: 500 }
    );
  }
}
