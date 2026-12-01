/**
 * SUB-06-A: Provider/Subscription Lifecycle Identity Remediation
 * 
 * Implements Rev 7 design (commit 85f8571d) with:
 * - Universal locking order (Provider → Subscription)
 * - Provider↔Subscription ownership invariant enforcement
 * - Event watermark monotonicity
 * - INV-2 cancellation semantics with manual reactivation exception
 * 
 * CRITICAL ARCHITECTURE:
 * All Stripe API I/O MUST occur BEFORE entering database transaction.
 * Transaction flow: LOCK → RE-READ → DECIDE → MUTATE
 */

import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { logger } from '@/lib/logger';
import { readStripePeriodEnd, readStripePeriodStart } from '@/lib/utils/stripe-dates';

// Type for Prisma transaction client
type PrismaTransaction = Prisma.TransactionClient;

// Subscription states
type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED' | 'INCOMPLETE' | 'INCOMPLETE_EXPIRED' | 'UNPAID';

/**
 * THE single definition of a "current" subscription.
 *
 * Every query that decides whether a subscription can be created, attached,
 * synced, cancelled, or reconciled MUST use this set. Historical rows
 * (EXPIRED, CANCELLED, INCOMPLETE, INCOMPLETE_EXPIRED, UNPAID) are history:
 * they never block a new subscription, are never counted as current, and are
 * never overwritten by a new lifecycle.
 *
 * - TRIAL:   current trial, may or may not have a Stripe ID yet
 * - ACTIVE:  paid, live in Stripe
 * - PAST_DUE: paid, payment retrying
 *
 * Exported so routes, sync, and admin reconciliation share ONE definition.
 */
export const CURRENT_SUBSCRIPTION_STATUSES: readonly string[] = ['TRIAL', 'ACTIVE', 'PAST_DUE'];

/**
 * Result of processSubscriptionEvent
 */
export interface SubscriptionEventResult {
  allowed: boolean;
  reason: string;
  subscriptionId?: string;
  /** Set when a tier downgrade detached the provider's verified custom domain.
   *  The webhook handler must remove this domain from the Vercel project
   *  (external API call — cannot run inside the DB transaction). */
  detachedDomain?: string;
}

/**
 * Lock Provider with FOR UPDATE (universal Writer-7 locking primitive)
 * 
 * All writers (registration, webhook, manual sync, etc.) MUST acquire
 * the Provider lock first to serialize access to the subscription lifecycle.
 * 
 * @param tx - Prisma transaction client
 * @param providerId - Provider ID to lock (when known)
 * @param stripeCustomerId - Stripe customer ID to lock (when Provider ID not yet known)
 * @returns Locked and re-read Provider
 */
export async function lockProvider(
  tx: PrismaTransaction,
  providerId?: string,
  stripeCustomerId?: string
): Promise<any> {
  if (!providerId && !stripeCustomerId) {
    throw new Error('Either providerId or stripeCustomerId must be provided');
  }

  let providers: any[];

  if (providerId) {
    // Lock by Provider ID (registration path)
    providers = await tx.$queryRaw<any[]>`
      SELECT * FROM "Provider"
      WHERE "id" = ${providerId}
      FOR UPDATE
    `;
  } else {
    // Lock by Stripe customer ID (webhook path)
    providers = await tx.$queryRaw<any[]>`
      SELECT * FROM "Provider"
      WHERE "stripeCustomerId" = ${stripeCustomerId}
      FOR UPDATE
    `;
  }

  if (providers.length === 0) {
    throw new Error(
      `Provider not found for ${providerId ? `id: ${providerId}` : `stripeCustomerId: ${stripeCustomerId}`}`
    );
  }

  const provider = providers[0];

  // Re-read locked Provider to get authoritative post-lock state
  const lockedProvider = await tx.provider.findUnique({
    where: { id: provider.id },
  });

  if (!lockedProvider) {
    throw new Error(`Provider disappeared after lock: ${provider.id}`);
  }

  return lockedProvider;
}

