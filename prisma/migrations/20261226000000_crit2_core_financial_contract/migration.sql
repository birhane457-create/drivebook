-- CRIT-2 Core Financial Contract — Revision 2.1.2 (ratified)
-- Guarded, additive-only DDL. Safe to re-run. Application to any shared,
-- staging, or production database requires separate explicit authorization.

DO $$
BEGIN
  -- ── Registries ──────────────────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialDomainRegistry') THEN
    CREATE TABLE "FinancialDomainRegistry" (
      "sourceDomain" text PRIMARY KEY,
      "enabled" boolean NOT NULL DEFAULT true,
      "permittedOperationTypes" jsonb NOT NULL DEFAULT '[]',
      "permittedCallerScopes" jsonb NOT NULL DEFAULT '[]',
      "mandatoryConsumers" jsonb NOT NULL DEFAULT '[]',
      "mandatoryConsumerSetVersion" integer NOT NULL DEFAULT 1,
      "policyVersion" text NOT NULL DEFAULT '1',
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "FinancialDomainRegistry_status_check"
        CHECK ("enabled" IN (true, false))
    );
    INSERT INTO "FinancialDomainRegistry"
      ("sourceDomain", "permittedOperationTypes", "permittedCallerScopes", "mandatoryConsumers")
    VALUES
      ('driving_marketplace',
       '["booking_cancellation","admin_transaction_refund","expired_payment","checkout_rejection","cancellation_approval"]',
       '["admin_route","public_route","webhook_service","hybrid_dispatcher"]',
       '["driving_financial_projection"]'),
      ('tradie_saas', '[]', '["admin_route","public_route","webhook_service"]', '[]');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialCallerScope') THEN
    CREATE TABLE "FinancialCallerScope" (
      "callerScope" text PRIMARY KEY,
      "enabled" boolean NOT NULL DEFAULT true,
      "description" text,
      "createdAt" timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO "FinancialCallerScope" ("callerScope") VALUES
      ('admin_route'), ('public_route'), ('webhook_service'), ('hybrid_dispatcher');
  END IF;

  -- ── Anchor and capture ledger ───────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialAnchor') THEN
    CREATE TABLE "FinancialAnchor" (
      "id" text PRIMARY KEY,
      "processorScopeKey" text NOT NULL,
      "processor" text NOT NULL,
      "platformAccount" text NOT NULL,
      "connectedAccount" text,
      "environment" text NOT NULL,
      "adapterId" text NOT NULL,
      "adapterVersion" text NOT NULL,
      "paymentReferenceType" text NOT NULL,
      "paymentReferenceId" text NOT NULL,
      "currency" text NOT NULL,
      "currencyExponent" integer NOT NULL,
      "currencyExponentSource" text,
      "currencyRuleVersion" text,
      "capturedMinorUnits" bigint NOT NULL DEFAULT 0,
      "historyStatus" text NOT NULL DEFAULT 'UNRECONCILED',
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "FinancialAnchor_history_check"
        CHECK ("historyStatus" IN ('UNRECONCILED','RECONCILING','CONFIRMED','BLOCKED'))
    );
    CREATE UNIQUE INDEX "FinancialAnchor_scope_ref_unique"
      ON "FinancialAnchor" ("processorScopeKey", "paymentReferenceType", "paymentReferenceId");
    CREATE INDEX "FinancialAnchor_history_idx" ON "FinancialAnchor" ("historyStatus");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialCapture') THEN
    CREATE TABLE "FinancialCapture" (
      "id" text PRIMARY KEY,
      "anchorId" text NOT NULL REFERENCES "FinancialAnchor"("id"),
      "processorScopeKey" text NOT NULL,
      "processorCaptureReferenceType" text NOT NULL,
      "processorCaptureReferenceId" text NOT NULL,
      "amountMinorUnits" bigint NOT NULL,
      "currency" text NOT NULL,
      "captureStatus" text NOT NULL DEFAULT 'CONFIRMED',
      "capturedAt" timestamptz NOT NULL DEFAULT now(),
      "evidenceReference" text,
      CONSTRAINT "FinancialCapture_status_check"
        CHECK ("captureStatus" IN ('CONFIRMED','PENDING','FAILED'))
    );
    CREATE UNIQUE INDEX "FinancialCapture_scope_unique"
      ON "FinancialCapture" ("processorScopeKey", "processorCaptureReferenceType", "processorCaptureReferenceId");
    CREATE UNIQUE INDEX "FinancialCapture_anchor_ref_unique"
      ON "FinancialCapture" ("anchorId", "processorCaptureReferenceType", "processorCaptureReferenceId");
  END IF;

  -- ── Funding basis and refund attribution ────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialFundingAllocation') THEN
    CREATE TABLE "FinancialFundingAllocation" (
      "id" text PRIMARY KEY,
      "anchorId" text NOT NULL REFERENCES "FinancialAnchor"("id"),
      "captureId" text NOT NULL REFERENCES "FinancialCapture"("id"),
      "sourceDomain" text NOT NULL,
      "tenantBusinessId" text NOT NULL,
      "fundingSourceType" text NOT NULL,
      "fundingSourceReference" text NOT NULL,
      "allocatedCapturedMinorUnits" bigint NOT NULL,
      "currency" text NOT NULL,
      "currencyExponent" integer NOT NULL,
      "allocationStatus" text NOT NULL DEFAULT 'ACTIVE',
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "FinancialFundingAllocation_status_check"
        CHECK ("allocationStatus" IN ('ACTIVE','INTEGRITY_ERROR'))
    );
    CREATE UNIQUE INDEX "FinancialFundingAllocation_source_unique"
      ON "FinancialFundingAllocation" ("captureId", "fundingSourceType", "fundingSourceReference");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialOperation') THEN
    CREATE TABLE "FinancialOperation" (
      "id" text PRIMARY KEY,
      "operationGroupId" text,
      "parentOperationId" text REFERENCES "FinancialOperation"("id"),
      "sourceDomain" text NOT NULL,
      "tenantBusinessId" text NOT NULL,
      "originatingOperationType" text NOT NULL,
      "originatingOperationId" text NOT NULL,
      "callerScope" text NOT NULL,
      "idempotencyKey" text NOT NULL,
      "requestFingerprint" text NOT NULL,
      "actorType" text NOT NULL,
      "actorId" text NOT NULL,
      "kind" text NOT NULL,
      "anchorId" text REFERENCES "FinancialAnchor"("id"),
      "amountMinorUnits" bigint NOT NULL,
      "currency" text NOT NULL,
      "currencyExponent" integer NOT NULL,
      "operationStatus" text NOT NULL DEFAULT 'PENDING',
      "reconciliationStatus" text NOT NULL DEFAULT 'OPEN',
      "policyVersion" text NOT NULL,
      "mandatoryConsumerSetVersion" integer NOT NULL DEFAULT 1,
      "mandatoryConsumers" jsonb NOT NULL DEFAULT '[]',
      "eventSchemaVersion" text NOT NULL DEFAULT '1',
      "admissionSequence" integer,
      "processorStatus" text,
      "failureReason" text,
      "resolvedAt" timestamptz,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "FinancialOperation_status_check"
        CHECK ("operationStatus" IN ('PENDING','UNKNOWN','SUCCEEDED','FAILED','MANUAL')),
      CONSTRAINT "FinancialOperation_recon_check"
        CHECK ("reconciliationStatus" IN ('OPEN','AWAITING_VERTICAL_ACK','RECONCILED','BLOCKED')),
      CONSTRAINT "FinancialOperation_kind_check"
        CHECK ("kind" IN ('refund','posting_adjustment')),
      CONSTRAINT "FinancialOperation_actor_check"
        CHECK ("actorType" IN ('USER','ADMIN','SYSTEM','SERVICE'))
    );
    CREATE UNIQUE INDEX "FinancialOperation_idem_unique"
      ON "FinancialOperation" ("sourceDomain","tenantBusinessId","callerScope","idempotencyKey");
    CREATE UNIQUE INDEX "FinancialOperation_anchor_seq_unique"
      ON "FinancialOperation" ("anchorId","admissionSequence");
    CREATE INDEX "FinancialOperation_status_idx"
      ON "FinancialOperation" ("operationStatus","createdAt");
    CREATE INDEX "FinancialOperation_origin_idx"
      ON "FinancialOperation" ("sourceDomain","originatingOperationType","originatingOperationId");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialRefundAllocation') THEN
    CREATE TABLE "FinancialRefundAllocation" (
      "id" text PRIMARY KEY,
      "financialOperationId" text NOT NULL REFERENCES "FinancialOperation"("id"),
      "fundingAllocationId" text NOT NULL REFERENCES "FinancialFundingAllocation"("id"),
      "principalMinorUnits" bigint NOT NULL,
      "currency" text NOT NULL,
      "currencyExponent" integer NOT NULL,
      "allocationOutcomeStatus" text NOT NULL DEFAULT 'ADMITTED',
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "FinancialRefundAllocation_outcome_check"
        CHECK ("allocationOutcomeStatus" IN ('ADMITTED','CONFIRMED','ATTEMPTED','HELD'))
    );
    CREATE UNIQUE INDEX "FinancialRefundAllocation_unique"
      ON "FinancialRefundAllocation" ("financialOperationId","fundingAllocationId");
    CREATE INDEX "FinancialRefundAllocation_source_outcome_idx"
      ON "FinancialRefundAllocation" ("fundingAllocationId","allocationOutcomeStatus");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'PaymentRefundReservation') THEN
    CREATE TABLE "PaymentRefundReservation" (
      "id" text PRIMARY KEY,
      "operationId" text NOT NULL REFERENCES "FinancialOperation"("id"),
      "anchorId" text NOT NULL REFERENCES "FinancialAnchor"("id"),
      "fundingAllocationId" text REFERENCES "FinancialFundingAllocation"("id"),
      "reservationLevel" text NOT NULL DEFAULT 'ALLOCATION',
      "amountMinorUnits" bigint NOT NULL,
      "currency" text NOT NULL,
      "reservationStatus" text NOT NULL DEFAULT 'ACTIVE',
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "consumedAt" timestamptz,
      "releasedAt" timestamptz,
      CONSTRAINT "PaymentRefundReservation_level_check"
        CHECK ("reservationLevel" IN ('ALLOCATION','ANCHOR')),
      CONSTRAINT "PaymentRefundReservation_status_check"
        CHECK ("reservationStatus" IN ('ACTIVE','CONSUMED','RELEASED','MANUAL_HOLD'))
    );
    CREATE UNIQUE INDEX "PaymentRefundReservation_op_alloc_unique"
      ON "PaymentRefundReservation" ("operationId","fundingAllocationId");
    CREATE UNIQUE INDEX "PaymentRefundReservation_anchor_level_unique"
      ON "PaymentRefundReservation" ("operationId")
      WHERE "reservationLevel" = 'ANCHOR';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'VerticalCompensationReservation') THEN
    CREATE TABLE "VerticalCompensationReservation" (
      "id" text PRIMARY KEY,
      "sourceDomain" text NOT NULL,
      "tenantBusinessId" text NOT NULL,
      "operationId" text NOT NULL UNIQUE REFERENCES "FinancialOperation"("id"),
      "owningResourceType" text NOT NULL,
      "owningResourceId" text NOT NULL,
      "amountMinorUnits" bigint NOT NULL,
      "currency" text NOT NULL,
      "reservationStatus" text NOT NULL DEFAULT 'ACTIVE',
      "verticalPolicyVersion" text NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "resolvedAt" timestamptz,
      CONSTRAINT "VerticalCompensationReservation_status_check"
        CHECK ("reservationStatus" IN ('ACTIVE','CONSUMED','RELEASED','MANUAL_HOLD'))
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'AnchorUnresolvedExposure') THEN
    CREATE TABLE "AnchorUnresolvedExposure" (
      "id" text PRIMARY KEY,
      "anchorId" text NOT NULL REFERENCES "FinancialAnchor"("id"),
      "amountMinorUnits" bigint NOT NULL,
      "currency" text NOT NULL,
      "currencyExponent" integer NOT NULL,
      "observedEvidenceReference" text NOT NULL,
      "exposureStatus" text NOT NULL DEFAULT 'ACTIVE',
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "resolvedAt" timestamptz,
      "dispositionReference" text,
      CONSTRAINT "AnchorUnresolvedExposure_status_check"
        CHECK ("exposureStatus" IN ('ACTIVE','PARTIALLY_RESOLVED','RESOLVED'))
    );
    CREATE INDEX "AnchorUnresolvedExposure_anchor_status_idx"
      ON "AnchorUnresolvedExposure" ("anchorId","exposureStatus");
  END IF;

  -- ── Typed extensions, attempts, references, observations ─────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'RefundOperationExtension') THEN
    CREATE TABLE "RefundOperationExtension" (
      "id" text PRIMARY KEY,
      "operationId" text NOT NULL UNIQUE REFERENCES "FinancialOperation"("id") ON DELETE CASCADE,
      "principalMinorUnits" bigint NOT NULL,
      "reason" text,
      "captureAllocations" jsonb NOT NULL DEFAULT '[]',
      "connectInstructions" jsonb NOT NULL DEFAULT '[]',
      "verticalAllocationRefs" jsonb NOT NULL DEFAULT '[]',
      "processorRequestAttrs" jsonb NOT NULL DEFAULT '{}',
      "createdAt" timestamptz NOT NULL DEFAULT now()
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'PostingAdjustmentExtension') THEN
    CREATE TABLE "PostingAdjustmentExtension" (
      "id" text PRIMARY KEY,
      "operationId" text NOT NULL UNIQUE REFERENCES "FinancialOperation"("id") ON DELETE CASCADE,
      "postingPurpose" text NOT NULL,
      "originalPostingReference" text,
      "adjustmentReason" text NOT NULL,
      "adjustmentType" text NOT NULL,
      "verticalAccountRefs" jsonb NOT NULL DEFAULT '[]',
      "authorizationReference" text,
      "createdAt" timestamptz NOT NULL DEFAULT now()
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'OperationAttempt') THEN
    CREATE TABLE "OperationAttempt" (
      "id" text PRIMARY KEY,
      "operationId" text NOT NULL REFERENCES "FinancialOperation"("id") ON DELETE CASCADE,
      "attemptNumber" integer NOT NULL,
      "processorIdempotencyKey" text NOT NULL UNIQUE,
      "attemptStatus" text NOT NULL DEFAULT 'PREPARED',
      "startedAt" timestamptz NOT NULL DEFAULT now(),
      "dispatchMarkerAt" timestamptz,
      "finishedAt" timestamptz,
      "errorClass" text,
      "processorOutcomeRef" text,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "OperationAttempt_status_check"
        CHECK ("attemptStatus" IN ('PREPARED','DISPATCHING','OUTCOME_RECEIVED','UNKNOWN','RECONCILED'))
    );
    CREATE UNIQUE INDEX "OperationAttempt_op_num_unique"
      ON "OperationAttempt" ("operationId","attemptNumber");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'ProcessorReference') THEN
    CREATE TABLE "ProcessorReference" (
      "id" text PRIMARY KEY,
      "operationId" text NOT NULL REFERENCES "FinancialOperation"("id") ON DELETE CASCADE,
      "attemptId" text,
      "processorScopeKey" text NOT NULL,
      "processorObjectType" text NOT NULL,
      "processorObjectId" text NOT NULL,
      "adoptionStatus" text NOT NULL DEFAULT 'CREATED',
      "observedAt" timestamptz,
      "adoptedAt" timestamptz,
      "evidenceReference" text,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "ProcessorReference_adoption_check"
        CHECK ("adoptionStatus" IN ('CREATED','ADOPTED','UNMATCHED','DISPUTED'))
    );
    CREATE UNIQUE INDEX "ProcessorReference_scope_object_unique"
      ON "ProcessorReference" ("processorScopeKey","processorObjectType","processorObjectId");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'ExternalProcessorOutcome') THEN
    CREATE TABLE "ExternalProcessorOutcome" (
      "id" text PRIMARY KEY,
      "anchorId" text REFERENCES "FinancialAnchor"("id"),
      "processorScopeKey" text NOT NULL,
      "processorObjectType" text NOT NULL,
      "processorObjectId" text NOT NULL,
      "amountMinorUnits" bigint,
      "currency" text,
      "metadata" jsonb,
      "sourceEventIdentity" text,
      "observedAt" timestamptz NOT NULL DEFAULT now(),
      "reconciliationState" text NOT NULL DEFAULT 'UNMATCHED',
      "adoptedOperationId" text,
      CONSTRAINT "ExternalProcessorOutcome_state_check"
        CHECK ("reconciliationState" IN ('UNMATCHED','ADOPTED','DISPUTED'))
    );
    CREATE UNIQUE INDEX "ExternalProcessorOutcome_scope_object_unique"
      ON "ExternalProcessorOutcome" ("processorScopeKey","processorObjectType","processorObjectId");
  END IF;

  -- ── Durable outcome events and acknowledgements ─────────────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'FinancialOutboxEvent') THEN
    CREATE TABLE "FinancialOutboxEvent" (
      "id" text PRIMARY KEY,
      "eventId" text NOT NULL UNIQUE,
      "schemaVersion" text NOT NULL,
      "operationId" text NOT NULL REFERENCES "FinancialOperation"("id") ON DELETE CASCADE,
      "payload" jsonb NOT NULL,
      "deliveryStatus" text NOT NULL DEFAULT 'PENDING',
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "deliveredAt" timestamptz,
      "deadLetteredAt" timestamptz,
      CONSTRAINT "FinancialOutboxEvent_delivery_check"
        CHECK ("deliveryStatus" IN ('PENDING','DELIVERED','RETRYING','DEAD_LETTER'))
    );
    CREATE INDEX "FinancialOutboxEvent_delivery_idx"
      ON "FinancialOutboxEvent" ("deliveryStatus","createdAt");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'VerticalOutcomeAcknowledgement') THEN
    CREATE TABLE "VerticalOutcomeAcknowledgement" (
      "id" text PRIMARY KEY,
      "eventId" text NOT NULL,
      "operationId" text NOT NULL REFERENCES "FinancialOperation"("id") ON DELETE CASCADE,
      "consumerIdentity" text NOT NULL,
      "sourceDomain" text NOT NULL,
      "result" text NOT NULL,
      "postingReference" text,
      "evidenceReference" text,
      "processedAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "VerticalOutcomeAcknowledgement_result_check"
        CHECK ("result" IN ('CONSUMED','RELEASED','NO_ACTION_REQUIRED','MANUAL_HOLD'))
    );
    CREATE UNIQUE INDEX "VerticalOutcomeAcknowledgement_event_consumer_unique"
      ON "VerticalOutcomeAcknowledgement" ("eventId","consumerIdentity");
  END IF;

  -- ── Legacy projection link (F-02 Adapt) ────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'Transaction' AND column_name = 'financialOperationId') THEN
    ALTER TABLE "Transaction" ADD COLUMN "financialOperationId" text;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'Transaction' AND column_name = 'stripePaymentIntentId') THEN
    ALTER TABLE "Transaction" ADD COLUMN "stripePaymentIntentId" text;
  END IF;

  CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_financialOperation_unique"
    ON "Transaction" ("financialOperationId")
    WHERE "financialOperationId" IS NOT NULL;

  -- ── Worker lease columns on OperationAttempt ────────────────────────────
  -- Additive: adds claimedUntil and claimedByWorkerId to OperationAttempt to
  -- support durable worker-lease fencing. A worker may only transition a
  -- PREPARED attempt to DISPATCHING if its claimedByWorkerId matches; a lease
  -- expiry allows recovery workers to claim abandoned attempts.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'OperationAttempt' AND column_name = 'claimedUntil') THEN
    ALTER TABLE "OperationAttempt" ADD COLUMN "claimedUntil" timestamptz;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'OperationAttempt' AND column_name = 'claimedByWorkerId') THEN
    ALTER TABLE "OperationAttempt" ADD COLUMN "claimedByWorkerId" text;
  END IF;

  -- ── Processor outcome evidence columns on OperationAttempt ──────────────
  -- Additive: persists the actual processor response at OUTCOME_RECEIVED time
  -- so that recovery workers can reconstruct the terminal outcome from durable
  -- evidence rather than substituting requested values for observed ones.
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
