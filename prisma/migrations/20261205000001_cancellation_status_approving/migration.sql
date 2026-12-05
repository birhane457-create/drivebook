-- WAL-03 fix: the MM-05-A CAS gate writes cancellationStatus='APPROVING' as the
-- intermediate claim state in approveCancellation(), but chk_cancellation_status
-- (migration 20260903221659) never included it. Any admin cancellation approval
-- fails against the constraint. Add APPROVING to the allowed values.

ALTER TABLE "Booking"
  DROP CONSTRAINT IF EXISTS "chk_cancellation_status",
  ADD CONSTRAINT "chk_cancellation_status"
    CHECK ("cancellationStatus" IS NULL OR "cancellationStatus" IN ('PENDING', 'APPROVING', 'APPROVED', 'REJECTED'));