/**
 * Create or reuse current/eligible TRIAL subscription (shared registration helper)
 * 
 * CRITICAL INVARIANT: Returns the CURRENT/ELIGIBLE subscription for this Provider.
 * "Current/eligible" means NOT CANCELLED (per Rev 7: TRIAL, ACTIVE, PAST_DUE are current).
 * 
 * Used by:
 * - Production registration route (app/api/register)
 * - Integration tests (SUB-06-A concurrency tests)
 * 
 * Locking order:
 * 1. LOCK Provider (via lockProvider)
 * 2. RE-READ Provider
 * 3. SELECT current/eligible Subscription WHERE providerId AND status != 'CANCELLED'
 * 4. If none exists, CREATE TRIAL
 * 5. If exists, REUSE (webhook may have already attached Stripe ID)
 * 
 * @param tx - Prisma transaction client (SERIALIZABLE isolation)
 * @param providerId - Provider ID to create/reuse subscription for
 * @returns Current/eligible Subscription (either newly created TRIAL or existing)
 */
export async function createOrReuseTrialSubscription(
  tx: PrismaTransaction,
  providerId: string
): Promise<any> {
  // Step 1: Lock Provider (universal Writer-7 locking primitive)
  const lockedProvider = await lockProvider(tx, providerId);

  // Step 2: Find CURRENT/ELIGIBLE subscription for this Provider
  // CRITICAL SECURITY FIX (SUB-01): Check if provider has EVER had a subscription
  // If ANY subscription exists (including CANCELLED), trial has already been used
  // This prevents trial reset exploit via tier changes
  const anyPastSubscription = await tx.subscription.findFirst({
    where: { providerId: lockedProvider.id },
    orderBy: { createdAt: 'asc' }, // Oldest first
  });

  const existingActiveSubscription = await tx.subscription.findFirst({
    where: {
      providerId: lockedProvider.id,
      status: { in: [...CURRENT_SUBSCRIPTION_STATUSES] },
    },
  });

  if (existingActiveSubscription) {
    // Current subscription already exists (may be TRIAL awaiting webhook, or ACTIVE if webhook won race)
    logger.info('Reusing existing subscription for Provider', {
      providerId: lockedProvider.id,
      subscriptionId: existingActiveSubscription.id,
      status: existingActiveSubscription.status,
      hasStripeId: !!existingActiveSubscription.stripeSubscriptionId,
    });
    return existingActiveSubscription;
  }

  // Step 3: Check if trial has already been used
  if (anyPastSubscription) {
    throw new Error('TRIAL_ALREADY_USED: This provider has already used their trial period');
  }

  // Step 4: No current subscription exists and trial never used - create new TRIAL
  const trialDays = Number(process.env.BASIC_TRIAL_DAYS) || 14;
  const trialEndsAt = new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000);

  const newSubscription = await tx.subscription.create({
    data: {
      providerId: lockedProvider.id,
      tier: 'BASIC',
      status: 'TRIAL',
      stripeSubscriptionId: null, // Will be attached by first webhook
      monthlyAmount: 0,
      billingCycle: 'monthly',
      currentPeriodStart: new Date(),
      currentPeriodEnd: trialEndsAt,
      trialEndsAt,
    },
  });

  logger.info('Created new TRIAL subscription for Provider', {
    providerId: lockedProvider.id,
    subscriptionId: newSubscription.id,
  });

  return newSubscription;
}

/**
 * Step 1: Lock Provider and Subscriptions in universal order
 * 
 * CRITICAL: Uses pre-resolved stripeCustomerId (no Stripe API inside transaction)
 * 
 * Correct locking order (Provider-first ownership boundary):
 * 1. Provider (by stripeCustomerId) - SELECT ... FOR UPDATE
 * 2. ALL current/eligible subscriptions for Provider - SELECT ... FOR UPDATE
 *    → Establishes Provider ownership boundary BEFORE acting on incoming Stripe ID
 * 3. Incoming Subscription (by stripeSubscriptionId if exists) - SELECT ... FOR UPDATE
 *    → Locked AFTER Provider ownership established
 * 
 * Returns:
 * - provider: Locked Provider
 * - currentSubscriptions: ALL current/eligible subscriptions for Provider (0, 1, or >1)
 * - subscription: Locked subscription matching incoming Stripe ID (if exists)
 * 
 * CRITICAL INVARIANT: Provider should have EXACTLY ONE current/eligible subscription.
 * If >1 found, this indicates pre-existing invariant violation → FAIL CLOSED.
 * 
 * Uses $queryRaw to execute explicit PostgreSQL FOR UPDATE row locks.
 */
