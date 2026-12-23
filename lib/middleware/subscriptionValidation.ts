/**
 * Subscription Validation Middleware
 *
 * Policy:
 * - ACTIVE or TRIAL (not expired) ΓåÆ full access
 * - TRIAL expired / CANCELLED / EXPIRED / PAST_DUE ΓåÆ READ-ONLY access
 *   Instructors can view all their historical data but cannot create or modify anything.
 *   This is required by Australian Privacy Act principles ΓÇö data must remain accessible.
 * - No instructor record ΓåÆ FAIL CLOSED (read-only access)
 *   Preserves ability to view historical data if Provider record is missing,
 *   but denies write operations to prevent unrestricted access if database relationship is broken.
 *
 * "Read-only" means:
 *   Γ£à GET all dashboard pages (bookings, clients, earnings, analytics, documents)
 *   Γ£à Download receipts and exports
 *   Γ¥î POST/PUT/PATCH/DELETE on any instructor resource
 *   Γ¥î Public booking page hidden from search
 *   Γ¥î New bookings, new clients, settings changes
 */

import { prisma } from '@/lib/prisma';

export type SubscriptionAccess =
  | { valid: true; readOnly: false }
  | { valid: true; readOnly: true; reason: string; status: string }
  | { valid: false; message: string; status?: string };

/**
 * Check subscription access for an instructor user.
 * Returns full access, read-only access, or no access.
 */
export async function checkSubscriptionAccess(userId: string, db: any = prisma): Promise<SubscriptionAccess> {
  try {
    const instructor = await db.provider.findUnique({
      where: { userId },
      select: {
        subscriptionStatus: true,
        trialEndsAt: true,
        businessModel: true,     // Added for SaaS bypass
        paymentMode: true,       // Added for SaaS bypass
      },
    });

    if (!instructor) {
      // CRITICAL FIX: Fail closed for missing Provider record
      // Deny write operations when Provider record cannot be found
      // This prevents unrestricted access if the database relationship is broken
      return { 
        valid: true, 
        readOnly: true,
        reason: 'Provider record not found. Read-only access granted for data retrieval.',
        status: 'PROVIDER_MISSING'
      };
    }

    const { subscriptionStatus, trialEndsAt, businessModel, paymentMode } = instructor;

    // TEMPORARY FIX: SaaS providers bypass subscription checks
    // Full FREE/PREMIUM tier system to be implemented per SUBSCRIPTION-MANAGEMENT-AUDIT.md
    // CRITICAL: Must validate consistent businessModel + paymentMode combination
    if (businessModel === 'SAAS' && paymentMode === 'DIRECT') {
      // Validated SaaS provider with direct payments
      return { valid: true, readOnly: false };
    }
    
    // Guard against inconsistent state (e.g., MARKETPLACE with DIRECT payment)
    if (businessModel === 'MARKETPLACE' && paymentMode === 'DIRECT') {
      console.error('[SUBSCRIPTION] Inconsistent state: MARKETPLACE provider with DIRECT payment', { userId });
      // Fail safe: require valid subscription for inconsistent state
      // Fall through to normal subscription checks
    }

    // Active trial ΓÇö check expiry (MARKETPLACE only)
    if (subscriptionStatus === 'TRIAL') {
      const trialExpired = trialEndsAt && new Date(trialEndsAt) < new Date();
      if (!trialExpired) {
        return { valid: true, readOnly: false };
      }
      // Trial expired ΓåÆ read-only
      return {
        valid: true,
        readOnly: true,
        reason: 'Your free trial has expired. Subscribe to create new bookings and accept students.',
        status: 'TRIAL_EXPIRED',
      };
    }

    // Paid active subscription
    if (subscriptionStatus === 'ACTIVE') {
      return { valid: true, readOnly: false };
    }

    // All other states ΓåÆ read-only (not blocked)
    const reasons: Record<string, string> = {
      PAST_DUE:  'Your payment is past due. Update your payment method to resume full access.',
      CANCELLED: 'Your subscription is cancelled. Resubscribe to create new bookings.',
      EXPIRED:   'Your subscription has expired. Renew to resume full access.',
    };

    return {
      valid: true,
      readOnly: true,
      reason: reasons[subscriptionStatus] ?? 'Your subscription is inactive. Subscribe to resume full access.',
      status: subscriptionStatus,
    };
  } catch (error) {
    console.error('[SUBSCRIPTION] Database error during subscription check:', error);
    // CRITICAL FIX: Fail closed on DB error - grant read-only access, not full access
    // This prevents unrestricted write access when database is unreachable
    return {
      valid: true,
      readOnly: true,
      reason: 'Unable to verify subscription status. Please try again in a moment.',
      status: 'DB_ERROR',
    };
  }
}

/**
 * Convenience: returns true if the instructor has full (non-read-only) access.
 * Use this in API route POST/PUT/PATCH/DELETE handlers.
 * NOTE: This checks subscription only. For booking creation, also check approvalStatus separately.
 *
 * Usage:
 *   const access = await requireActiveSubscription(session!.user!.id)
 *   if (!access.valid) return NextResponse.json({ error: access.message }, { status: 403 })
 */
export async function requireActiveSubscription(userId: string, db: any = prisma): Promise<{
  valid: boolean;
  status?: string;
  message?: string;
}> {
  const access = await checkSubscriptionAccess(userId, db);

  if (!access.valid) {
    return { valid: false, message: (access as any).message };
  }

  if (access.readOnly) {
    return {
      valid: false,
      status: access.status,
      message: access.reason,
    };
  }

  return { valid: true };
}

/**
 * Legacy: kept for backward compatibility with the old redirect-based approach.
 * Now returns null (no redirect) ΓÇö read-only is handled at the layout level.
 */
export async function validateSubscription(): Promise<null> {
  return null;
}