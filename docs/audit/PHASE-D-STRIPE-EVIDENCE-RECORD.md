# Phase D — Stripe Question-and-Answer Evidence Record (X-1)

Status: **EVIDENCE INSTRUMENT PREPARED — AWAITING STRIPE WRITTEN ANSWERS.**

This record is the X-1 deliverable from `PHASE-D-REQUIREMENTS-AND-EVIDENCE.md`. It contains the ready-to-send Stripe enquiry and the answer-capture table. No code, schema, migration, route, or test file accompanies this record.

## Standing review constraints (acknowledged, binding on Phase D)

1. **Schema drift is a prerequisite, not current work.** `PlatformSettings.saasPaymentsEnabled` is absent from the Prisma model though present as the Phase A migration column. It is recorded as a Phase D schema prerequisite to land with any fee code — not a reason to modify the schema during this evidence-only phase.
2. **Dormant commission code must be resolved before activation.** The `application_fee_amount` path in `saas-payment.ts` and the `?? 15` fallback in `business-config.ts` stay dormant but must be removed/replaced before `saasPaymentsEnabled` can be turned on; otherwise enabling SaaS could expose unintended commission behaviour.
3. **3.6% is provisional only.** The domestic-cost coverage claim is not sufficient evidence for adopting the rate. Actual Stripe costs, card mix, transaction sizes, refunds and dispute fees must inform the final rate (X-2). The RBA/ACL and GST conclusions require professional Australian legal and accounting review (X-3); the dossier's proposed treatment is a hypothesis to be confirmed, not an established position by virtue of being documented.

## Reconciliation of question sources

The WLA-002 decision document (`docs/audit/WLA-002-SETTLEMENT-DECISION.md`) lists seven numbered confirmation items and requires written answers to items 1–4 before any DIRECT Phase 1 work. The tracker's six-item summary additionally foregrounds pricing-arrangement coexistence, which amendment item 7a made explicit. This record carries the union as Q1–Q8 so that neither source's requirements are dropped. The answers also close WLA-002 Phase 0 and feed the X-2 cost analysis.

## Ready-to-send Stripe enquiry

> Subject: Australian Connect platform — direct-charge eligibility, account capabilities, and pricing-arrangement questions
>
> DriveBook operates an Australian Stripe account as a Connect platform. Today all connected accounts are used for PLATFORM-mode destination charges (platform collects funds and pays providers via transfers). We are scoping a second payment model for a subset of connected accounts ("SaaS providers"): direct charges on the connected account with `fees_collector: "stripe"`, where the connected provider handles their own customer refunds and disputes. We need written confirmation on the following before proceeding. Where an answer differs between account types (Express, Standard, Custom, Accounts v2), please state the answer per account type.
>
> **Q1 — Australian platform eligibility for direct charges.** Confirm DriveBook's Australian Stripe account can operate as a Connect platform using direct charges with `fees_collector: "stripe"` for selected connected accounts, alongside continued destination charges for other connected accounts.
>
> **Q2 — Full Dashboard access and Express migration.** Confirm connected accounts can receive full Stripe Dashboard access (not Express Dashboard), since Express Dashboard does not support self-service dispute handling. If Standard accounts or Accounts v2 are required, confirm whether our existing v1 Express accounts can be migrated in place or must be replaced with new account creation and provider re-onboarding, and describe the migration path and any Managed Risk approval required.
>
> **Q3 — Provider dispute responsibility under `fees_collector: "stripe"`.** Confirm that under this direct-charge configuration the connected provider — not DriveBook — is responsible for responding to and funding chargebacks and disputes on their customer payments.
>
> **Q4 — Stripe loss liability.** Confirm whether Stripe absorbs negative balances (`losses_collector: "stripe"`) under the `fees_collector: "stripe"` direct-charge model for Australian accounts, or state the alternative loss allocation.
>
> **Q5 — Connecting providers' existing Stripe accounts.** Confirm whether providers can connect Stripe accounts they already own (not created by DriveBook) to the platform for this model, and state the onboarding requirements and any capability differences versus platform-created accounts.
>
> **Q6 — One pricing arrangement serving both charge types (hybrid use).** Can DriveBook select "Stripe handles pricing" as its platform pricing arrangement while continuing to run PLATFORM destination charges for marketplace providers and direct charges with `fees_collector: "stripe"` for SaaS providers — i.e., does one pricing arrangement serve both charge types simultaneously under a single Australian platform agreement? If not, state what arrangement applies to each charge type.
>
> **Q7 — Revenue-share programme eligibility (secondary).** Confirm whether DriveBook qualifies for Stripe's revenue-share programme under the "Stripe handles pricing" model and what the terms are. This is optional post-launch revenue, not a pilot requirement.
>
> **Q8 — Platform-account pricing facts for cost modelling.** For our Australian platform account, please confirm in writing: (a) the current domestic and international card processing rates applicable to charges on the platform account (including destination charges, where the platform pays processing); (b) any per-active-connected-account or payout fees that apply under the "Stripe handles pricing" arrangement to destination-charge usage; and (c) refund and dispute fee amounts borne by the platform for destination charges. We need these figures to model a provider-side transaction fee from measured costs rather than estimates.

