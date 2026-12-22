CREATE TABLE "BookingLifecycleProof" (
    "id" TEXT NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "customerUserId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "action" VARCHAR(16) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingLifecycleProof_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "BookingLifecycleProof"
    ADD CONSTRAINT "BookingLifecycleProof_action_check"
    CHECK ("action" IN ('cancel', 'reschedule'));

CREATE UNIQUE INDEX "BookingLifecycleProof_tokenHash_key" ON "BookingLifecycleProof"("tokenHash");
CREATE INDEX "BookingLifecycleProof_bookingId_customerUserId_action_idx" ON "BookingLifecycleProof"("bookingId", "customerUserId", "action");
CREATE INDEX "BookingLifecycleProof_expiresAt_idx" ON "BookingLifecycleProof"("expiresAt");

ALTER TABLE "BookingLifecycleProof"
    ADD CONSTRAINT "BookingLifecycleProof_customerUserId_fkey"
    FOREIGN KEY ("customerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BookingLifecycleProof"
    ADD CONSTRAINT "BookingLifecycleProof_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
