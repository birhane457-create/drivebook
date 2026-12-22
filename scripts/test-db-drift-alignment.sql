-- Isolated TEST-database additive drift alignment (never production).
-- These columns exist in prisma/schema.prisma and in production, but no tracked
-- migration folder created them (pre-baseline manual DDL). The generated Prisma
-- client selects them on User/Provider reads, so a schema-current isolated test
-- DB must carry them before registration suites can execute.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ownershipOtpToken" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ownershipOtpExpiry" TIMESTAMPTZ;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "ownershipOtpAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Provider" ADD COLUMN IF NOT EXISTS "minAdvanceHours" INTEGER NOT NULL DEFAULT 2;
-- Normalise the column default for test databases that existed before this
-- drift script was corrected. Matches the same statement in the tracked migration.
ALTER TABLE "Provider" ALTER COLUMN "minAdvanceHours" SET DEFAULT 2;