export async function lockProviderAndSubscription(
  tx: PrismaTransaction,
  stripeCustomerId: string,
  stripeSubscriptionId: string
): Promise<{
  provider: any;
  currentSubscriptions: any[];
  subscription: any | null;
}> {
  // Step 1: Lock Provider first (universal locking primitive)
  const provider = await lockProvider(tx, undefined, stripeCustomerId);

  // Step 2: Lock ALL current subscriptions for Provider (ownership boundary)
  // CRITICAL: This establishes the Provider's subscription ownership BEFORE we lock
  // or act on the incoming Stripe ID subscription. Per Rev 7: LOCK → RE-READ → VALIDATE.
  // Uses the SINGLE shared definition of "current" (CURRENT_SUBSCRIPTION_STATUSES):
  // TRIAL, ACTIVE, PAST_DUE. EXPIRED and CANCELLED are history — they must never
  // block a new subscription's first webhook.
  const currentSubscriptionsRaw = await tx.$queryRaw<any[]>`
    SELECT * FROM "Subscription"
    WHERE "providerId" = ${provider.id}
      AND "status" IN (${Prisma.join(CURRENT_SUBSCRIPTION_STATUSES)})
    FOR UPDATE
  `;

  // Re-read locked current subscriptions to get authoritative post-lock state
  const currentSubscriptions = await Promise.all(
    currentSubscriptionsRaw.map(sub =>
      tx.subscription.findUnique({ where: { id: sub.id } })
    )
  );

  // Filter out any nulls (shouldn't happen, but TypeScript safety)
  const validCurrentSubscriptions = currentSubscriptions.filter((sub): sub is NonNullable<typeof sub> => sub !== null);

  // CRITICAL INVARIANT CHECK: Detect existing multiple-current-subscription violation
  if (validCurrentSubscriptions.length > 1) {
    logger.error('CRITICAL INVARIANT VIOLATION: Provider has multiple current subscriptions', {
      providerId: provider.id,
      currentCount: validCurrentSubscriptions.length,
      subscriptionIds: validCurrentSubscriptions.map(s => s.id),
      stripeIds: validCurrentSubscriptions.map(s => s.stripeSubscriptionId),
      statuses: validCurrentSubscriptions.map(s => s.status),
    });
  }

  // Step 3: Lock Subscription by incoming Stripe ID (AFTER Provider ownership established)
  // This is locked LAST because we need to validate it belongs to this Provider
  const subscriptions = await tx.$queryRaw<any[]>`
    SELECT * FROM "Subscription"
    WHERE "stripeSubscriptionId" = ${stripeSubscriptionId}
    FOR UPDATE
  `;

  const subscription = subscriptions.length > 0 ? subscriptions[0] : null;

  // Re-read locked Subscription to get authoritative post-lock state
  const lockedSubscription = subscription
    ? await tx.subscription.findUnique({
        where: { id: subscription.id },
      })
    : null;

  return { provider, currentSubscriptions: validCurrentSubscriptions, subscription: lockedSubscription };
}

/**
 * Step 2: Validate Subscription Identity (INV-6)
 * 
 * After locking, verify exact identity match between locked row and incoming event.
 * 
 * CRITICAL NULL → Stripe ID attachment semantics:
 * - NULL stripeSubscriptionId on TRIAL is legitimate (registration creates TRIAL awaiting first webhook)
 * - First webhook attachment is SAFE because:
 *   1. Provider lock ensures single-customer scope (locked by stripeCustomerId)
 *   2. Business invariant: ONE current/eligible subscription per Provider (enforced by createOrReuseTrialSubscription)
 *   3. TRIAL status: legitimate initial state awaiting first webhook
 *   4. Ownership: Provider ↔ Subscription validated separately (Step 2.5)
 * - Therefore: NULL TRIAL belonging to locked Provider IS the legitimate attachment target
 * 
 * Non-TRIAL subscriptions MUST have Stripe ID (database inconsistency if NULL).
 */
export function validateSubscriptionIdentity(
  lockedSubscription: any | null,
  incomingStripeSubscriptionId: string
): { valid: boolean; reason?: string } {
  if (!lockedSubscription) {
    // New subscription (no existing row), identity implicitly valid
    return { valid: true };
  }

  // CRITICAL: Allow NULL → first Stripe ID attachment (registration TRIAL → webhook)
  // This handles the Writer-7 race where registration creates TRIAL with no Stripe ID,
  // then webhook arrives with the actual Stripe subscription.
  if (lockedSubscription.stripeSubscriptionId === null || 
      lockedSubscription.stripeSubscriptionId === undefined) {
    // First attachment - valid if subscription is in TRIAL status
    if (lockedSubscription.status === 'TRIAL') {
      return { valid: true };
    }
    // Non-TRIAL subscription without Stripe ID is invalid state
    return {
      valid: false,
      reason: 'subscription-missing-stripe-id-invalid-state',
    };
  }

  // Verify exact match for existing Stripe IDs
  if (lockedSubscription.stripeSubscriptionId !== incomingStripeSubscriptionId) {
    return {
      valid: false,
      reason: 'subscription-id-mismatch',
    };
  }

  return { valid: true };
}

