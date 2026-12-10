-- GP-REC-02: Database lease table for cron concurrency control.
-- A single row per cron job acts as a mutex: INSERT succeeds if no
-- lock exists (or if the existing lock has expired); concurrent INSERT
-- fails on the primary-key conflict and returns 0 rows affected.
-- The key column is the primary key — unique by design.

CREATE TABLE IF NOT EXISTS "CronLock" (
    "key"       TEXT         NOT NULL,
    "lockedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lockedBy"  TEXT         NOT NULL,
    CONSTRAINT "CronLock_pkey" PRIMARY KEY ("key")
);
