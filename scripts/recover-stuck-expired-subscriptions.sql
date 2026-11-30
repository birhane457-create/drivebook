-- SUB-02 Fix: Recover 13 providers stuck with EXPIRED status
-- Run this AFTER deploying the route.ts fix
-- This converts EXPIRED subscriptions to CANCELLED so providers can upgrade again

BEGIN;

-- Show current EXPIRED subscriptions before recovery
SELECT 
  "id",
  "providerId",
  "tier",
  "status",
  "stripeSubscriptionId",
  "createdAt",
  "currentPeriodEnd",
  EXTRACT(DAY FROM NOW() - "currentPeriodEnd") as "daysExpired"
FROM "Subscription"
WHERE "status" = 'EXPIRED'
ORDER BY "currentPeriodEnd" ASC;

-- Convert EXPIRED to CANCELLED
UPDATE "Subscription"
SET 
  "status" = 'CANCELLED',
  "updatedAt" = NOW()
WHERE "status" = 'EXPIRED'
  AND "stripeSubscriptionId" IS NOT NULL;

-- Show updated subscriptions
SELECT 
  "id",
  "providerId",
  "tier",
  "status",
  "stripeSubscriptionId",
  "createdAt",
  "currentPeriodEnd",
  "updatedAt"
FROM "Subscription"
WHERE "id" IN (
  SELECT "id" FROM "Subscription" WHERE "status" = 'CANCELLED' AND "updatedAt" > NOW() - INTERVAL '1 minute'
);

COMMIT;

-- After this:
-- - 13 providers can now create new subscriptions via /api/instructor/subscription
-- - Their old EXPIRED subscriptions are properly archived as CANCELLED
-- - No trial reset (SUB-01 fix prevents that)
