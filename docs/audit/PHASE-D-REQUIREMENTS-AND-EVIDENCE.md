# Phase D — SaaS Interim Platform Transaction Fee: Requirements and Evidence Review

Status: **REQUIREMENTS AND EVIDENCE REVIEW ONLY — NO CODE CHANGED.**

Phase D is the SaaS interim platform transaction fee charged to the provider, deducted from settlement (never added to customer checkout price). Live activation is blocked pending external inputs. This dossier records the current code state, the approved provisional mechanics, the schema-drift prerequisites, and the evidence items that must be resolved before any fee implementation is activated.

Financial release context: Phases A, B, C, F and E are CLOSED. `saasPaymentsEnabled` remains false. DIRECT 503 guards and `assertPlatformPaymentMode()` remain in force. Marketplace commission, payout, and platform-fee calculations are untouched by anything in this dossier.

---

## 1. Verified current state (evidence)

Every claim below was verified against source at HEAD `b041b302f`.

### 1.1 What exists today

| Item | Evidence |
|---|---|
| Activation gate, default OFF | `lib/services/saas-gate.ts` reads `PlatformSettings.saasPaymentsEnabled` (`findFirst`, fail-closed on any error); blocks SAAS businessModel and explicitly-set DIRECT. Migration `20261212000000_add_saas_payments_flag` adds the column `BOOLEAN DEFAULT false` |
| Gate coverage | 12 booking/payment creation routes + quote accept + confirm-package-booking return 503 `SAAS_PAYMENTS_NOT_ENABLED` while the flag is off (Phase A closure evidence) |
| SaaS commission | `getEffectiveCommissionRate(tier, businessModel)` returns 0 for SAAS, tier rate for MARKETPLACE, throws `UNKNOWN_BUSINESS_MODEL` otherwise (Phase C closure) |
| Quote payment records | `handleCheckoutComplete()` writes the Booking payment snapshot, BOOKING_PAYMENT Transaction row, LedgerEntry, PI metadata, under a Serializable transaction with an atomic claim and partial-failure recovery (Phase E closure) |
| Card-refund compatibility | `cancelBooking()` treats `source === 'saas_booking'` with a stored `paymentIntentId` as card-paid: Stripe refund + wallet DEBIT + card-destination ledger reversal (Phase F/E closures) |
| Reconciliation basis | reconcile-stripe Check 4 derives `chargedAmount` from the BOOKING_PAYMENT Transaction row, falling back to booking price only for legacy rows without a Transaction row |

### 1.2 What does NOT exist today (fee-related)

| Item | Evidence |
|---|---|
| `Booking.saasTransactionFee` | Absent from `prisma/schema.prisma` Booking model |
| `PlatformSettings.saasTransactionFeePercent` | Absent from the PlatformSettings model (schema lines ~741–765) |
| `PlatformSettings.saasPaymentsEnabled` in the Prisma schema | **Absent from the model** — the Phase A migration added the DB column, but the typed schema field was never added. `saas-gate.ts` reads it via `(prisma as any)`. This is schema drift (same class as MIG-CHAIN-01) and a Phase D prerequisite (§3.1) |
| Any fee calculation code | No code path computes, stores, or deducts a SaaS transaction fee |

### 1.3 Dormant commission plumbing that must be resolved before activation

| Item | Evidence | Why it matters for Phase D |
|---|---|---|
| `application_fee_amount` on the quote checkout session | `lib/services/saas-payment.ts` computes `applicationFeeAmount` when `businessConfig.capabilities.commission` is true and `commissionPercent > 0`, and sets `payment_intent_data.application_fee_amount` | Stripe Connect-only parameter with no `transfer_data.destination` — bookkeeping on a platform-owned charge whose income is invisible to revenue reporting. Amendment 15.A4 requires replacing this path with an internal DriveBook record + weekly payout deduction. Currently dormant: SaaS templates run commission capability off, so the amount computes to 0 and the parameter is omitted. `handleCheckoutComplete()` still reads `payment_intent.application_fee_amount` for platformFee; once the parameter is removed, SaaS platformFee/commissionFraction resolve to 0, consistent with Phase C |
| `?? 15` silent default in config assembly | `lib/core/business-config.ts:182` — `Number(settings?.commissionRate ?? 15)` gated behind `capabilities.commission` | Amendment requirement: unconfigured commission must fail to 0, never silently default to 15%. Capability-gated today (commission off ⇒ 0) so dormant, but removal is a pre-activation code item |
| Driving template commission | `lib/templates/driving/config.ts` — `paymentModel: 'marketplace'`, `commission: true`, `commissionPercent: 15` | Correct for the marketplace driving product. Open product decision (from §15.2): whether a driving provider ever operating under a SaaS quote flow pays 0%. Quote checkout currently only executes for `paymentModel: 'saas'` configs, so no live path is affected; record the decision before activation |

---

## 2. Approved provisional fee mechanics (design only — not implemented)

Provisional rate: **3.6%**, deducted from the provider's settlement. Customer checkout price is unchanged — the fee is a provider-side contractual charge, consistent with the RBA card-surcharge prohibition effective 1 October 2026.

Approved representation (Option B, per §15A.4):

- `Booking.commissionRate = 0` and `Booking.platformFee = 0` for SaaS (clean zeros — Phase C behaviour preserved)
- New field `Booking.saasTransactionFee = price × saasTransactionFeeRate` for SAAS bookings only while the fee flag is on
- New setting `PlatformSettings.saasTransactionFeePercent`
- Fee terminates for a provider when DIRECT payment activates for that provider
- Benefit of a dedicated field: `platformFee` carries marketplace semantics consumed by financial reports and payout integrations; overloading it would silently change the meaning of existing readers

