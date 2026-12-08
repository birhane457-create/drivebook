-- Add unique constraint on (businessId, name) for BusinessService.
-- Supports the concurrency-safe upsert in the services API route.
--
-- PRE-DEPLOYMENT CHECK (run on target DB first):
--   SELECT "businessId", LOWER(TRIM("name")), COUNT(*)
--   FROM "BusinessService"
--   GROUP BY 1, 2
--   HAVING COUNT(*) > 1;
-- If this returns rows, resolve duplicates before applying.
--
-- Note: the API normalises incoming service names to lowercase-trimmed.
-- This migration also normalises EXISTING names so the constraint and the
-- upsert key agree.

-- 1. Normalise existing names (lowercase + trim)
UPDATE "BusinessService"
SET "name" = LOWER(TRIM("name"))
WHERE "name" IS DISTINCT FROM LOWER(TRIM("name"));

-- 2. Merge duplicates created by the normalisation: keep the earliest record.
--    Deterministic tie-breaker on id for identical createdAt timestamps so
--    exactly one survivor remains per (businessId, normalisedName).
--    NOTE: configuration fields are NOT merged — the earliest record's
--    configuration wins. Review duplicates before production deployment:
--      SELECT * FROM "BusinessService"
--      WHERE ("businessId", LOWER(TRIM("name"))) IN (
--        SELECT "businessId", LOWER(TRIM("name")) FROM "BusinessService"
--        GROUP BY 1, 2 HAVING COUNT(*) > 1
--      );
DELETE FROM "BusinessService" a
USING "BusinessService" b
WHERE a."businessId" = b."businessId"
  AND LOWER(TRIM(a."name")) = LOWER(TRIM(b."name"))
  AND (a."createdAt" > b."createdAt"
       OR (a."createdAt" = b."createdAt" AND a.id > b.id));

-- 3. Add the unique constraint — DROP both constraint AND index first.
--    db push creates a unique INDEX (not a constraint), so DROP CONSTRAINT
--    alone leaves the index behind and ADD CONSTRAINT collides with 42P07.
ALTER TABLE "BusinessService"
  DROP CONSTRAINT IF EXISTS "BusinessService_businessId_name_key";
DROP INDEX IF EXISTS "BusinessService_businessId_name_key";
ALTER TABLE "BusinessService"
  ADD CONSTRAINT "BusinessService_businessId_name_key"
  UNIQUE ("businessId", "name");

-- 4. Case-insensitive unique index (belt and braces; IF NOT EXISTS = idempotent)
CREATE UNIQUE INDEX IF NOT EXISTS "BusinessService_businessId_name_ci_key"
  ON "BusinessService" ("businessId", LOWER("name"));
