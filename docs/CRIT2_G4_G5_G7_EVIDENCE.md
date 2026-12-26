# CRIT-2 — G4, G5, and G7 Evidence Record

**Status:** Design-only evidence. No flags enabled, no cutover performed, no production migration applied.

---

## G4 — Six-issuer inventory and repository assertion design

### Issuer-by-issuer state

| # | Issuer | File | Line | Current state | Core path | Legacy path retained |
|---|---|---|---|---|---|---|
| 1 | Public cancellation (voice/OTP) | `app/api/public/bookings/[id]/cancel/route.ts` | 206 | `issueDrivingRefundOperation` called; `coreSkipStripe` gates the legacy `stripe.refunds.create` | ✅ Admission path behind `CRIT2_CORE_REFUNDS_ENABLED` | Yes — flag-off falls through to legacy |
| 2 | Shared cancel service (`cancelBooking`) | `lib/services/booking-service.ts` | 1238 | `issueDrivingRefundOperation` called; on core-enabled, booking commits without inline Stripe call | ✅ Admission path behind flag | Yes |
| 3 | Admin cancellation approval (`approveCancellation`) | `lib/services/booking-service.ts` | 1601 | `issueDrivingRefundOperation` called; on core-enabled, booking commits, operation identity returned | ✅ Admission path behind flag | Yes |
| 4 | Admin transaction refund | `app/api/admin/transactions/[transactionId]/refund/route.ts` | 313 | `issueDrivingRefundOperation` called; on core-enabled, claim released and operation identity returned; legacy path (`stripe.refunds.create` at line 354) used when flag off | ✅ Admission path behind flag; replay and idempotency normalized | Yes — legacy path at line 354 |
| 5 | Checkout rejection refund (3DS/prepaid) | `app/api/stripe/webhook/route.ts` | 441 | `issueDrivingRefundOperation` called; `coreIssue.enabled` gates skip of legacy path | ✅ Admission path behind flag | Yes |
| 6 | Expired-booking auto-refund | `app/api/stripe/webhook/route.ts` | 1593 | `issueDrivingRefundOperation` called; `coreExpiredSkip` gates bypass of legacy path | ✅ Admission path behind flag | Yes |

### Remaining direct call site

Under `CRIT2_CORE_REFUNDS_ENABLED=false` (the current default), **one `stripe.refunds.create` call remains reachable**: the legacy fallback in the admin transaction refund route at line 354. All other five legacy call sites still exist as fallback code paths but are bypassed when the flag is true. When the flag is true and all six issuers pass through the core path, the remaining direct call in that route is itself inside the `if (!coreIssue.enabled || !coreIssue.result)` block which is not reached.

### G4 repository assertion design

The assertion is implemented as an executable script committed to the branch:

```
node scripts/verify-g4-issuer-cutover.mjs <repo-root>
```

It scans every `.ts` file under `app/` and `lib/`, excluding tests, backups, and pre-refactor snapshots, for direct `stripe.refunds.create` invocations. The authorized executor set currently contains:

- `lib/core-financial/refund-worker.ts` — the sole permitted processor executor.
- `lib/services/stripe.ts` — a generic `createRefund` SDK wrapper holding no issuer logic of its own; no route invokes it (its only textual callers are an unrelated task-creation helper). Listed as an authorized SDK surface, not an issuer path; removing it is hygiene, not cutover.

### G4 assertion execution result (third stage)

Executed at `c67e9d08d` plus the third-stage working tree:

```
G4 ASSERTION: FAIL — reachable legacy Stripe refund issuers remain:
  app/api/admin/transactions/[transactionId]/refund/route.ts:354
  app/api/public/bookings/[id]/cancel/route.ts:237
  app/api/stripe/webhook/route.ts:426
  app/api/stripe/webhook/route.ts:434
  app/api/stripe/webhook/route.ts:437
  app/api/stripe/webhook/route.ts:467
  app/api/stripe/webhook/route.ts:1588
  app/api/stripe/webhook/route.ts:1615
  lib/services/booking-service.ts:1167
  lib/services/booking-service.ts:1289
  lib/services/booking-service.ts:1646
```

The assertion FAILS as expected. The earlier single-site grep understated the residual surface: the full line-level scan reveals every retained legacy call and its adjacent idempotency-key block across all six issuer files. These are flag-off legacy fallback paths coexisting with the core admission branches; none executes when `CRIT2_CORE_REFUNDS_ENABLED=true` routes the issuer into the core path. Removal of every listed site is the authorized cutover activity, after which this assertion must PASS. No fallback has been removed or bypassed in this stage.

---

## G5 — Historical anchor inventory and classification proposal

### What G5 requires

