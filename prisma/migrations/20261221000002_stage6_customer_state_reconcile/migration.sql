-- C3-0E Stage 6: converge Customer soft-delete state.
-- The January soft-delete migration (20260115000001) runs before any tracked
-- migration creates the Customer table, and its ALTER/CREATE INDEX statements
-- are unguarded. This tail migration converges final state on both database
-- classes: existing-state databases (table present; guarded statements no-op
-- when already applied) and clean-bootstrap databases, where the August
-- migration recreates Customer and this migration then guarantees the
-- soft-delete columns and both composite indexes. Table creation is
-- intentionally NOT performed here; clean-bootstrap bridging uses the separate
-- disposable-database stub-and-swap orchestration documented with the Stage 6
-- bootstrap strategy.
DO $stage6$
BEGIN
  IF to_regclass('public."Customer"') IS NULL THEN
    RAISE NOTICE 'Stage 6: Customer table absent; nothing to reconcile';
    RETURN;
  END IF;
  EXECUTE 'ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3)';
  EXECUTE 'ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "deletedBy" TEXT';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "Customer_preferredProviderId_deletedAt_idx" ON "Customer"("preferredProviderId", "deletedAt")';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "Customer_email_deletedAt_idx" ON "Customer"("email", "deletedAt")';
  RAISE NOTICE 'Stage 6: Customer soft-delete state reconciled';
END;
$stage6$;
