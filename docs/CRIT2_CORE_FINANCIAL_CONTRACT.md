# CRIT-2 — Core Financial Contract (Ratified Revisions 2 through 2.1.2)

**Status:** Ratified design contract. Implementation on `crit-2/core-financial` is code-complete and automated-verification-complete; operational activation is not authorized.
**Architecture:** DRIVEBOOK-ARCH-001 (core mechanisms; vertical financial policy).
**F-02 disposition:** Adapt — `FinancialOperation` is the authoritative refund history; legacy `Transaction` REFUND rows are derived projections linked by `financialOperationId`; no `Transaction.stripeRefundId` scalar exists.

## Normative summary

- **Identity:** every operation carries `sourceDomain`, `tenantBusinessId`, `originatingOperationType`, `originatingOperationId`, `callerScope`, `idempotencyKey`, `actorType`, `actorId`. Registries (`FinancialDomainRegistry`, `FinancialCallerScope`) fail closed for unknown or disabled domains, operation types, and caller scopes.
- **Idempotency:** permanent application identity unique on `(sourceDomain, tenantBusinessId, callerScope, idempotencyKey)`; immutable canonical `requestFingerprint`; identical replay returns the existing operation; differing fingerprint rejects with `FIN_IDEMPOTENCY_CONFLICT`.
- **Anchor and captures:** `FinancialAnchor` keyed by composite processor scope plus payment reference; append-only `FinancialCapture` ledger; `capturedMinorUnits` is the confirmed capture sum; currency exponent resolved per currency/processor rules and pinned.
- **Funding basis:** immutable `FinancialFundingAllocation` (capture → funding source, statuses ACTIVE | INTEGRITY_ERROR) separated from append-only `FinancialRefundAllocation` (operation → funding allocation, outcome ADMITTED | CONFIRMED | ATTEMPTED | HELD).
- **Capacity invariant:** per funding allocation and per anchor, confirmed refunds + active payment-refund reservations + unresolved exposure ≤ allocated/captured amount; `AnchorUnresolvedExposure` counts once at anchor level while constraining each source worst-case; projections display ranges while `ALLOCATION_UNRESOLVED`.
- **Reservations:** core `PaymentRefundReservation` participates in captured-funds caps; `VerticalCompensationReservation` is core-persisted, vertical-owned policy and participates in no processor cap. Over-capacity requests admit to MANUAL retaining the requested amount with no reservation and block the anchor pending disposition.
- **Lifecycles:** operation PENDING | UNKNOWN | SUCCEEDED | FAILED | MANUAL with reconciliationStatus OPEN | AWAITING_VERTICAL_ACK | RECONCILED | BLOCKED; attempts PREPARED | DISPATCHING | OUTCOME_RECEIVED | UNKNOWN | RECONCILED with `(operationId, attemptNumber)` uniqueness and keys `refund-{operationId}-a{n}`; PREPARED crashes re-dispatch the same attempt; post-DISPATCH ambiguity is UNKNOWN; elapsed time never authorizes a new attempt.
- **Terminal routine:** exact principal/currency match required for ordinary success; atomic status, allocation CONFIRMED, reservation RELEASED, `ProcessorReference` adoption, attempt RECONCILED, and outbox event; mismatches route to MANUAL with the actual observation recorded as an unresolved exposure; FAILED releases reservations and marks allocations ATTEMPTED; provider pending/requires-action map to UNKNOWN; canceled maps to MANUAL with reservation retained.
- **Adoption:** `ExternalProcessorOutcome` records anchor-level observations exactly once; operation-level adoption requires exact operation/attempt identity or authorized disposition; processor references are exclusive per `(processorScopeKey, objectType, objectId)`; adoption reduces the matching exposure atomically.
- **Events:** terminal transitions commit a `FinancialOutboxEvent`; verticals acknowledge via `VerticalOutcomeAcknowledgement` unique on `(eventId, consumerIdentity)`; mandatory consumers participate in the reconciliation predicate; observers (including the cancellation-approval email) never block it; MANUAL_HOLD blocks; compensation reservations transition only through acknowledgement.
- **Legacy projections:** refund projection rows link `financialOperationId` (unique where non-null); original payment status derives from confirmed allocations with exact equality flipping to REFUNDED and excess flagged INTEGRITY_ERROR without normalization; persisted vocabulary uses the schema's existing status strings (`SETTLED`, `REFUNDED`).

## Implementation map

| Contract area | Files |
|---|---|
| Registries, fingerprint, admission, attempts, terminal, adoption, events | `lib/core-financial/{registry,fingerprint,admission,attempts,terminal,adoption,events}.ts` |
| Driving issuer adapter and worker | `lib/core-financial/{driving-issues,refund-worker}.ts` |
| Vertical policy and projections | `lib/driving-financial/{refund-policy,projection,outcome-consumer}.ts` |
| Schema models | `prisma/schema.prisma` (Financial* models; `Transaction.financialOperationId`) |
| Guarded migration | `prisma/migrations/20261226000000_crit2_core_financial_contract/migration.sql` |
| Issuer integrations (flag-gated) | admin transaction refund route; `booking-service.ts` cancel/approve paths; public cancel route; Stripe webhook checkout-rejection and expired-payment paths; admin cancellation approval wrapper |
| Reporting | admin revenue route exposes operation-derived refund counts alongside legacy aggregates |
| Tests | `lib/core-financial/__tests__/` and `lib/driving-financial/__tests__/` |

## Activation flags

- `CRIT2_CORE_REFUNDS_ENABLED=true` routes issuers onto core admission (legacy paths otherwise untouched).
- `CRIT2_WORKER_ENABLED=true` permits processor dispatch from the refund worker.
Both default off. Shared/staging/production migration, issuer cutover, historical adoption, worker activation, and reconciliation activation each require separate explicit authorization.
