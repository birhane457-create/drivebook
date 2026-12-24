# CRIT-2 — Durable Refund Recovery Workstream

**Status:** Design complete. Implementation not started.
**Blocks:** Production use of phone/AI-initiated cancellation with Stripe refunds.
**Design document:** `docs/REFUND_INTENT_OUTBOX.md`

---

## The gap

The current cancellation transaction:

```
prisma.$transaction
  1. Consume lifecycle proof
  2. Cancel booking (CAS updateMany)
  COMMIT
  
Outside transaction:
  3. stripe.refunds.create(...)    ← application may crash here
  4. prisma.booking.update({ stripeRefundId })
```

If the application stops between step 2 committing and step 3 completing, the
booking is permanently cancelled with no refund and no durable recovery path.
The reconciliation cron can detect `stripeRefundId = null` on cancelled paid
bookings, but it cannot safely retry: it needs the correct PaymentIntent ID and
amount, and must not create a duplicate refund if one already succeeded.

The existing Stripe idempotency key `cancel-refund-{bookingId}` mitigates the
duplicate-refund risk on retry, but only if the cron has reliable access to the
correct amount and PaymentIntent. Those values must be persisted inside the
cancellation transaction.

---

## What must be built

### 1. `RefundIntent` model and migration

```prisma
model RefundIntent {
  id              String   @id @default(cuid())
  bookingId       String   @unique
  paymentIntentId String
  amountCents     Int
  reason          String
  idempotencyKey  String   @unique   // "cancel-refund-{bookingId}"
  status          String   @default("PENDING")
  stripeRefundId  String?
  failureReason   String?
  attemptCount    Int      @default(0)
  nextAttemptAt   DateTime @default(now())
  resolvedAt      DateTime?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  booking Booking @relation(fields: [bookingId], references: [id])

  @@index([status, nextAttemptAt])
}
```

The migration must be guarded (DO block, fail-closed if table already exists).
It requires separate deployment authorization.

### 2. Modified cancellation transaction

```
prisma.$transaction (Serializable)
  1. Acquire auth lock (CRIT-1)
  2. Re-authorize
  3. Consume lifecycle proof
  4. Cancel booking (CAS updateMany)
  5. Create RefundIntent (if refundAmount > 0 and isPaid and paymentIntentId set)
  COMMIT — all five steps or none
```

The `RefundIntent` row is the durable record of the refund obligation.

### 3. Refund processing worker

```
Loop (or cron, every N minutes):
  SELECT * FROM RefundIntent
  WHERE status IN ('PENDING')
    AND nextAttemptAt <= NOW()
  FOR UPDATE SKIP LOCKED

  For each row:
    stripe.refunds.create({
      payment_intent: row.paymentIntentId,
      amount: row.amountCents,
      idempotencyKey: row.idempotencyKey,
    })
    On success or idempotent duplicate:
      UPDATE RefundIntent SET status='SUCCEEDED', stripeRefundId=..., resolvedAt=NOW()
      UPDATE Booking SET stripeRefundId=...
    On retriable error:
      UPDATE RefundIntent SET attemptCount++, nextAttemptAt=exponential_backoff
    On permanent failure:
      UPDATE RefundIntent SET status='FAILED', failureReason=...
      (alert ops; booking stays cancelled; manual action required)
```

### 4. Wallet-funded bookings

The same outbox pattern applies to wallet credits for cancelled wallet-funded
bookings. A `WalletCreditIntent` row (or a variant of `WalletPaymentReconciliationHold`)
should be created inside the transaction and processed by the existing wallet
reconciliation worker.

---

## Relationship to existing reconciliation

`WalletPaymentReconciliationHold` already exists for wallet top-up recovery.
`RefundIntent` serves an analogous purpose for cancellation refunds. The two models
are intentionally separate because their Stripe operation types differ.

The existing `stripeRefundId` field on `Booking` remains useful as a denormalized
read field — it is populated by the worker after success, not by the cancellation
route.

---

## Acceptance criteria

A pull request implementing CRIT-2 is not ready to merge until:

1. `RefundIntent` model exists in `schema.prisma` and has a guarded migration.
2. The cancellation transaction creates a `RefundIntent` row when a Stripe refund
   is due (not for wallet-only bookings or zero-refund cancellations).
3. The refund worker processes `PENDING` rows with `FOR UPDATE SKIP LOCKED`.
4. The idempotency key `cancel-refund-{bookingId}` is used for every Stripe call.
5. A test proves that an application crash after cancellation commit but before
   the Stripe call results in a `PENDING` `RefundIntent` row that the worker
   processes on its next run.
6. A test proves that a Stripe call that returns "already_refunded" (idempotent
   success) is treated as success and does not create a duplicate refund record.
7. TypeScript: 0 errors.

---

## Deployment prerequisite

The `RefundIntent` migration must be deployed to the production database before
the modified cancellation route is deployed. The route must check for the
`RefundIntent` table's existence (or be deployed atomically with the migration).

---

## Implementation sequencing

Implement CRIT-2 on a separate branch off `feat/ai-receptionist-integration`.
Implement CRIT-1 first (or in parallel), since CRIT-2's cancellation transaction
also uses the authorization lock from CRIT-1.
Do not combine with other feature work.
