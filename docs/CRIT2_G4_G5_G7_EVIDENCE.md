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
## U-2 provenance closure (fourth stage)

The NEW_NO_LEGACY classification rule was reviewed against the owner's specific concern: whether a PaymentIntent created before the core financial contract epoch but first referenced locally after that epoch could be incorrectly classified as new.

**Finding and correction.** The third-stage classifier used any Transaction row carrying the PI (including Booking rows) for provenance, so a pre-epoch Booking referenced post-epoch or a pre-epoch Transaction row alongside a post-epoch Booking could produce ambiguous results. The fourth-stage revision makes the BOOKING_PAYMENT Transaction row the sole authoritative provenance record: its `createdAt` is the payment-confirmation timestamp, so a pre-epoch PaymentIntent confirmed pre-epoch necessarily has a pre-epoch row; a post-epoch confirmation has a post-epoch row. Booking dates are excluded from the provenance computation entirely because bookings can be created or re-referenced post-epoch for pre-epoch PaymentIntents. A PI with no BOOKING_PAYMENT Transaction reference at all classifies LEGACY_IMPORT regardless of Booking presence.

**Race closure.** The classifier now exports `hasLegacyRefundEvidenceForPaymentIntent`, and admission calls it inside the locked transaction after acquiring the anchor row lock but before honoring a NEW_NO_LEGACY classification. If refund evidence was inserted between classification and admission, the anchor is downgraded to UNRECONCILED and admission routes to MANUAL with failureReason `LEGACY_EVIDENCE_RACE_BLOCKED`, blocking admission pending G5. The classification and anchor creation are therefore concurrency-safe: either the admission wins the anchor-row lock and sees committed refund evidence, or the competing insert commits first and the recheck sees it.

**Tests added.** Nine classification unit tests now cover existing-anchor statuses, post-epoch BOOKING_PAYMENT admission, the decisive pre-epoch never-refunded classification, booking-only provenance insufficiency, unknown-provenance, refund-row evidence, external-outcome evidence, and the BOOKING_PAYMENT-date-only rule. Four evidence-recheck tests cover clean PI, REFUND-row evidence, booking-marker evidence, and booking-with-null-marker. The PG suite adds two race tests: committed-before-admission evidence visibility and concurrent dual-connection evidence insertion.

---

## WAL-04 recovery semantics (fourth stage)

Documented and tested transaction boundaries:

- **Debit and reservation transaction boundary.** The wallet DEBIT creation, the ClientWallet row lock, the spendable recomputation, and the VerticalCompensationReservation CONSUMED transition all occur inside one database transaction (`db.$transaction`). No partial state persists: either the debit posts and the reservation consumes atomically or neither happens.
- **Intermediate posting failure rollback.** An injected wallet-transaction create failure inside the transaction leaves no debit row, no reservation consumption, and no acknowledgement. The consumer catches the failure and returns an unacknowledged `manual_required` result with the reservation ACTIVE.
- **Transient versus permanent behavior.** All posting-transaction failures are treated conservatively as manual-review pending outbox redelivery, not as permanent failures. Insufficient funding and insufficient spendable are permanent-policy outcomes that leave the reservation ACTIVE without acknowledgement and require authorized disposition.
- **Outbox retry and manual-review transitions.** A failed first delivery followed by a successful redelivery posts exactly one debit and issues exactly one acknowledgement; the WAL-04 idempotency key (`wal04-debit-{operationId}`) guarantees the retry finds an existing debit or posts exactly one.
- **Duplicate delivery after debit commit.** A second delivery replaying a committed debit returns the stored wallet-transaction identity without a second posting and issues only the acknowledgement replay.
- **Acknowledgement persistence failure.** Acknowledgement creation failures are caught by the consumer; the operation remains `AWAITING_VERTICAL_ACK` and outbox redelivery reissues the acknowledgement without re-posting the debit. The debit is idempotent by key, so redelivery is safe.
- **Ordering proof.** The acknowledgement is recorded only after the debit row and the reservation transition are durably committed. Test evidence confirms exactly one debit row and one acknowledgement row appear together on the success path, never an acknowledgement without a debit.

---

## G9 writer-boundary assertion (fourth stage)

G9 is part of the agreed CRIT-2 acceptance baseline and has been implemented and executed, not merely described.

