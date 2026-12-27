-- CRIT-2 Contract A — RefundIntent, ownership ledger, dispatch observations,
-- exposure capacity/investigation split, and append-only ledger enforcement.
--
-- Additive and guarded throughout; safe to re-apply. Application to any shared,
-- staging, or production database requires separate explicit authorization.

DO $$
BEGIN
  -- ── RefundIntent ────────────────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'RefundIntent') THEN
    CREATE TABLE "RefundIntent" (
      "id" text PRIMARY KEY,
      "intentKey" text NOT NULL UNIQUE,
      "activeIdempotencyKey" text,
      "paymentIntentId" text NOT NULL,
      "bookingId" text,
      "originalTransactionId" text,
      "issuerKind" text NOT NULL,
      "amountMinorUnits" bigint NOT NULL,
      "currency" text NOT NULL,
      "intentStatus" text NOT NULL DEFAULT 'RESERVED',
      "capacityOwner" text NOT NULL DEFAULT 'LEGACY_EXPOSURE',
      "coreOperationId" text,
      "stripeRefundId" text,
      "dispatchState" text NOT NULL DEFAULT 'IDLE',
      "dispatchEpoch" integer NOT NULL DEFAULT 0,
      "dispatchAttempts" integer NOT NULL DEFAULT 0,
      "firstDispatchedAt" timestamptz,
      "replayWindowExpiresAt" timestamptz,
      "claimedByWorkerId" text,
      "claimedUntil" timestamptz,
      "failureClass" text,
      "failureEvidence" jsonb,
      "reconcileAttestation" jsonb,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      "resolvedAt" timestamptz,
      CONSTRAINT "RefundIntent_status_check"
        CHECK ("intentStatus" IN ('RESERVED','DISPATCHED','RECORDED','REJECTED_DEFINITIVE','UNKNOWN_OUTCOME','ABANDONED')),
      CONSTRAINT "RefundIntent_owner_check"
        CHECK ("capacityOwner" IN ('LEGACY_EXPOSURE','CORE_RESERVATION','CONFIRMED_ALLOCATION','RELEASED')),
      CONSTRAINT "RefundIntent_dispatch_state_check"
        CHECK ("dispatchState" IN ('IDLE','IN_FLIGHT','RETURNED','RECONCILING')),
      CONSTRAINT "RefundIntent_epoch_check" CHECK ("dispatchEpoch" >= 0),
      CONSTRAINT "RefundIntent_attempts_check" CHECK ("dispatchAttempts" >= 0)
    );
    CREATE INDEX "RefundIntent_pi_status_idx"
      ON "RefundIntent" ("paymentIntentId","intentStatus");
    CREATE INDEX "RefundIntent_operation_idx"
      ON "RefundIntent" ("coreOperationId");
    CREATE INDEX "RefundIntent_dispatch_state_idx"
      ON "RefundIntent" ("dispatchState","claimedUntil");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'RefundIntent' AND column_name = 'activeIdempotencyKey') THEN
    ALTER TABLE "RefundIntent" ADD COLUMN "activeIdempotencyKey" text;
  END IF;

  -- ── RefundCapacityOwnershipEvent (append-only ledger) ────────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'RefundCapacityOwnershipEvent') THEN
    CREATE TABLE "RefundCapacityOwnershipEvent" (
      "id" text PRIMARY KEY,
      "intentKey" text NOT NULL,
      "sequence" integer NOT NULL,
      "previousOwner" text,
      "newOwner" text NOT NULL,
      "capacityArtifactId" text,
      "operationId" text,
      "transitionReason" text NOT NULL,
      "dispatchEpoch" integer NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "RefundCapacityOwnershipEvent_owner_enum_check"
        CHECK ("newOwner" IN ('LEGACY_EXPOSURE','CORE_RESERVATION','CONFIRMED_ALLOCATION','RELEASED')),
      CONSTRAINT "RefundCapacityOwnershipEvent_prev_enum_check"
        CHECK ("previousOwner" IS NULL OR "previousOwner" IN ('LEGACY_EXPOSURE','CORE_RESERVATION','CONFIRMED_ALLOCATION','RELEASED')),
      CONSTRAINT "RefundCapacityOwnershipEvent_initial_null_prev_check"
        CHECK (
          ("previousOwner" IS NULL AND "transitionReason" = 'PHASE1_CREATE')
          OR ("previousOwner" IS NOT NULL AND "transitionReason" <> 'PHASE1_CREATE')
        ),
      CONSTRAINT "RefundCapacityOwnershipEvent_sequence_check" CHECK ("sequence" >= 1)
    );
    CREATE UNIQUE INDEX "RefundCapacityOwnershipEvent_intent_seq_unique"
      ON "RefundCapacityOwnershipEvent" ("intentKey","sequence");
  END IF;

  -- Additional CHECK guards for pre-existing ledger rows after additive column
  -- introduction paths (no-op on fresh databases).
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'RefundCapacityOwnershipEvent' AND column_name = 'transitionReason') THEN
    ALTER TABLE "RefundCapacityOwnershipEvent" ADD COLUMN "transitionReason" text NOT NULL DEFAULT 'PHASE1_CREATE';
  END IF;

  -- ── RefundDispatchObservation (append-only late results) ────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'RefundDispatchObservation') THEN
    CREATE TABLE "RefundDispatchObservation" (
      "id" text PRIMARY KEY,
      "intentKey" text NOT NULL,
      "epoch" integer NOT NULL,
      "stripeRefundId" text,
      "refundStatus" text,
      "amountMinorUnits" bigint,
      "currency" text,
      "rawSummary" jsonb,
      "observedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "RefundDispatchObservation_epoch_check" CHECK ("epoch" >= 0)
    );
    CREATE UNIQUE INDEX "RefundDispatchObservation_intent_epoch_unique"
      ON "RefundDispatchObservation" ("intentKey","epoch");
  END IF;

  -- ── Exposure capacity/investigation split + source identity ─────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'AnchorUnresolvedExposure' AND column_name = 'capacityState') THEN
    ALTER TABLE "AnchorUnresolvedExposure" ADD COLUMN "capacityState" text NOT NULL DEFAULT 'ACTIVE';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'AnchorUnresolvedExposure' AND column_name = 'investigationState') THEN
    ALTER TABLE "AnchorUnresolvedExposure" ADD COLUMN "investigationState" text NOT NULL DEFAULT 'OPEN';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'AnchorUnresolvedExposure' AND column_name = 'sourceKind') THEN
    ALTER TABLE "AnchorUnresolvedExposure" ADD COLUMN "sourceKind" text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'AnchorUnresolvedExposure' AND column_name = 'failureClass') THEN
    ALTER TABLE "AnchorUnresolvedExposure" ADD COLUMN "failureClass" text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'AnchorUnresolvedExposure' AND column_name = 'disposition') THEN
    ALTER TABLE "AnchorUnresolvedExposure" ADD COLUMN "disposition" text;
  END IF;

  CREATE UNIQUE INDEX IF NOT EXISTS "AnchorUnresolvedExposure_anchor_ref_unique"
    ON "AnchorUnresolvedExposure" ("anchorId","observedEvidenceReference");

  -- ── Append-only enforcement for the ownership ledger ───────────────────
  CREATE OR REPLACE FUNCTION refuse_refund_ownership_event_mutation() RETURNS trigger AS $fn$
  BEGIN
    RAISE EXCEPTION 'RefundCapacityOwnershipEvent is append-only';
  END $fn$ LANGUAGE plpgsql;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                 JOIN pg_class c ON c.oid = t.tgrelid
                 WHERE t.tgname = 'refund_ownership_event_no_update'
                   AND c.relname = 'RefundCapacityOwnershipEvent') THEN
    CREATE TRIGGER refund_ownership_event_no_update
      BEFORE UPDATE ON "RefundCapacityOwnershipEvent"
      FOR EACH ROW EXECUTE FUNCTION refuse_refund_ownership_event_mutation();
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                 JOIN pg_class c ON c.oid = t.tgrelid
                 WHERE t.tgname = 'refund_ownership_event_no_delete'
                   AND c.relname = 'RefundCapacityOwnershipEvent') THEN
    CREATE TRIGGER refund_ownership_event_no_delete
      BEFORE DELETE ON "RefundCapacityOwnershipEvent"
      FOR EACH ROW EXECUTE FUNCTION refuse_refund_ownership_event_mutation();
  END IF;
END $$;
