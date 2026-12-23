# Refund Intent Outbox — Durable Cancellation Refund Recovery

**Status:** Design — not yet implemented
**Applies to:** `app/api/public/bookings/[id]/cancel/route.ts` and any future
cancellation path that creates a Stripe refund obligation.

---

## The Problem

The current cancellation flow:

```
1. prisma.$transaction
   - Consume lifecycle proof
   - Cancel booking (CAS updateMany)
   COMMIT

2. (Outside transaction)
   stripe.refunds.create(...)      ← application may crash here
   prisma.booking.update({ stripeRefundId })
```

If the application stops between step 1 committing and step 2 completing, the booking
is cancelled but no refund exists. The reconciliation cron can detect `stripeRefundId =
null` on cancelled paid bookings, but it cannot safely retry: the original
PaymentIntent ID must be known, and the cron must not create a duplicate refund if one
was already issued.

The existing Stripe idempotency key `cancel-refund-{bookingId}` mitigates the
duplicate-refund risk on retry, but only if the cron knows the correct amount and
PaymentIntent. If the booking record does not carry those values reliably, the cron
cannot reconstruct the refund request.

---

## The Correct Architecture: Durable Refund Intent

### Core principle

The refund obligation is created **inside the cancellation transaction** as a database
row. A separate worker processes that row against Stripe. The row is durable; the Stripe
call is idempotent.

### New model: `RefundIntent`

```prisma
model RefundIntent {
  id              String   @id @default(cuid())
  bookingId       String   @unique           // one intent per booking
  paymentIntentId String                      // Stripe PI to refund
  amountCents     Int                         // amount in cents
  reason          String
  idempotencyKey  String   @unique           // stable: cancel-refund-{bookingId}
  status          String   @default("PENDING") // PENDING | PROCESSING | SUCCEEDED | FAILED | MANUAL
  stripeRefundId  String?                    // set after Stripe confirms
  failureReason   String?
  attemptCount    Int      @default(0)
  nextAttemptAt   DateTime @default(now())
  resolvedAt      DateTime?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  booking         Booking  @relation(fields: [bookingId], references: [id])

  @@index([status, nextAttemptAt])
}
```

### Modified cancellation transaction

```
prisma.$transaction (Serializable)
  1. Acquire provider-auth advisory lock
  2. Re-authorize
  3. Consume lifecycle proof (bookingLifecycleProof.updateMany)
  4. Cancel booking (booking.updateMany CAS)
  5. Create RefundIntent row (if refundAmount > 0 and isPaid)
  COMMIT — all five steps or none
```

### Refund processing worker

```
Loop (or cron, every N minutes):
  SELECT * FROM RefundIntent
  WHERE status IN ('PENDING', 'PROCESSING')
    AND nextAttemptAt <= NOW()
  FOR UPDATE SKIP LOCKED     ← concurrent-safe; each row processed once

  For each row:
    stripe.refunds.create({
      payment_intent: row.paymentIntentId,
      amount: row.amountCents,
      idempotencyKey: row.idempotencyKey,   ← safe to retry
    })
    On success:
      UPDATE RefundIntent SET status='SUCCEEDED', stripeRefundId=..., resolvedAt=NOW()
      UPDATE Booking SET stripeRefundId=...
    On Stripe "already_refunded" or idempotent success:
      Same as success
    On retriable error:
      UPDATE RefundIntent SET status='PENDING', attemptCount++, nextAttemptAt=exponential_backoff
    On permanent failure (card declined, etc.):
      UPDATE RefundIntent SET status='FAILED', failureReason=...
      (alert ops; booking stays cancelled; manual action required)
```

### Wallet-funded bookings

The same outbox pattern applies to wallet credits issued for cancelled wallet-funded
bookings. A `WalletCreditIntent` row (or a `source: 'cancellation_refund'` variant of
`WalletPaymentReconciliationHold`) should be created inside the transaction and
processed by the existing wallet reconciliation worker.

---

## Relationship to existing reconciliation

`WalletPaymentReconciliationHold` already exists for wallet top-up recovery. The
`RefundIntent` table serves an analogous purpose for cancellation refunds. The two
models are intentionally separate because their Stripe operation types differ (refund
vs charge/capture).

The existing `stripeRefundId` field on `Booking` remains useful as a denormalized
read field for display purposes. It is populated by the worker after the refund
succeeds, not by the cancellation route directly.

---

## Migration

This requires a new tracked migration. The migration must be authorised separately
before it is applied to any database.

---

## Priority and ordering

This must be resolved before:
- Cancellation with real Stripe charges is enabled in production

It may be deferred after:
- Database-backed proof consumption testing (which does not use Stripe)
- Authorization concurrency protocol implementation

---

## What is NOT changing

- The `BookingLifecycleProof` transaction boundary is correct and does not change.
- The refund percentage calculation logic does not change.
- The idempotency key scheme (`cancel-refund-{bookingId}`) is retained.
- The `booking.status = 'CANCELLED'` write remains in the same transaction as proof
  consumption.
