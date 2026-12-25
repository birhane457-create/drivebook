import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { pingCronHealth, failCronHealth } from '@/lib/services/cron-health';
import { acquireAuthLock } from '@/lib/db/advisory-lock';

export const dynamic = 'force-dynamic';

/**
 * Trial Expiry Check Cron Job
 *
 * Purpose: Mark TRIAL subscriptions as EXPIRED when trialEndsAt date passes
 * Schedule: Daily (via external cron or internal interval)
 * Behavior:
 *   - Find all subscriptions: status='TRIAL' AND trialEndsAt < now
 *   - Update subscription: status='EXPIRED'
 *   - Update instructor: subscriptionTier='BASIC' (revert to free tier)
 *   - Create audit log
 *   - Return count of subscriptions expired
 */

export async function GET(req: NextRequest) {
  const startTime = Date.now();

  // Auth: CRON_SECRET Bearer token only.
  // x-vercel-cron header is not used for authentication — any HTTP caller can send it.
  const authHeader = req.headers.get('authorization');
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const now = new Date();

    // Find all expired trials
    const expiredTrials = await prisma.subscription.findMany({
      where: {
        status: 'TRIAL',
        trialEndsAt: { lt: now },
      },
      include: {
        provider: {
          select: { id: true, name: true, userId: true },
        },
      },
    });

    if (expiredTrials.length === 0) {
      await pingCronHealth('check-trial-expiry');
      return NextResponse.json({
        success: true,
        count: 0,
        message: 'No expired trials to process',
        duration: `${Date.now() - startTime}ms`,
      });
    }

    // Mark each trial as expired and revert instructor to BASIC tier
    const updated: any[] = [];
    const skipped: string[] = [];
    const auditLogs: any[] = [];

    for (const trial of expiredTrials) {
      try {
        // SUB-06-A + SUB-12-A COMBINED FIX:
        // 1. Advisory lock (CRIT-1): serialize with all authorization writers
        // 2. Provider FOR UPDATE lock (SUB-06-A): serialize with webhooks
        // 3. CAS-guarded Subscription update (SUB-12-A): atomic trial → expired conversion
        // 4. Provider mutation only if CAS succeeded (both patterns cooperating)
        //
        // Race protection:
        // - Advisory lock serializes with concurrent lifecycle mutations and webhook handlers
        // - Provider lock serializes with concurrent webhook handlers (row-level)
        // - CAS guard detects if webhook already converted TRIAL → ACTIVE
        // - Provider mutation skipped if CAS fails (no overwrite)
        //
        // Pattern: advisory lock → Provider FOR UPDATE → CAS updateMany → conditional Provider mutation
        const result = await prisma.$transaction(async (tx) => {
          // Step 1: Plain SELECT for businessId (no FOR UPDATE)
          const providerMeta = await tx.provider.findUnique({
            where: { id: trial.providerId },
            select: { businessId: true },
          });
          // Step 2: Advisory lock — business first (if set), then provider
          // Null businessId: acquire provider lock only (no business records to protect)
          await acquireAuthLock(tx, { businessId: providerMeta?.businessId, providerId: trial.providerId });

          // Step 3: FOR UPDATE row lock (existing SUB-06-A pattern)
          // Uses lockProvider() which issues $queryRaw SELECT ... FOR UPDATE
          // This serializes with concurrent webhook handlers that also lock Provider first
          const { lockProvider } = await import('@/lib/services/subscription-lifecycle');
          const lockedProvider = await lockProvider(tx, trial.providerId);

          if (!lockedProvider) {
            // Provider deleted between query and lock — skip
            return null;
          }

          // Step 2: CAS-guarded Subscription expiry (SUB-12-A pattern)
          // Only expires if subscription is STILL in TRIAL status
          const expireResult = await tx.subscription.updateMany({
            where: {
              id: trial.id,
              status: 'TRIAL',          // Atomic guard: only expire if still TRIAL
              trialEndsAt: { lt: now }, // Re-confirm expiry inside transaction
            },
            data: { status: 'EXPIRED' },
          });

          if (expireResult.count === 0) {
            // CAS failed: Row was already converted to ACTIVE/PAST_DUE by a concurrent
            // webhook, or another cron invocation already expired it.
            // Provider lock ensured we saw the authoritative state.
            // Do not touch provider — return null to skip.
            return null;
          }

          // Step 3: Provider mutation (locked, CAS succeeded)
          // Safe to revert provider to BASIC — Provider already locked, Subscription
          // verified still TRIAL before expiry.
          const updatedInstructor = await tx.provider.update({
            where: { id: trial.providerId },
            data: {
              subscriptionTier: 'BASIC',
              subscriptionStatus: 'EXPIRED',
            },
          });

          return { updatedSub: { id: trial.id, status: 'EXPIRED' }, updatedInstructor };
        }, { timeout: 30000 });

        if (result === null) {
          // Skipped — CAS detected concurrent conversion or deletion
          skipped.push(trial.id);
          continue;
        }

        updated.push(result);

        // Create audit log
        try {
          await prisma.auditLog.create({
            data: {
              action: 'SUBSCRIPTION_TRIAL_EXPIRED',
              actorId: 'SYSTEM',
              actorRole: 'SYSTEM',
              targetType: 'SUBSCRIPTION',
              targetId: trial.id,
              success: true,
              metadata: {
                providerId: trial.providerId,
                instructorName: trial.provider.name,
                subscriptionId: trial.id,
                previousTier: trial.tier,
                newTier: 'BASIC',
                trialEndsAt: trial.trialEndsAt,
                expiredAt: now,
              } as any,
            },
          });
        } catch (auditErr) {
          console.error(`Failed to create audit log for subscription ${trial.id}:`, auditErr);
        }
      } catch (updateErr) {
        console.error(`Failed to expire trial ${trial.id}:`, updateErr);
      }
    }

    await pingCronHealth('check-trial-expiry');

    return NextResponse.json({
      success: true,
      count: updated.length,
      skipped: skipped.length,
      message: `Expired ${updated.length} trial subscription(s)${skipped.length > 0 ? `, skipped ${skipped.length} already-converted` : ''}`,
      details: updated.map((u) => ({
        subscriptionId: u.updatedSub.id,
        providerId: u.updatedInstructor.id,
        instructorName: u.updatedInstructor.name,
      })),
      skippedIds: skipped,
      duration: `${Date.now() - startTime}ms`,
    });
  } catch (error) {
    console.error('Trial expiry check failed:', error);
    await failCronHealth('check-trial-expiry', error);

    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        duration: `${Date.now() - startTime}ms`,
      },
      { status: 500 }
    );
  }
}