## Answer-capture table

Completion rule: an answer counts as evidence only when it is **written** — an email reply or support-thread transcript quoting Stripe's statement, or a document Stripe supplies. Verbal call notes are not evidence. Store transcripts (or ticket references) under `docs/audit/stripe-correspondence/` and record the reference here.

| Q | Question (short) | Stripe written answer (summary) | Channel & date | Reference (ticket/thread/doc) | Implication for DriveBook decision | Gates satisfied | Status |
|---|---|---|---|---|---|---|---|
| Q1 | AU direct-charge eligibility with `fees_collector: "stripe"` | — | — | — | Determines whether the preferred DIRECT architecture is available to an AU platform at all | WLA-002 item 1; DIRECT Phase 0 | Awaiting Stripe |
| Q2 | Full Dashboard access; Express→v2 migration path | — | — | — | Determines account type for SaaS providers and whether existing Express accounts are reusable or must be replaced | WLA-002 items 2 & 5; DIRECT Phase 0 | Awaiting Stripe |
| Q3 | Provider bears disputes/chargebacks | — | — | — | Confirms refund/dispute authority allocation assumed by the DIRECT design | WLA-002 item 3; DIRECT Phase 0 (items 1–4 mandatory pre-Phase 1) | Awaiting Stripe |
| Q4 | Losses allocation (`losses_collector: "stripe"`) | — | — | — | Determines negative-balance risk bearing under DIRECT | WLA-002 item 4; DIRECT Phase 0 (items 1–4 mandatory pre-Phase 1) | Awaiting Stripe |
| Q5 | Providers connect own existing Stripe accounts | — | — | — | Determines onboarding path and provider friction for the DIRECT pilot | WLA-002 item 6 | Awaiting Stripe |
| Q6 | One pricing arrangement serving destination + direct charges | — | — | — | Determines whether hybrid PLATFORM+DIRECT operation needs one arrangement or two, and whether marketplace destination-charge costs change | Tracker six-item summary; amendment 7a; X-1 for Phase D rate modelling | Awaiting Stripe |
| Q7 | Revenue-share eligibility and terms | — | — | — | Optional post-launch revenue stream only; never a pilot blocker | WLA-002 item 7 (secondary) | Awaiting Stripe |
| Q8 | AU platform processing/payout/refund/dispute fee facts | — | — | — | Supplies the cost inputs X-2 must combine with measured card mix and ticket sizes to fix or adjust the provisional 3.6% fee | X-1→X-2 linkage; Phase D rate confirmation | Awaiting Stripe |

## How answers are consumed

- **Q1–Q4** close the WLA-002 mandatory pre-Phase-1 set; DIRECT remains blocked until they are answered in writing and reviewed.
- **Q6** determines the pricing-arrangement posture recorded in Section 15B/15C (corrected) — including whether marketplace destination-charge costs change under the chosen arrangement. Any change to marketplace cost assumptions is escalated to the product owner before acceptance; marketplace economics are not altered as a side effect.
- **Q8** feeds the X-2 cost model together with measured domestic/international card mix across realistic ticket sizes ($50–$150) and observed refund/dispute frequencies. The provisional 3.6% is retained until that model is complete; no rate is adopted from this record alone.
- All answers are archived against this record before Phase G posture is confirmed and before any Phase D implementation begins.

## Explicitly not done in this deliverable

- No schema, migration, service, route, or test file modified; no test run required (zero code changed).
- `saasPaymentsEnabled` remains false. DIRECT guards unchanged. Marketplace economics untouched. Phase D fee remains unimplemented.

---

## 7. Email submission pack (for support@drivebook.com.au via Zoho Mail)

The chat environment cannot send mail (Zoho CRM integration only, no Zoho Mail). The enquiry below is paste-ready plain text — copy the Subject and Body exactly into a new Zoho Mail message addressed to Stripe support. Preferred submission channel: the Stripe Dashboard support/contact form on the DriveBook platform account, so the reply arrives as a written ticket thread by default; if the thread starts by email, keep the ticket number once Stripe assigns one.

**To:** Stripe support (Dashboard support form, or the Stripe support contact for the DriveBook AU platform account)
**From:** support@drivebook.com.au
**Subject:** Australian Connect platform — direct-charge eligibility, account capabilities, and pricing-arrangement questions

**Body:**

