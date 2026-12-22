-- Durable missing-PaymentIntent reconciliation holds and append-only review history.
-- The objects are intentionally created as one DO statement so a partial DDL
-- failure cannot leave one of the two tables or only part of the audit trigger.
DO $m3$
BEGIN
  IF to_regclass('public."WalletPaymentReconciliationHold"') IS NOT NULL
     OR to_regclass('public."WalletPaymentHoldReview"') IS NOT NULL THEN
    RAISE EXCEPTION
      'Wallet payment reconciliation objects already exist; reconcile schema drift before applying this migration';
  END IF;

  EXECUTE $ddl$
    CREATE TABLE public."WalletPaymentReconciliationHold" (
      "id" TEXT NOT NULL,
      "sourceType" TEXT NOT NULL,
      "sourceId" TEXT NOT NULL,
      "checkoutSessionId" TEXT,
      "paymentIntentId" TEXT,
      "userId" TEXT,
      "walletId" TEXT,
      "amountMinor" BIGINT,
      "currency" TEXT,
      "reason" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'PENDING',
      "snapshot" JSONB NOT NULL,
      "attemptCount" INTEGER NOT NULL DEFAULT 0,
      "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "leaseToken" TEXT,
      "leaseExpiresAt" TIMESTAMP(3),
      "lastAttemptAt" TIMESTAMP(3),
      "lastErrorCode" TEXT,
      "lastErrorAt" TIMESTAMP(3),
      "reviewedByUserId" TEXT,
      "reviewReason" TEXT,
      "reviewedAt" TIMESTAMP(3),
      "resolvedAt" TIMESTAMP(3),
      "resolvedMetadata" JSONB,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL,
      CONSTRAINT "WalletPaymentReconciliationHold_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "WalletPaymentReconciliationHold_sourceType_sourceId_key"
        UNIQUE ("sourceType", "sourceId"),
      CONSTRAINT "WalletPaymentReconciliationHold_checkoutSessionId_key"
        UNIQUE ("checkoutSessionId"),
      CONSTRAINT "WalletPaymentReconciliationHold_source_type_check"
        CHECK ("sourceType" IN ('CHECKOUT_SESSION', 'WALLET_TOPUP')),
      CONSTRAINT "WalletPaymentReconciliationHold_source_identity_check"
        CHECK (
          length(btrim("sourceId")) > 0
          AND length(btrim("reason")) > 0
          AND (
            ("sourceType" = 'CHECKOUT_SESSION'
              AND "checkoutSessionId" IS NOT NULL
              AND length(btrim("checkoutSessionId")) > 0
              AND "checkoutSessionId" = "sourceId")
            OR
            ("sourceType" = 'WALLET_TOPUP' AND "checkoutSessionId" IS NULL)
          )
        ),
      CONSTRAINT "WalletPaymentReconciliationHold_status_check"
        CHECK ("status" IN (
          'PENDING', 'PROCESSING', 'RETRY_WAIT', 'MANUAL_REVIEW', 'RESOLVED', 'CLOSED_NO_PAYMENT'
        )),
      CONSTRAINT "WalletPaymentReconciliationHold_attemptCount_check"
        CHECK ("attemptCount" >= 0),
      CONSTRAINT "WalletPaymentReconciliationHold_amountMinor_check"
        CHECK ("amountMinor" IS NULL OR "amountMinor" >= 0),
      CONSTRAINT "WalletPaymentReconciliationHold_snapshot_object_check"
        CHECK (jsonb_typeof("snapshot") = 'object'),
      CONSTRAINT "WalletPaymentReconciliationHold_paymentIntentId_check"
        CHECK (
          "paymentIntentId" IS NULL
          OR "paymentIntentId" COLLATE "C" ~ '^pi_[A-Za-z0-9]+$'
        ),
      CONSTRAINT "WalletPaymentReconciliationHold_lease_state_check"
        CHECK (
          ("status" = 'PROCESSING'
            AND "leaseToken" IS NOT NULL
            AND length(btrim("leaseToken")) > 0
            AND "leaseExpiresAt" IS NOT NULL)
          OR
          ("status" <> 'PROCESSING'
            AND "leaseToken" IS NULL
            AND "leaseExpiresAt" IS NULL)
        ),
      CONSTRAINT "WalletPaymentReconciliationHold_resolved_state_check"
        CHECK (
          ("status" IN ('RESOLVED', 'CLOSED_NO_PAYMENT') AND "resolvedAt" IS NOT NULL)
          OR
          ("status" NOT IN ('RESOLVED', 'CLOSED_NO_PAYMENT') AND "resolvedAt" IS NULL)
        )
    )
  $ddl$;

  EXECUTE $ddl$
    CREATE INDEX "WalletPaymentReconciliationHold_status_nextAttemptAt_idx"
      ON public."WalletPaymentReconciliationHold" ("status", "nextAttemptAt")
  $ddl$;
  EXECUTE $ddl$
    CREATE INDEX "WalletPaymentReconciliationHold_status_leaseExpiresAt_idx"
      ON public."WalletPaymentReconciliationHold" ("status", "leaseExpiresAt")
  $ddl$;
  EXECUTE $ddl$
    CREATE INDEX "WalletPaymentReconciliationHold_paymentIntentId_idx"
      ON public."WalletPaymentReconciliationHold" ("paymentIntentId")
  $ddl$;

  EXECUTE $ddl$
    CREATE TABLE public."WalletPaymentHoldReview" (
      "id" TEXT NOT NULL,
      "holdId" TEXT NOT NULL,
      "reviewerUserId" TEXT NOT NULL,
      "action" TEXT NOT NULL,
      "reason" TEXT NOT NULL,
      "fromStatus" TEXT NOT NULL,
      "toStatus" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "WalletPaymentHoldReview_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "WalletPaymentHoldReview_holdId_fkey"
        FOREIGN KEY ("holdId") REFERENCES public."WalletPaymentReconciliationHold"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE,
      CONSTRAINT "WalletPaymentHoldReview_status_check"
        CHECK (
          "fromStatus" IN ('PENDING', 'PROCESSING', 'RETRY_WAIT', 'MANUAL_REVIEW', 'RESOLVED', 'CLOSED_NO_PAYMENT')
          AND "toStatus" IN ('PENDING', 'PROCESSING', 'RETRY_WAIT', 'MANUAL_REVIEW', 'RESOLVED', 'CLOSED_NO_PAYMENT')
          AND "fromStatus" <> "toStatus"
        ),
      CONSTRAINT "WalletPaymentHoldReview_requeue_transition_check"
        CHECK (
          "action" <> 'REQUEUE_FOR_RETRY'
          OR ("fromStatus" = 'MANUAL_REVIEW' AND "toStatus" = 'RETRY_WAIT')
        ),
      CONSTRAINT "WalletPaymentHoldReview_required_text_check"
        CHECK (
          length(btrim("reviewerUserId")) > 0
          AND length(btrim("action")) > 0
          AND length(btrim("reason")) > 0
        )
    )
  $ddl$;

  EXECUTE $ddl$
    CREATE INDEX "WalletPaymentHoldReview_holdId_createdAt_idx"
      ON public."WalletPaymentHoldReview" ("holdId", "createdAt")
  $ddl$;

  EXECUTE $function$
    CREATE FUNCTION public."prevent_wallet_payment_hold_review_mutation"()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $body$
    BEGIN
      RAISE EXCEPTION USING
        ERRCODE = '55000',
        MESSAGE = 'Wallet payment hold review history is append-only';
      RETURN NULL;
    END;
    $body$
  $function$;

  EXECUTE $ddl$
    CREATE TRIGGER "WalletPaymentHoldReview_no_update_delete"
      BEFORE UPDATE OR DELETE ON public."WalletPaymentHoldReview"
      FOR EACH ROW EXECUTE FUNCTION public."prevent_wallet_payment_hold_review_mutation"()
  $ddl$;
  EXECUTE $ddl$
    CREATE TRIGGER "WalletPaymentHoldReview_no_truncate"
      BEFORE TRUNCATE ON public."WalletPaymentHoldReview"
      FOR EACH STATEMENT EXECUTE FUNCTION public."prevent_wallet_payment_hold_review_mutation"()
  $ddl$;
END;
$m3$;