/**
 * Step 2.5: Validate Provider↔Subscription Ownership Invariant (CRITICAL)
 * 
 * For existing subscriptions: lockedSubscription.providerId === lockedProvider.id
 * For new subscriptions: ownership established at creation time
 * 
 * FAIL CLOSED on mismatch - indicates database inconsistency.
 */
export function validateProviderSubscriptionOwnership(
  lockedProvider: any,
  lockedSubscription: any | null
): { valid: boolean; reason?: string } {
  if (!lockedSubscription) {
    // New subscription (will be created), ownership established in creation path
    return { valid: true };
  }

  // CRITICAL: Verify Provider owns Subscription
  if (lockedSubscription.providerId !== lockedProvider.id) {
    return {
      valid: false,
      reason: 'provider-subscription-ownership-mismatch',
    };
  }

  return { valid: true };
}

/**
 * Step 3: Policy Decision - Can Transition Subscription State?
 * 
 * Implements:
 * - INV-2: Webhook cancellation semantics (reject non-CANCELLED events after CANCELLED)
 * - INV-3: Watermark monotonicity (reject events older than current watermark)
 * - INV-5: Equal-timestamp ambiguity handling
 * 
 * Uses POST-LOCK state for all decisions.
 */
export async function canTransitionSubscriptionState(
  event: Stripe.Event,
  stripeSub: Stripe.Subscription,
  lockedSubscription: any | null
): Promise<{ allowed: boolean; reason: string }> {
  const incomingStatus = normalizeStripeStatus(stripeSub.status);
  const incomingTimestamp = event.created;

  // New subscription - always allowed
  if (!lockedSubscription) {
    return { allowed: true, reason: 'new-subscription' };
  }

  // INV-2: Webhook cancellation semantics
  // Once CANCELLED by webhook, reject all subsequent non-CANCELLED events
  // (Manual reconciliation is handled separately and exempt from this rule)
  if (lockedSubscription.status === 'CANCELLED' && incomingStatus !== 'CANCELLED') {
    return {
      allowed: false,
      reason: 'inv-2-cancelled-lifecycle-cannot-reactivate-via-webhook',
    };
  }

  // INV-3: Watermark monotonicity - reject events older than current watermark
  const currentWatermark = lockedSubscription.lastWebhookEventTimestamp;
  
  if (currentWatermark !== null && currentWatermark !== undefined) {
    if (incomingTimestamp < currentWatermark) {
      return {
        allowed: false,
        reason: 'inv-3-event-older-than-watermark',
      };
    }

    // INV-5: Equal-timestamp ambiguity
    // Events with same timestamp are ambiguous - preserve in event history but don't mutate
    if (incomingTimestamp === currentWatermark) {
      logger.warn('Equal-timestamp webhook event - preserving in history but not mutating state', {
        stripeSubscriptionId: stripeSub.id,
        eventId: event.id,
        timestamp: incomingTimestamp,
        currentEventId: lockedSubscription.lastWebhookEventId,
      });

      return {
        allowed: false,
        reason: 'inv-5-equal-timestamp-ambiguous',
      };
    }
  }

  // Event is newer - allowed
  return { allowed: true, reason: 'event-newer-than-watermark' };
}

/**
 * Main webhook event processor
 * 
 * Call pattern (per Rev 7):
 *   const stripeCustomerId = await resolveStripeCustomerId(stripeSubscriptionId);
 *   await prisma.$transaction(async (tx) => {
 *     return processSubscriptionEvent(tx, event, stripeCustomerId);
 *   }, { isolationLevel: 'Serializable' });
 */
