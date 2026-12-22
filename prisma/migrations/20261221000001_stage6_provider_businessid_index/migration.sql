-- C3-0E Stage 6: forward repair for Provider_businessId_idx.
-- Tracked migration 20261103000001_wla_012_provider_business_fk creates this
-- index; some existing-state databases were reported to lack it. Fail closed if
-- the Provider table or the businessId column is missing; otherwise create the
-- index only when absent, mirroring the schema's @@index([businessId]).
DO $stage6$
BEGIN
  IF to_regclass('public."Provider"') IS NULL THEN
    RAISE EXCEPTION 'Provider table missing; reconcile the migration chain before applying this migration';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Provider' AND column_name = 'businessId'
  ) THEN
    RAISE EXCEPTION 'Provider.businessId column missing; reconcile the migration chain before applying this migration';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'Provider_businessId_idx'
  ) THEN
    RAISE NOTICE 'Stage 6: Provider_businessId_idx already exists; skipping';
  ELSE
    EXECUTE 'CREATE INDEX "Provider_businessId_idx" ON "Provider"("businessId")';
    RAISE NOTICE 'Stage 6: created Provider_businessId_idx';
  END IF;
END;
$stage6$;