Before the first legacy PaymentIntent can be admitted under the core contract, its anchor must have `historyStatus = CONFIRMED`. That requires an itemized reconciliation pass confirming that:
- All Stripe refund objects for the PaymentIntent are either represented as `HistoricalRefundLedger` rows or classified as `AnchorUnresolvedExposure` HELD holds.
- The sum of `historicalConfirmedCents` plus any active holds does not exceed `amountCapturedCents`.
- No unattributed amount creates optimistic headroom.

### New anchors (U-2 resolution)

Anchors created for new PaymentIntents (those with no pre-existing `Transaction REFUND` rows, `Booking.stripeRefundId`, or external processor outcomes) are classified `NEW_NO_LEGACY` by `classifyAnchorAdmissionMode()` and start `historyStatus = CONFIRMED`. They bypass G5 because there is nothing to reconcile.

The classification is evidence-based, not time-based. The `classifyAnchorAdmissionMode` function checks:
1. Existing anchor row: returns its current `historyStatus`.
2. `Transaction.type = REFUND` row with `stripePaymentIntentId` or `metadata.stripePaymentIntentId` matching the PI.
3. `Booking.stripeRefundId` set when `booking.paymentIntentId` matches.

If no evidence is found, the PI is treated as new and the anchor starts CONFIRMED.

### Proposed G5 classification procedure (not yet executed)

A read-only inventory run against the production database, to be authorized separately:

1. For each `PaymentIntent` referenced by a `Booking.paymentIntentId` or `Transaction.stripePaymentIntentId` that has associated `Transaction.type = REFUND` rows:
   - Query Stripe's refund list paginated by `payment_intent`.
   - Match by `metadata.drivebookOperationId` (for post-cutover refunds) or by legacy idempotency key reconstruction where possible.
   - Classify each external Stripe refund as: `CONFIRMED_ATTRIBUTED` (matches a local record), `UNATTRIBUTED_HOLD` (no local match), or `UNRETRIEVABLE` (Stripe returns no object).
   - Compute `safe_headroom = capturedAmount − Σ confirmed − Σ holds`.
   - Flag the PI if `safe_headroom < 0` (over-refunded, integrity error).
2. Import `CONFIRMED_ATTRIBUTED` amounts as `HistoricalRefundLedger` rows with `stripeRefundId` uniqueness.
3. Create `AnchorUnresolvedExposure` HELD rows for `UNATTRIBUTED_HOLD` and `UNRETRIEVABLE` amounts.
4. Set `historyStatus = CONFIRMED` only when every refund object is classified and no unresolved holds remain ambiguous.
5. Produce the per-PaymentIntent sign-off report and submit for owner approval.

**G5 is not yet executed. No production data has been read or modified.**

---

## G7 — Stripe v1 API idempotency and refund status (documented evidence)

### Verified against Stripe documentation (current API v1 reference)

Evidence retrieved from `https://docs.stripe.com/api/idempotent_requests` and `https://docs.stripe.com/api/refunds/object`:

| Property | Documented behavior | Implication for the contract |
|---|---|---|
| Idempotency key retention | Stripe saves the first response (including 5xx) **after endpoint execution begins**. Keys are removed **after at least 24 hours**. | The 23-hour conservative safe window in the contract is consistent with this. Keys pruned after 24h mean a later retry with the same key may execute as a new request. The contract requires reconciliation before any post-window retry. |
| Response caching scope | First response after execution begins is cached. Requests that fail validation **before** execution begins are **not** cached and may be safely retried. | NEVER-BEGAN classification (pre-execution failure: DNS, connection refused) is correctly retryable without reconciliation. |
| Parameter mismatch | Reusing a key with different parameters after removal raises an error. | The contract's immutable `requestFingerprint` prevents parameter drift on retry. |
| Refund object statuses | `pending`, `requires_action`, `succeeded`, `failed`, `canceled` | Mapped exactly in the contract's terminal routine. |
| Refund listing by PI | `/v1/refunds?payment_intent={id}` with cursor pagination supported | Enables paginated exact-identity adoption in the reconciliation path. |
| Refund metadata | Key-value map attached at creation | The contract writes `drivebookOperationId` and `drivebookAttemptNumber` for exact-identity adoption. |

### Pinned version (`2026-02-25.clover`) verification status

The documentation above is for the current Stripe API reference (not version-specific). **Test-mode verification against the pinned `2026-02-25.clover` configuration has not been performed.** This remains an open prerequisite for worker enablement (G7 incomplete). Completion requires:
- Creating a Stripe test-mode API key with the pinned version set.
- Issuing a test refund and observing the idempotency caching behavior: same key returns cached response; key after 24h+ treated as new; 5xx cached after execution begins.
- Verifying the refund object status surface (`pending`, `requires_action` availability for the supported payment methods in the DriveBook configuration).
- Recording the results as the G7 evidence artifact.

**No test-mode Stripe calls have been made. G7 remains open.**
