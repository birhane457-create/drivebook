-- Migration: voice_line_inventory_extension
-- Extends TwilioPhoneNumber with provisioning lifecycle fields.
-- Adds ProviderVoiceLine as the industry-agnostic canonical source of truth
-- for voice line assignment state (replaces DrivingProviderProfile voice fields
-- as the master record; DrivingProviderProfile fields remain as a mirror).

-- ── TwilioPhoneNumber extensions ─────────────────────────────────────────────

-- Twilio Account SID (shared DriveBook subaccount). Null for manual entries.
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "accountSid" TEXT;

-- Vapi phone-number ID — unique across the pool.
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "vapiPhoneNumberId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "TwilioPhoneNumber_vapiPhoneNumberId_key"
  ON "TwilioPhoneNumber" ("vapiPhoneNumberId");

-- Provisioning lifecycle sub-status.
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "provisioningStatus" TEXT NOT NULL DEFAULT 'MANUAL';

-- Last Twilio or Vapi error message.
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "provisioningError" TEXT;

-- When purchased via Twilio API (null for manual entries).
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "purchasedAt" TIMESTAMPTZ;

-- Timestamp of last successful operational health verification.
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "lastVerifiedAt" TIMESTAMPTZ;

-- Quarantine flag — quarantined numbers cannot be assigned.
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "isQuarantined" BOOLEAN NOT NULL DEFAULT FALSE;

-- Index on provisioningStatus for filtering by lifecycle stage.
CREATE INDEX IF NOT EXISTS "TwilioPhoneNumber_provisioningStatus_idx"
  ON "TwilioPhoneNumber" ("provisioningStatus");

-- ── ProviderVoiceLine (new model) ─────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "ProviderVoiceLine" (
  "id"                TEXT NOT NULL,
  "providerId"        TEXT NOT NULL,
  "phoneNumber"       TEXT,
  "voiceLineSid"      TEXT,
  "voiceLineStatus"   TEXT NOT NULL DEFAULT 'NONE',
  "vapiPhoneNumberId" TEXT,
  "assignedAt"        TIMESTAMPTZ,
  "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt"         TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT "ProviderVoiceLine_pkey" PRIMARY KEY ("id")
);

-- One record per provider.
CREATE UNIQUE INDEX IF NOT EXISTS "ProviderVoiceLine_providerId_key"
  ON "ProviderVoiceLine" ("providerId");

-- Index for filtering by operational status.
CREATE INDEX IF NOT EXISTS "ProviderVoiceLine_voiceLineStatus_idx"
  ON "ProviderVoiceLine" ("voiceLineStatus");

-- FK to Provider — cascade delete when provider is removed.
ALTER TABLE "ProviderVoiceLine"
  ADD CONSTRAINT "ProviderVoiceLine_providerId_fkey"
  FOREIGN KEY ("providerId") REFERENCES "Provider" ("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Backfill existing driving provider voice line data ────────────────────────
-- Copies voiceLine / voiceLineSid / voiceLineStatus from DrivingProviderProfile
-- into ProviderVoiceLine for any driving providers that already have a line.
-- Uses ON CONFLICT DO NOTHING to be safe on repeated runs.

INSERT INTO "ProviderVoiceLine" (
  "id", "providerId", "phoneNumber", "voiceLineSid", "voiceLineStatus",
  "vapiPhoneNumberId", "assignedAt", "createdAt", "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  dp."providerId",
  dp."voiceLine",
  dp."voiceLineSid",
  COALESCE(dp."voiceLineStatus", 'NONE'),
  NULL,                           -- vapiPhoneNumberId not yet set
  t."assignedAt",                 -- use TwilioPhoneNumber assignment time
  NOW(),
  NOW()
FROM "DrivingProviderProfile" dp
LEFT JOIN "TwilioPhoneNumber" t ON t."assignedTo" = dp."providerId"
WHERE dp."voiceLine" IS NOT NULL
ON CONFLICT ("providerId") DO NOTHING;
