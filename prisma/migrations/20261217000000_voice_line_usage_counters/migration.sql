-- Migration: voice_line_usage_counters
-- Adds lightweight per-number usage visibility for administration and the
-- provider-facing line card. No billing or quota enforcement: usage is
-- unlimited by commercial decision; these counters exist for support,
-- anomaly awareness, and future metering baselines.

-- Lifetime answered-call counter for this inventory number.
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "answeredCalls" INTEGER NOT NULL DEFAULT 0;

-- Most recent successfully resolved inbound call on this number.
ALTER TABLE "TwilioPhoneNumber" ADD COLUMN IF NOT EXISTS "lastCallAt" TIMESTAMPTZ;
