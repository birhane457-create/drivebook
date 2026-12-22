-- Replace the global JSON PaymentIntent index with one global unique index for
-- CREDIT and one for PLATFORM_SUBSIDY. A PaymentIntent may have one of each.
-- PLATFORM_FEE remains governed by WalletTransaction_platformFee_pi_unique.
--
-- This entire swap runs inside one DO statement. Its table lock, preflights,
-- old-index removal, check constraint and replacement indexes commit together;
-- concurrent writers cannot enter between the old and new uniqueness rules.
DO $m3$
DECLARE
  unexpected_index TEXT;
  old_index_oid OID;
  old_index_unique BOOLEAN;
  old_index_valid BOOLEAN;
  old_index_ready BOOLEAN;
  old_index_key_count SMALLINT;
  old_index_attribute_count SMALLINT;
  old_index_access_method TEXT;
  old_index_expression TEXT;
  old_index_predicate TEXT;
BEGIN
  IF pg_catalog.to_regclass('public."WalletTransaction"') IS NULL THEN
    RAISE EXCEPTION 'WalletTransaction is missing; reconcile the migration chain before continuing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'WalletTransaction'
      AND column_name = 'metadata'
      AND udt_name = 'jsonb'
  ) THEN
    RAISE EXCEPTION 'WalletTransaction.metadata is not the expected JSONB column';
  END IF;

  LOCK TABLE public."WalletTransaction" IN SHARE ROW EXCLUSIVE MODE;

  SELECT
    i.indexrelid,
    i.indisunique,
    i.indisvalid,
    i.indisready,
    i.indnkeyatts,
    i.indnatts,
    am.amname,
    regexp_replace(pg_catalog.pg_get_indexdef(i.indexrelid, 1, true), '[[:space:]()]|::text', '', 'g'),
    regexp_replace(pg_catalog.pg_get_expr(i.indpred, i.indrelid, true), '[[:space:]()]|::text', '', 'g')
  INTO
    old_index_oid,
    old_index_unique,
    old_index_valid,
    old_index_ready,
    old_index_key_count,
    old_index_attribute_count,
    old_index_access_method,
    old_index_expression,
    old_index_predicate
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS index_class ON index_class.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS index_schema ON index_schema.oid = index_class.relnamespace
  JOIN pg_catalog.pg_class AS table_class ON table_class.oid = i.indrelid
  JOIN pg_catalog.pg_namespace AS table_schema ON table_schema.oid = table_class.relnamespace
  JOIN pg_catalog.pg_am AS am ON am.oid = index_class.relam
  WHERE index_schema.nspname = 'public'
    AND index_class.relname = 'WalletTransaction_stripePaymentIntentId_unique'
    AND table_schema.nspname = 'public'
    AND table_class.relname = 'WalletTransaction';

  IF old_index_oid IS NULL THEN
    RAISE EXCEPTION
      'Expected public.WalletTransaction_stripePaymentIntentId_unique is missing; reconcile schema drift before applying this migration';
  END IF;

  IF old_index_unique IS DISTINCT FROM TRUE
     OR old_index_valid IS DISTINCT FROM TRUE
     OR old_index_ready IS DISTINCT FROM TRUE
     OR old_index_key_count IS DISTINCT FROM 1
     OR old_index_attribute_count IS DISTINCT FROM 1
     OR old_index_access_method IS DISTINCT FROM 'btree'
     OR old_index_expression IS DISTINCT FROM 'metadata->>''stripePaymentIntentId'''
     OR old_index_predicate IS DISTINCT FROM 'metadata->>''stripePaymentIntentId''ISNOTNULL' THEN
    RAISE EXCEPTION
      'Expected PaymentIntent index has an unexpected definition or is invalid; reconcile schema drift before applying this migration';
  END IF;

  IF pg_catalog.to_regclass('public."WalletTransaction_credit_stripePaymentIntentId_unique"') IS NOT NULL
     OR pg_catalog.to_regclass('public."WalletTransaction_platformSubsidy_stripePaymentIntentId_unique"') IS NOT NULL THEN
    RAISE EXCEPTION
      'A replacement PaymentIntent index already exists; reconcile schema drift before applying this migration';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."WalletTransaction"
    WHERE "metadata" IS NOT NULL
      AND "metadata" ? 'stripePaymentIntentId'
      AND "metadata" -> 'stripePaymentIntentId' <> 'null'::jsonb
      AND (
        jsonb_typeof("metadata" -> 'stripePaymentIntentId') IS DISTINCT FROM 'string'
        OR ("metadata" ->> 'stripePaymentIntentId') COLLATE "C" !~ '^pi_[A-Za-z0-9]+$'
        OR ("metadata" ->> 'stripePaymentIntentId') COLLATE "C" ~ '[[:space:]]'
      )
  ) THEN
    RAISE EXCEPTION
      'Malformed WalletTransaction PaymentIntent metadata exists; reconcile records before applying this migration';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."WalletTransaction"
    WHERE "type" = 'PLATFORM_SUBSIDY'
      AND NOT (
        "metadata" IS NOT NULL
        AND "metadata" ? 'stripePaymentIntentId'
        AND jsonb_typeof("metadata" -> 'stripePaymentIntentId') = 'string'
        AND ("metadata" ->> 'stripePaymentIntentId') COLLATE "C" ~ '^pi_[A-Za-z0-9]+$'
      )
  ) THEN
    RAISE EXCEPTION
      'PLATFORM_SUBSIDY rows without a valid PaymentIntent ID exist; reconcile records before applying this migration';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public."WalletTransaction"
    WHERE "type" IN ('CREDIT', 'PLATFORM_SUBSIDY')
      AND "metadata" ->> 'stripePaymentIntentId' IS NOT NULL
    GROUP BY "type", "metadata" ->> 'stripePaymentIntentId'
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Duplicate CREDIT or PLATFORM_SUBSIDY PaymentIntent records exist; reconcile them before applying this migration';
  END IF;

  SELECT indexname
  INTO unexpected_index
  FROM pg_catalog.pg_indexes
  WHERE schemaname = 'public'
    AND tablename = 'WalletTransaction'
    AND indexdef ILIKE '%UNIQUE%'
    AND indexdef ILIKE '%stripePaymentIntentId%'
    AND indexname NOT IN (
      'WalletTransaction_stripePaymentIntentId_unique',
      'WalletTransaction_credit_stripePaymentIntentId_unique',
      'WalletTransaction_platformSubsidy_stripePaymentIntentId_unique'
    )
  LIMIT 1;

  IF unexpected_index IS NOT NULL THEN
    RAISE EXCEPTION
      'Unrecognized PaymentIntent unique index % exists; inspect schema drift before applying this migration',
      unexpected_index;
  END IF;

  ALTER TABLE public."WalletTransaction"
    ADD CONSTRAINT "WalletTransaction_stripePaymentIntentId_shape_check"
    CHECK (
      (
        "metadata" IS NULL
        OR NOT ("metadata" ? 'stripePaymentIntentId')
        OR "metadata" -> 'stripePaymentIntentId' = 'null'::jsonb
        OR (
          jsonb_typeof("metadata" -> 'stripePaymentIntentId') = 'string'
          AND ("metadata" ->> 'stripePaymentIntentId') COLLATE "C" ~ '^pi_[A-Za-z0-9]+$'
          AND ("metadata" ->> 'stripePaymentIntentId') COLLATE "C" !~ '[[:space:]]'
        )
      )
      AND (
        "type" <> 'PLATFORM_SUBSIDY'
        OR (
          "metadata" IS NOT NULL
          AND "metadata" ? 'stripePaymentIntentId'
          AND "metadata" -> 'stripePaymentIntentId' <> 'null'::jsonb
          AND jsonb_typeof("metadata" -> 'stripePaymentIntentId') = 'string'
          AND ("metadata" ->> 'stripePaymentIntentId') COLLATE "C" ~ '^pi_[A-Za-z0-9]+$'
        )
      )
    );

  DROP INDEX public."WalletTransaction_stripePaymentIntentId_unique";

  CREATE UNIQUE INDEX "WalletTransaction_credit_stripePaymentIntentId_unique"
    ON public."WalletTransaction" (("metadata" ->> 'stripePaymentIntentId'))
    WHERE "type" = 'CREDIT'
      AND ("metadata" ->> 'stripePaymentIntentId') IS NOT NULL;

  CREATE UNIQUE INDEX "WalletTransaction_platformSubsidy_stripePaymentIntentId_unique"
    ON public."WalletTransaction" (("metadata" ->> 'stripePaymentIntentId'))
    WHERE "type" = 'PLATFORM_SUBSIDY'
      AND ("metadata" ->> 'stripePaymentIntentId') IS NOT NULL;
END;
$m3$;