export async function processSubscriptionEvent(
  tx: PrismaTransaction,
  event: Stripe.Event,
  stripeCustomerId: string
): Promise<SubscriptionEventResult> {
  const subscription = event.data.object as Stripe.Subscription;
  const stripeSubscriptionId = subscription.id;

  // Step 1: Lock Provider, then Provider's current subscriptions, then incoming Stripe ID
  // CRITICAL: Provider ownership boundary established BEFORE incoming subscription locked
  const { provider, currentSubscriptions, subscription: lockedSubscription } = await lockProviderAndSubscription(
    tx,
    stripeCustomerId,
    stripeSubscriptionId
  );

  // CRITICAL INVARIANT ENFORCEMENT: Exactly ONE current/eligible subscription per Provider
  // Detect: 0 (valid - new subscription), 1 (valid - existing), >1 (VIOLATION)
  const currentCount = currentSubscriptions.length;

  if (currentCount > 1) {
    // PRE-EXISTING INVARIANT VIOLATION: Multiple current subscriptions exist
    // FAIL CLOSED: Cannot safely process webhook when invariant is already violated
    // Requires manual reconciliation to resolve which subscription is authoritative
    logger.error('FAIL CLOSED: Multiple current subscriptions detected (invariant violated)', {
      providerId: provider.id,
      currentCount,
      subscriptionIds: currentSubscriptions.map(s => s.id),
      stripeIds: currentSubscriptions.map(s => s.stripeSubscriptionId),
      incomingStripeId: stripeSubscriptionId,
      eventType: event.type,
    });

    return {
      allowed: false,
      reason: 'multiple-current-subscriptions-invariant-violation',
    };
  }

  // Determine target subscription for validation/mutation
  const currentSubscription = currentCount === 1 ? currentSubscriptions[0] : null;

  // Guard: reject a NEW incoming Stripe ID only when the current subscription
  // already has a DIFFERENT Stripe ID attached — meaning this is a genuinely
  // second, competing subscription.
  //
  // An unlinked TRIAL row (stripeSubscriptionId: null) must NOT trigger this
  // guard — it is awaiting its first legitimate webhook attachment.
  //
  // EXPIRED/CANCELLED rows never reach here: they are excluded from
  // currentSubscriptions by CURRENT_SUBSCRIPTION_STATUSES.
  if (currentSubscription && !lockedSubscription && currentSubscription.stripeSubscriptionId !== null) {
    // Current subscription has a Stripe ID, but it doesn't match the incoming one.
    // This is a genuine second subscription attempt — reject it.
    logger.error('CRITICAL: Cannot create second current subscription (conflicting Stripe ID)', {
      providerId: provider.id,
      existingSubscriptionId: currentSubscription.id,
      existingStripeId: currentSubscription.stripeSubscriptionId,
      existingStatus: currentSubscription.status,
      incomingStripeId: stripeSubscriptionId,
      eventType: event.type,
    });

    return {
      allowed: false,
      reason: 'one-current-subscription-invariant-new-stripe-id-rejected',
    };
  }

  // Use lockedSubscription for validation if it exists (incoming Stripe ID matches existing),
  // otherwise use currentSubscription (handles TRIAL → first webhook attachment)
  const targetSubscription = lockedSubscription || currentSubscription;

  // Step 2: Validate identity (using post-lock authoritative state)
  const identityCheck = validateSubscriptionIdentity(targetSubscription, stripeSubscriptionId);

  if (!identityCheck.valid) {
    logger.error('Subscription identity mismatch', {
      lockedId: targetSubscription?.stripeSubscriptionId,
      incomingId: stripeSubscriptionId,
      reason: identityCheck.reason,
    });

    return {
      allowed: false,
      reason: identityCheck.reason!,
    };
  }

  // Step 2.5: Validate Provider↔Subscription ownership (CRITICAL INVARIANT)
  const ownershipCheck = validateProviderSubscriptionOwnership(provider, targetSubscription);

  if (!ownershipCheck.valid) {
    // FAIL CLOSED: Subscription is associated with different Provider
    // This indicates database inconsistency or corruption
    logger.error('Provider-Subscription ownership mismatch (CRITICAL)', {
      lockedProviderId: provider.id,
      subscriptionProviderId: targetSubscription?.providerId,
      stripeSubscriptionId,
      stripeCustomerId,
    });

    return {
      allowed: false,
      reason: ownershipCheck.reason!,
    };
  }

  // Step 3: Policy decision (using post-lock state: targetSubscription)
  const policyResult = await canTransitionSubscriptionState(event, subscription, targetSubscription);

  if (!policyResult.allowed) {
    logger.info('Event rejected by policy', {
      stripeSubscriptionId,
      reason: policyResult.reason,
    });

    return policyResult;
  }

  // Step 4: Conditional mutation
  const newStatus = normalizeStripeStatus(subscription.status);
  const priceItem = subscription.items.data[0];

  // Billing period via the single safe reader (item-level first, root fallback)
  const periodEnd = readStripePeriodEnd(subscription);
  const periodStart = readStripePeriodStart(subscription);

  if (targetSubscription) {
    // Update existing subscription
    // CRITICAL: Attach stripeSubscriptionId if transitioning from TRIAL (NULL → Stripe ID)
    const updateData: any = {
      status: newStatus,
      lastWebhookEventId: event.id,
      lastWebhookEventTimestamp: event.created,
      monthlyAmount: priceItem.price.unit_amount ? priceItem.price.unit_amount / 100 : targetSubscription.monthlyAmount,
      billingCycle: priceItem.price.recurring?.interval === 'year' ? 'annual' : 'monthly',
      currentPeriodEnd: periodEnd ?? targetSubscription.currentPeriodEnd,   // never write Invalid Date
      cancelledAt: newStatus === 'CANCELLED' ? new Date() : targetSubscription.cancelledAt,
    };

    // Attach Stripe subscription ID if this is the first webhook (TRIAL → ACTIVE)
    if (!targetSubscription.stripeSubscriptionId) {
      updateData.stripeSubscriptionId = stripeSubscriptionId;
      logger.info('Attaching Stripe subscription ID to TRIAL subscription', {
        subscriptionId: targetSubscription.id,
        stripeSubscriptionId,
      });
    }

    await tx.subscription.update({
      where: { id: targetSubscription.id },
      data: updateData,
    });

    // Sync Provider status/tier to match the updated subscription
    await tx.provider.update({
      where: { id: provider.id },
      data: {
        subscriptionStatus: newStatus as any,
        subscriptionTier: (updateData.tier ?? targetSubscription.tier) as any,
        stripeCustomerId: stripeCustomerId,
      },
    });

    // Keep the linked Business record's tier in sync with the Provider.
    // getBusinessConfig derives the Business's entitlement surface from
    // Business.subscriptionTier — if this goes stale, UI gates (like the
    // Business Setup custom-domain "Studio+ required" block) show the wrong
    // state even though the Provider is entitled.
    const effectiveTier = (updateData.tier ?? targetSubscription.tier) as string;
    if (provider.businessId) {
      await (tx as any).business.update({
        where: { id: provider.businessId },
        data: { subscriptionTier: effectiveTier as any },
      }).catch(() => { /* Business row may not exist for some providers — non-fatal */ });
    }

    // Entitlement enforcement: a custom domain requires STUDIO or PREMIUM.
    // If this event moved the provider below that line (downgrade), detach
    // the verified domain inside the transaction and report it so the
    // webhook handler can remove it from the Vercel project (external API
    // call — cannot run inside the DB transaction).
    let detachedDomain: string | undefined;
    if (
      !['STUDIO', 'PREMIUM'].includes(effectiveTier) &&
      provider.customDomain &&
      provider.domainVerified
    ) {
      await tx.provider.update({
        where: { id: provider.id },
        data: {
          customDomain: null,
          domainVerified: false,
          domainVerifiedAt: null,
        },
      });
      detachedDomain = provider.customDomain;
      logger.info('Custom domain detached on downgrade below STUDIO', {
        providerId: provider.id,
        detachedDomain,
        effectiveTier,
        eventId: event.id,
      });
    }

    logger.info('Subscription updated', {
      subscriptionId: targetSubscription.id,
      stripeSubscriptionId,
      status: newStatus,
      eventId: event.id,
    });

    return {
      allowed: true,
      reason: 'updated',
      subscriptionId: targetSubscription.id,  // targetSubscription = lockedSubscription ?? currentSubscription
      ...(detachedDomain && { detachedDomain }),
    };
  } else {
    // Create new subscription
    // CRITICAL: Ownership invariant established at creation time
    // providerId MUST use locked Provider's ID (Stripe customer→Provider validated)

    // Derive tier from metadata or price ID
    const tier = await deriveTierFromSubscription(subscription);

    const newSubscription = await tx.subscription.create({
      data: {
        providerId: provider.id,
        stripeSubscriptionId: subscription.id,
        stripeCustomerId: subscription.customer as string,
        tier,
        status: newStatus,
        monthlyAmount: priceItem.price.unit_amount ? priceItem.price.unit_amount / 100 : 0,
        billingCycle: priceItem.price.recurring?.interval === 'year' ? 'annual' : 'monthly',
        currentPeriodStart: periodStart ?? new Date(),            // never write Invalid Date
        currentPeriodEnd:   periodEnd  ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        lastWebhookEventId: event.id,
        lastWebhookEventTimestamp: event.created,
        cancelledAt: newStatus === 'CANCELLED' ? new Date() : null,
      },
    });

    // Sync Provider status/tier to match the newly created subscription
    await tx.provider.update({
      where: { id: provider.id },
      data: {
        subscriptionStatus: newStatus as any,
        subscriptionTier: tier as any,
        stripeCustomerId: subscription.customer as string,
      },
    });

    // Keep the linked Business record's tier in sync (see update-path comment)
    if (provider.businessId) {
      await (tx as any).business.update({
        where: { id: provider.businessId },
        data: { subscriptionTier: tier as any },
      }).catch(() => { /* Business row may not exist — non-fatal */ });
    }

    logger.info('Subscription created', {
      subscriptionId: newSubscription.id,
      stripeSubscriptionId,
      providerId: provider.id,
      status: newStatus,
      eventId: event.id,
    });

    return {
      allowed: true,
      reason: 'created',
      subscriptionId: newSubscription.id,
    };
  }
}