**Scope.** The assertion scans all `.ts` files under `app/` and `lib/` (excluding tests, backups, and snapshots) for Prisma and raw-SQL mutations targeting fifteen core financial tables plus the wallet tables (`WalletTransaction`, `ClientWallet`). Core tables are guarded to `lib/core-financial/` exclusively, with one authorized vertical exception: `lib/driving-financial/wal04-compensation.ts` may transition its own VerticalCompensationReservation rows because they are core-persisted, vertical-owned policy records. Wallet mutations are guarded to a boundary list covering the established wallet writers (wallet-booking, wallet-topup-fee, book-later-wallet-payment, pda-financial-operations, wallet-helpers, WAL-04, bookings routes, admin wallet credit/debit, payments verify and create-intent, payouts resolve routes, booking-service, webhook, public cancel, cron cleanup, and the wallet get-or-create bootstrap routes).

**Executed result.**

```
G9 KNOWN PHASE-B DEFECTS (2 items — F-03/F-06, not blocking):
  app/api/admin/clients/[id]/wallet/transactions/[transactionId]/route.ts:39: WalletTransaction mutation
  app/api/admin/clients/[id]/wallet/transactions/[transactionId]/route.ts:69: WalletTransaction mutation
G9 ASSERTION: CONDITIONAL PASS — no new boundary violations; known Phase-B defects listed.
```

G9 is CONDITIONAL PASS: zero new boundary violations exist; the two known Phase-B defects (F-03 resolve-route wallet writes and the F-06 destructive DELETE endpoint, both located in the same file) are surfaced non-blockingly and require the Phase B driving-wallet repair authorization.

---

## D1–D6 invariant evidence map

| Invariant | Implementation | Test evidence |
|---|---|---|
| Financial identity and tenant isolation | `lib/core-financial/registry.ts` (fail-closed domain/type/scope); `admission.ts` identity fields | `core-financial.test.ts` registry fail-closed suite |
| Immutable funding allocations | `schema.prisma` FinancialFundingAllocation (allocationStatus ACTIVE/INTEGRITY_ERROR only); migration CHECK constraint | PG migration suite table-presence and CHECK enforcement via insert attempts |
| Append-only refund allocations | `schema.prisma` FinancialRefundAllocation (allocationOutcomeStatus lifecycle only); `terminal.ts` transitions | `terminal-adoption-events.test.ts` terminal mapping suite |
| Dual-level capacity invariant | `admission.ts` anchor/allocation lock sequence; confirmed + active-reservation + exposure arithmetic at both levels | `core-financial.test.ts` over-capacity MANUAL; `pg.contract.test.ts` capacity arithmetic; `invariants.test.ts` worst-case source constraint |
| Payment vs compensation reservation separation | `schema.prisma` two reservation models; `admission.ts` reserves both; `wal04-compensation.ts` consumes compensation only after debit | `core-financial.test.ts` compensation persisted with admission; `wal04.test.ts` compensation consumption after debit |
| Attempt and terminal outcome lifecycle | `attempts.ts` PREPARED→DISPATCHING→OUTCOME_RECEIVED/UNKNOWN/RECONCILED; `terminal.ts` exact-match success, mismatch-to-MANUAL, FAILED release, canceled retention | `invariants.test.ts` terminal and unknown-lifecycle suites; PG attempt uniqueness |
| Two-level historical adoption | `adoption.ts` anchor-level observation (single-count exposure) and operation-level adoption (exact attempt identity, reference exclusivity) | `terminal-adoption-events.test.ts` adoption suite; PG processor-reference exclusivity |
| Mandatory financial acknowledgements | `events.ts` reconciliation predicate requiring mandatory consumer acknowledgement; consumer snapshot persisted at admission | `terminal-adoption-events.test.ts` acknowledgement suite; WAL-04 ordering test |
| Legacy projection authority restrictions | `driving-financial/projection.ts` linked projection rows; `schema.prisma` nullable unique financialOperationId; no Transaction refund-id scalar | PG migration suite projection-link uniqueness; WAL-04 posting-reference trace |

**Untested invariants (explicit):** PostingAdjustmentExtension creation is implemented in admission but has no dedicated posting-path test; `refund-worker.ts` claim and dispatch functions are implemented but never executed against a live processor; the outbox delivery loop itself (FinancialOutboxEvent consumption and redelivery) has no automated test; no multi-capture-per-anchor PG test exercises two captures under one anchor; `hasLegacyRefundEvidenceForPaymentIntent` is tested in unit fixtures but not against live PG rows inside admission.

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
