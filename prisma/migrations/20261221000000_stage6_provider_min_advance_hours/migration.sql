-- C3-0E Stage 6: bring Provider.minAdvanceHours into tracked migration history.
-- The column previously existed only via pre-baseline manual DDL compensated by
-- scripts/test-db-drift-alignment.sql (which now also defaults to 2). Schema
-- authority is @default(2) on Provider, BusinessSettings and BusinessService.
-- Guarded so existing databases that already carry the column are untouched.
ALTER TABLE "Provider" ADD COLUMN IF NOT EXISTS "minAdvanceHours" INTEGER NOT NULL DEFAULT 2;
