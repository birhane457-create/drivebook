-- CRIT-2 forward migration: OperationAttempt worker-lease and processor-evidence columns.
--
-- Rationale: the worker lease columns (claimedUntil, claimedByWorkerId) and the
-- processor outcome evidence columns were developed after the original
-- 20261226000000_crit2_core_financial_contract migration was authored. Deploying
-- them by rewriting that already-recorded migration would not work on any
-- database where the original migration is present in _prisma_migrations:
-- Prisma does not re-run a recorded migration merely because its SQL file
-- changed. This forward migration is the delivery mechanism for those columns
-- on such environments, and applies cleanly (guarded, idempotent) on fresh
-- databases that run both migrations in sequence.
--
-- Application to any shared, staging, or production database requires separate
-- explicit authorization.

DO $$
BEGIN
  -- Worker lease fencing columns.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'OperationAttempt' AND column_name = 'claimedUntil') THEN
    ALTER TABLE "OperationAttempt" ADD COLUMN "claimedUntil" timestamptz;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'OperationAttempt' AND column_name = 'claimedByWorkerId') THEN
    ALTER TABLE "OperationAttempt" ADD COLUMN "claimedByWorkerId" text;
  END IF;

  -- Processor outcome evidence columns: persist the observed processor response
  -- at OUTCOME_RECEIVED time so recovery reconstructs the terminal outcome from
  -- durable evidence rather than substituting requested values.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'OperationAttempt' AND column_name = 'processorOutcomeStatus') THEN
    ALTER TABLE "OperationAttempt" ADD COLUMN "processorOutcomeStatus" text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'OperationAttempt' AND column_name = 'processorOutcomeAmountMinorUnits') THEN
    ALTER TABLE "OperationAttempt" ADD COLUMN "processorOutcomeAmountMinorUnits" bigint;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'OperationAttempt' AND column_name = 'processorOutcomeCurrency') THEN
    ALTER TABLE "OperationAttempt" ADD COLUMN "processorOutcomeCurrency" text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'OperationAttempt' AND column_name = 'processorOutcomeFailureReason') THEN
    ALTER TABLE "OperationAttempt" ADD COLUMN "processorOutcomeFailureReason" text;
  END IF;
END $$;