DriveBook operates an Australian Stripe account as a Connect platform. Today all connected accounts are used for PLATFORM-mode destination charges (platform collects funds and pays providers via transfers). We are scoping a second payment model for a subset of connected accounts ("SaaS providers"): direct charges on the connected account with fees_collector "stripe", where the connected provider handles their own customer refunds and disputes. We need written confirmation on the following before proceeding. Where an answer differs between account types (Express, Standard, Custom, Accounts v2), please state the answer per account type.

Q1 — Australian platform eligibility for direct charges. Confirm DriveBook's Australian Stripe account can operate as a Connect platform using direct charges with fees_collector "stripe" for selected connected accounts, alongside continued destination charges for other connected accounts.

Q2 — Full Dashboard access and Express migration. Confirm connected accounts can receive full Stripe Dashboard access (not Express Dashboard), since Express Dashboard does not support self-service dispute handling. If Standard accounts or Accounts v2 are required, confirm whether our existing v1 Express accounts can be migrated in place or must be replaced with new account creation and provider re-onboarding, and describe the migration path and any Managed Risk approval required.

Q3 — Provider dispute responsibility under fees_collector "stripe". Confirm that under this direct-charge configuration the connected provider — not DriveBook — is responsible for responding to and funding chargebacks and disputes on their customer payments.

Q4 — Stripe loss liability. Confirm whether Stripe absorbs negative balances (losses_collector "stripe") under the fees_collector "stripe" direct-charge model for Australian accounts, or state the alternative loss allocation.

Q5 — Connecting providers' existing Stripe accounts. Confirm whether providers can connect Stripe accounts they already own (not created by DriveBook) to the platform for this model, and state the onboarding requirements and any capability differences versus platform-created accounts.

Q6 — One pricing arrangement serving both charge types (hybrid use). Can DriveBook select "Stripe handles pricing" as its platform pricing arrangement while continuing to run PLATFORM destination charges for marketplace providers and direct charges with fees_collector "stripe" for SaaS providers — i.e., does one pricing arrangement serve both charge types simultaneously under a single Australian platform agreement? If not, state what arrangement applies to each charge type.

Q7 — Revenue-share programme eligibility (secondary). Confirm whether DriveBook qualifies for Stripe's revenue-share programme under the "Stripe handles pricing" model and what the terms are. This is optional post-launch revenue, not a pilot requirement.

Q8 — Platform-account pricing facts for cost modelling. For our Australian platform account, please confirm in writing: (a) the current domestic and international card processing rates applicable to charges on the platform account (including destination charges, where the platform pays processing); (b) any per-active-connected-account or payout fees that apply under the "Stripe handles pricing" arrangement to destination-charge usage; and (c) refund and dispute fee amounts borne by the platform for destination charges. We need these figures to model a provider-side transaction fee from measured costs rather than estimates.

Please reply in writing referencing Q1–Q8 individually. Partial answers are welcome; we will follow up on any sub-question left outstanding.

## 8. Archival and capture convention

- Send from support@drivebook.com.au (Zoho Mail). Record the Stripe ticket/thread ID in the Reference column as soon as it exists; if the enquiry is submitted via the Dashboard support form, note the submission timestamp too. **A ticket/thread reference evidences submission only — it is never substantive evidence of a Stripe answer.** Until a written reply quotes an answer to a question, that question's Status stays `Awaiting Stripe`; the ticket ID alone does not advance any row.
- Archive each written reply (email or ticket transcript, or Stripe-supplied document) under `docs/audit/stripe-correspondence/` using the naming pattern `YYYY-MM-DD-stripe-<ticketOrThreadId>-q<n>-range.md` (or the raw `.eml`/`.txt` alongside a short summary). One file per reply keeps partial answers traceable.
- For each question answered: paste a verbatim quote into the capture table's answer column, set Channel & date, set the Reference, and change Status to `Answered`. Questions answered only in part keep Status `Partial — sub-questions outstanding`, with the outstanding sub-questions restated in the answer cell. Questions with conflicting or ambiguous wording keep Status `Ambiguous — follow-up required`; raise the follow-up in the same Stripe thread so the written chain stays intact. **Partial and ambiguous rows remain open until resolved in writing — they never satisfy closure.**
- Q6: any answer implying a change to marketplace destination-charge costs is escalated to the product owner before the row is treated as Answered; marketplace economics are not altered as a side effect of adopting a pricing arrangement.
- **X-1 closure criterion (explicit):** Q1, Q2, Q3, Q4, Q5, Q6 and Q8 must each read `Answered`. Q7 is optional — it may remain unanswered at closure **unless** Stripe's written answer to any question reveals a material issue touching revenue-share (e.g., an obligation or restriction that affects the chosen pricing arrangement), in which case Q7 is followed up in writing and resolved before X-1 closes. X-2 modelling may proceed earlier using Q8 figures combined with measured card-mix data.
