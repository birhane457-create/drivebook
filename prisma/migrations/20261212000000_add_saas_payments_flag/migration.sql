-- Phase A (Section 15.A2): SaaS interim activation gate, default OFF.
-- Changing paymentMode to PLATFORM must never enable live SaaS payments by
-- itself; only flipping this flag (after Phases B/C/E pass their gates) does.
ALTER TABLE "PlatformSettings" ADD COLUMN IF NOT EXISTS "saasPaymentsEnabled" BOOLEAN NOT NULL DEFAULT false;