Fee must be implemented behind a **default-OFF feature flag**, separate from `saasPaymentsEnabled`, so flag-off output is byte-identical to Phase C/E output (parity asserted by tests), and flag-on behaviour is verifiable in a test environment before commercial approval.

---

## 3. Prerequisites

### 3.1 Schema prerequisites (must land with, or before, any fee code)

1. Add `saasPaymentsEnabled Boolean @default(false)` to the PlatformSettings model in `prisma/schema.prisma`, reconciling the schema with the Phase A migration column. This removes the `as any` access in `saas-gate.ts` and makes typed/admin wiring possible.
2. Add `saasTransactionFeePercent` (PlatformSettings) and `saasTransactionFee` (Booking, `Decimal @db.Decimal(12,2) @default(0)`) behind the default-OFF fee flag.
3. Run the existing `prisma migrate diff` discipline (MIG-CHAIN-01 closure pattern) so schema and migration chain stay identical.

### 3.2 Code prerequisites (flagged, not started)

1. Replace the `application_fee_amount` path in `saas-payment.ts` with an internal record: stop sending the Stripe parameter; derive SaaS platformFee as 0 (Phase C); record the fee amount internally and deduct it from the weekly payout keyed to the Transaction row (Amendment 15.A4).
2. Remove the `?? 15` default in `lib/core/business-config.ts:182` — unconfigured commission resolves to 0.
3. Fee calculation on booking/payment completion for SAAS only, storing `saasTransactionFee` and reducing `providerPayout` by the fee amount while the flag is on.
4. Tests: flag-off parity with Phase C/E output across creation paths; flag-on fee math (`saasTransactionFee = price × rate`, `providerPayout = price − fee`, `platformFee = 0`, `commissionRate = 0`); marketplace rows carry no fee field value changes; flag-off after flag-on leaves no residual fee on new rows; cumulative ledger/reconciliation treatment of the fee as a distinct internal entry.

### 3.3 External inputs required before activation (blocking)

| # | Input | Owner | Blocks |
|---|---|---|---|
| X-1 | Stripe written confirmation on the six WLA-002 items plus item 7a (whether "Stripe handles pricing" can serve PLATFORM destination charges and future DIRECT `fees_collector: "stripe"` simultaneously under one AU platform agreement) | Stripe | Any fee-rate fixation and any Connect pricing change |
| X-2 | Actual processing-cost data: domestic vs international card mix across realistic SaaS transaction sizes ($50–$150) | Finance/ops | Rate confirmation — 3.6% covers domestic at current pricing; international cards are loss-making at typical ticket sizes (Section 15B table), so the mix must be measured, not estimated |
| X-3 | Australian legal/accounting review: GST treatment of a provider-side platform transaction fee; ACL/RBA compliance of a provider-side contractual fee (not a customer card surcharge); disclosure wording | Lawyer + accountant | Provider agreement publication and any activation |
| X-4 | Executed provider agreement disclosing: the fee, its calculation method, refund treatment (whether the fee is returned to the provider when a booking is refunded), and dispute/chargeback fee bearing | Legal/business | Activation for any provider |

### 3.4 Activation gates (all must pass; none may be waived by code work alone)

1. Schema prerequisites merged with clean `migrate diff`.
2. Flagged code merged with flag-off parity tests green and flag-on fee math verified in a test environment.
3. X-1 through X-4 resolved and archived against this dossier.
4. Phase G enforcement posture confirmed (PREMIUM-only SaaS) so the fee applies only to correctly entitled accounts.
5. Explicit owner sign-off recorded in the tracker before `saasPaymentsEnabled` — and separately the fee flag — may be turned on for any pilot provider.

---

## 4. Explicitly not done in this review

- No schema, migration, service, route, or test file was modified.
- `saasPaymentsEnabled` remains false; the Phase A gate and all DIRECT guards are unchanged.
- Marketplace commission, payout cadence, wallet/package flows, and historical booking records are untouched.

---

## 5. Standing review constraints (reviewer-acknowledged)

1. **Schema drift is a prerequisite, not current work.** `PlatformSettings.saasPaymentsEnabled` missing from the Prisma model is recorded as a Phase D schema prerequisite (§3.1). The schema is not modified during this evidence-only phase.
2. **Dormant commission code must be resolved before activation.** The `application_fee_amount` path (`lib/services/saas-payment.ts`) and the `?? 15` fallback (`lib/core/business-config.ts:182`) remain dormant but must be removed/replaced before `saasPaymentsEnabled` can be turned on; otherwise enabling SaaS could expose unintended commission behaviour.
3. **3.6% is provisional and evidence-dependent.** The domestic-coverage claim is not sufficient evidence for adopting the rate. Actual Stripe costs, card mix, transaction sizes, refund and dispute fees (X-2) must inform the final rate. The RBA/ACL and GST conclusions require professional Australian legal and accounting review (X-3); the proposed treatment in this dossier is a hypothesis to be confirmed, not an established position by virtue of being documented.

## 6. Evidence instruments

- **X-1 instrument:** `docs/audit/PHASE-D-STRIPE-EVIDENCE-RECORD.md` — ready-to-send Stripe enquiry (Q1–Q8, reconciling the WLA-002 numbered items, the tracker six-item summary, and amendment item 7a, plus a platform-pricing/rates question feeding X-2) with an answer-capture table defaulting to "Awaiting Stripe". Written answers only; transcripts archived under `docs/audit/stripe-correspondence/`.
- X-2/X-3/X-4 instruments are defined by their evidence rows in §3.3; their capture formats will be created when data or advice arrives.