/**
 * Normalize Stripe status to database enum
 * Stripe uses "canceled" (US spelling), DB uses "CANCELLED" (double-L)
 */
function normalizeStripeStatus(status: string): SubscriptionStatus {
  const upper = status.toUpperCase();
  
  // Map Stripe statuses to DB enum
  switch (upper) {
    case 'TRIALING':
      return 'TRIAL';
    case 'CANCELED':
      return 'CANCELLED';
    case 'ACTIVE':
      return 'ACTIVE';
    case 'PAST_DUE':
      return 'PAST_DUE';
    case 'INCOMPLETE':
      return 'INCOMPLETE';
    case 'INCOMPLETE_EXPIRED':
      return 'INCOMPLETE_EXPIRED';
    case 'UNPAID':
      return 'UNPAID';
    default:
      logger.warn(`Unknown Stripe status: ${status}, defaulting to ACTIVE`);
      return 'ACTIVE';
  }
}

/**
 * Derive subscription tier from Stripe subscription metadata or price ID
 */
async function deriveTierFromSubscription(subscription: Stripe.Subscription): Promise<string> {
  // Try metadata first
  if (subscription.metadata?.tier) {
    return subscription.metadata.tier;
  }

  // Fall back to price ID mapping
  const priceId = subscription.items.data[0]?.price?.id;
  if (!priceId) {
    logger.warn('No price ID found in subscription, defaulting to BASIC');
    return 'BASIC';
  }

  const priceToTier: Record<string, string> = {
    [process.env.STRIPE_BASIC_MONTHLY_PRICE_ID || '']: 'BASIC',
    [process.env.STRIPE_BASIC_ANNUAL_PRICE_ID || '']: 'BASIC',
    [process.env.STRIPE_PRO_MONTHLY_PRICE_ID || '']: 'PRO',
    [process.env.STRIPE_PRO_ANNUAL_PRICE_ID || '']: 'PRO',
    [process.env.STRIPE_STUDIO_MONTHLY_PRICE_ID || '']: 'STUDIO',
    [process.env.STRIPE_STUDIO_ANNUAL_PRICE_ID || '']: 'STUDIO',
    [process.env.STRIPE_PREMIUM_MONTHLY_PRICE_ID || '']: 'PREMIUM',
    [process.env.STRIPE_PREMIUM_ANNUAL_PRICE_ID || '']: 'PREMIUM',
  };

  const tier = priceToTier[priceId];
  if (tier) {
    return tier;
  }

  logger.warn(`Unknown price ID: ${priceId}, defaulting to BASIC`);
  return 'BASIC';
}

/**
 * Resolve Stripe customer ID from subscription
 * 
 * MUST be called BEFORE transaction to avoid Stripe API I/O inside transaction.
 */
export async function resolveStripeCustomerId(
  stripe: Stripe,
  stripeSubscriptionId: string
): Promise<string> {
  const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId);
  
  return typeof subscription.customer === 'string'
    ? subscription.customer
    : subscription.customer.id;
}
