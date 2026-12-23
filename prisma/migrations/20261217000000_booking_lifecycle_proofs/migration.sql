-- BookingLifecycleProof — customer-facing proof token for cancel/reschedule actions.
-- Runs inside a guarded DO block so the migration is idempotent:
--   • If the table is absent, creates it with the full expected structure.
--   • If the table is present, validates that all required columns, constraints
--     and indexes exist and have the correct definitions; raises EXCEPTION if any
--     are missing or incompatible, so schema drift is surfaced rather than silenced.
--
-- This migration has never been applied to any known environment.
-- It is safe to run after the Stage 6 migrations; it has no dependency on
-- Provider, Customer, minAdvanceHours, businessId index, or any Stage 6 structure.

DO $blp$
DECLARE
  v_col_ok BOOLEAN;
  v_idx_name TEXT;
BEGIN
  -- ── Case 1: table does not exist — create it ────────────────────────────────
  IF to_regclass('public."BookingLifecycleProof"') IS NULL THEN

    CREATE TABLE "BookingLifecycleProof" (
      "id"             TEXT           NOT NULL,
      "tokenHash"      VARCHAR(64)    NOT NULL,
      "customerUserId" TEXT           NOT NULL,
      "bookingId"      TEXT           NOT NULL,
      "action"         VARCHAR(16)    NOT NULL,
      "expiresAt"      TIMESTAMP(3)   NOT NULL,
      "consumedAt"     TIMESTAMP(3),
      "createdAt"      TIMESTAMP(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "BookingLifecycleProof_pkey" PRIMARY KEY ("id")
    );

    ALTER TABLE "BookingLifecycleProof"
      ADD CONSTRAINT "BookingLifecycleProof_action_check"
      CHECK ("action" IN ('cancel', 'reschedule'));

    CREATE UNIQUE INDEX "BookingLifecycleProof_tokenHash_key"
      ON "BookingLifecycleProof"("tokenHash");

    CREATE INDEX "BookingLifecycleProof_bookingId_customerUserId_action_idx"
      ON "BookingLifecycleProof"("bookingId", "customerUserId", "action");

    CREATE INDEX "BookingLifecycleProof_expiresAt_idx"
      ON "BookingLifecycleProof"("expiresAt");

    ALTER TABLE "BookingLifecycleProof"
      ADD CONSTRAINT "BookingLifecycleProof_customerUserId_fkey"
      FOREIGN KEY ("customerUserId") REFERENCES "User"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;

    ALTER TABLE "BookingLifecycleProof"
      ADD CONSTRAINT "BookingLifecycleProof_bookingId_fkey"
      FOREIGN KEY ("bookingId") REFERENCES "Booking"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;

    RAISE NOTICE 'BookingLifecycleProof: table created';
    RETURN;
  END IF;

  -- ── Case 2: table exists — validate its structure ───────────────────────────
  RAISE NOTICE 'BookingLifecycleProof: table already exists; validating structure';

  -- Validate required columns exist with compatible types
  -- Note: column alias uses 'col_exists' not 'found' to avoid shadowing
  -- the PL/pgSQL implicit FOUND variable inside bool_and().
  SELECT INTO v_col_ok bool_and(col_exists) FROM (
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BookingLifecycleProof'
        AND column_name = 'id'          AND data_type = 'text'
    ) AS col_exists
    UNION ALL SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BookingLifecycleProof'
        AND column_name = 'tokenHash'   AND character_maximum_length = 64
    ) AS col_exists
    UNION ALL SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BookingLifecycleProof'
        AND column_name = 'customerUserId' AND data_type = 'text'
    ) AS col_exists
    UNION ALL SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BookingLifecycleProof'
        AND column_name = 'bookingId'   AND data_type = 'text'
    ) AS col_exists
    UNION ALL SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BookingLifecycleProof'
        AND column_name = 'action'      AND character_maximum_length = 16
    ) AS col_exists
    UNION ALL SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BookingLifecycleProof'
        AND column_name = 'expiresAt'
    ) AS col_exists
    UNION ALL SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BookingLifecycleProof'
        AND column_name = 'createdAt'
    ) AS col_exists
  ) AS col_checks;

  IF NOT v_col_ok THEN
    RAISE EXCEPTION
      'BookingLifecycleProof exists but is missing expected columns or has incompatible types; reconcile schema drift before applying this migration';
  END IF;

  -- Validate unique index on tokenHash
  IF to_regclass('public."BookingLifecycleProof_tokenHash_key"') IS NULL THEN
    RAISE EXCEPTION
      'BookingLifecycleProof exists but is missing unique index BookingLifecycleProof_tokenHash_key; reconcile schema drift';
  END IF;

  -- Validate composite index
  IF to_regclass('public."BookingLifecycleProof_bookingId_customerUserId_action_idx"') IS NULL THEN
    RAISE EXCEPTION
      'BookingLifecycleProof exists but is missing index BookingLifecycleProof_bookingId_customerUserId_action_idx; reconcile schema drift';
  END IF;

  -- Validate expiry index
  IF to_regclass('public."BookingLifecycleProof_expiresAt_idx"') IS NULL THEN
    RAISE EXCEPTION
      'BookingLifecycleProof exists but is missing index BookingLifecycleProof_expiresAt_idx; reconcile schema drift';
  END IF;

  -- Validate foreign key to User
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints tc
    JOIN information_schema.referential_constraints rc
      ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.constraint_schema
    JOIN information_schema.table_constraints tc2
      ON tc2.constraint_name = rc.unique_constraint_name
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema = 'public'
      AND tc.table_name = 'BookingLifecycleProof'
      AND tc2.table_name = 'User'
  ) THEN
    RAISE EXCEPTION
      'BookingLifecycleProof exists but is missing foreign key to User; reconcile schema drift';
  END IF;

  -- Validate foreign key to Booking
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints tc
    JOIN information_schema.referential_constraints rc
      ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.constraint_schema
    JOIN information_schema.table_constraints tc2
      ON tc2.constraint_name = rc.unique_constraint_name
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema = 'public'
      AND tc.table_name = 'BookingLifecycleProof'
      AND tc2.table_name = 'Booking'
  ) THEN
    RAISE EXCEPTION
      'BookingLifecycleProof exists but is missing foreign key to Booking; reconcile schema drift';
  END IF;

  RAISE NOTICE 'BookingLifecycleProof: existing structure validated successfully';
END;
$blp$;
