# DriveBook for Tradies — subscriptions, branding and feature boundaries

## Scope and business model

This document is the plan and feature reference for plumbers, electricians, beauty/personal-care
businesses, tax/accounting businesses and other non-driving service businesses.

Tradies use the separate DriveBook SaaS path. The business brings its own customers; do not describe
the business as a driving instructor, a marketplace listing or a participant in the
driving-instructor marketplace. Marketplace commission rates and instructor marketplace tier
entitlements do not apply.

For customer conversations, use this document rather than 05_subscription_features.md. The
instructor document must never be used to answer a Tradies customer's plan, price, branding or
domain question.

## Plans and public monthly pricing

The DriveBook for Tradies landing page currently renders four plan cards: Basic, Pro, Studio and
Premium. It reads prices from the shared subscription configuration.

The configured default monthly prices are:
- Basic: A$29 per month.
- Pro: A$79 per month.
- Studio: A$129 per month.
- Premium: A$199 per month.

The public Tradies pricing section says prices include GST. The application is configured for AUD.
These are code defaults, not a guarantee of the price currently served to every visitor: deployment
environment variables can override each monthly value. When a customer asks for today's price,
the live Tradies pricing page or the price shown in the current registration/account flow is
authoritative. Do not present the defaults as immutable prices.

The Tradies landing page currently displays monthly prices. Although the shared configuration also
contains annual values, do not quote annual Tradies prices unless a current Tradies-specific public
source confirms them.

## What the public Tradies plan cards say

| Plan | Public card description |
|---|---|
| Basic | Bookings, calendar and email confirmations. |
| Pro | Adds SMS reminders and the AI phone receptionist. |
| Studio | Adds an own-branded booking website address. |
| Premium | Advertises a full white-label business identity for one provider. |

These are public plan-card descriptions, not proof that every feature is activated or fully
operational for a particular account. Do not treat a marketing phrase as a completed technical
entitlement.

## Feature and branding boundaries

The shared account feature map has the following tier thresholds:
- Display/business name: all tiers.
- Custom slug: Pro and above. The code describes this as a name under drivebook.com.au, which is the
  marketplace host family.
- Custom domain: Studio and above.
- AI receptionist eligibility: Pro and above.
- The whiteLabel feature flag: Premium only.

These flags describe eligibility in the shared account feature layer. They do not, by themselves,
prove that a Tradies-specific customer journey, custom-domain connection, DNS verification, booking
portal or notification surface has been fully configured and accepted end to end. A customer-specific
domain or white-label entitlement is not confirmed by the tier name alone.

### Custom domain and branded website

The Tradies Studio card advertises an own-branded booking website address, and the shared feature
map marks customDomain eligible at Studio and Premium. Treat the exact Tradies custom-domain setup,
supported surfaces and activation process as conditional until confirmed for the customer's account.
Do not say that a domain is already connected merely because the customer subscribes.

Do not promise a Tradies address such as business.drivebook.au. The default Tradie host family
serves the bare drivebook.au domain and www; other subdomains under drivebook.au are not a supported
Tradies host family. The customSlug code comment refers to the marketplace-style
name.drivebook.com.au host, not a Tradies subdomain entitlement.

### White-label branding

The Premium Tradies marketing card uses the phrase "full white-label business identity". However,
the current account feature implementation describes whiteLabel as marketplace branding where
DriveBook remains the marketplace operator. The product contract and audit notes distinguish this
from full SaaS white-label, which would require the provider's own branded customer portal,
notifications, payment journey and related customer-facing surfaces. Those full SaaS white-label
capabilities are not established as implemented and verified.

Therefore, do not promise complete removal of DriveBook branding, a fully independent branded
portal, provider-owned payment pages or end-to-end white-label operation to a Tradies customer.
Explain that Premium is advertised with enhanced business identity, but the exact white-label scope
needs confirmation before purchase.

## AI receptionist

There is an unresolved public-copy conflict:
- The Tradies pricing section says every plan includes the AI receptionist line.
- The Basic card says only bookings, calendar and email confirmations.
- The Pro card says it adds the AI phone receptionist.
- The shared account feature map marks AI receptionist eligibility as Pro and above.
- A plan entitlement does not mean the dedicated line is configured, provisioned and operating.

Do not promise that Basic includes an AI receptionist. Do not say that a receptionist is already
live after registration or subscription. For Pro and above, describe it as an eligible feature
that still requires activation and voice-line setup. If the customer needs a definitive plan
entitlement, direct them to the current account/pricing screen or official support because the
public copy is not fully consistent.

## Bookings, job management, quotes and payments

Tradies are the SaaS business model, not the instructor marketplace. Do not quote instructor
marketplace commission rates or imply that marketplace learner discovery applies.

The approved knowledge confirms business pages, service information, enquiries/bookings,
availability, calendar and supported customer/booking management. Do not automatically describe
these capabilities as a full job-management system.

The currently available knowledge does not verify a complete quoting or invoicing workflow for
Tradies. Do not promise quote creation, quote acceptance, invoice generation or job lifecycle
management unless a current released product source confirms that specific capability.

The registration derivation currently assigns SaaS accounts paymentMode PLATFORM. The DIRECT
payment mode and provider-owned Stripe charge flow are documented as future work, not an available
default. A separate server-side saasPaymentsEnabled gate controls whether SaaS booking/payment
creation paths may operate; the public guide cannot inspect that live setting.

Do not promise:
- Direct charges to the provider's own Stripe account.
- A live payment flow for every newly registered SaaS account.
- Zero total payment fees or that "no marketplace commission" means "no fees".
- A specific SaaS transaction/platform fee unless a current approved pricing source supplies it.

Safe wording: "DriveBook for Tradies uses a separate SaaS arrangement rather than the instructor
marketplace commission model. The current payment setup can depend on the enabled account
configuration, so please check the current terms or confirm with DriveBook before relying on a
particular payment workflow or fee."

## Trial and initial subscription

The current registration pipeline creates or reuses a BASIC/TRIAL subscription for a new provider
when no prior subscription exists. The standard default is 14 days, controlled by
BASIC_TRIAL_DAYS, so the live duration can be configured differently.

The current Tradies registration form asks for business type, business structure, name, email, mobile number and password, plus the applicable terms/privacy acceptances. The registration form does not ask for a credit card or payment details to start the trial. A new provider starts on BASIC; do not imply that every Pro, Studio or Premium capability is included in the initial BASIC trial.

After the trial, the customer should review the current account subscription and applicable terms
before choosing whether to continue on a paid plan. Do not promise that no payment method will ever
be needed.

## Safe answers

**"Do you support custom branding or a custom domain?"**

"DriveBook has branding and domain options in its plans. The Tradies Studio plan advertises an
own-branded booking address, and Premium advertises enhanced business identity. I don't want to
overstate the current white-label or custom-domain setup, though; the exact Tradies domain and
branding features should be confirmed for your account before you choose a plan."

**"How much is the subscription?"**

"DriveBook for Tradies has Basic, Pro, Studio and Premium plans. The public pricing page shows the
current monthly prices, including GST. Prices can be configured, so the live pricing page is the
best source for today's amount."

**"Does Basic include the AI receptionist?"**

"The published Tradies page has inconsistent wording about which plans include the AI receptionist.
The account feature gate currently marks it eligible from Pro upwards, and the line still needs to
be configured. Please confirm the current entitlement before choosing Basic."

**"Do I need a credit card to start the free trial?"**

"No. The current Tradies registration form does not ask for a credit card or payment details to
start the standard BASIC trial. The default trial is 14 days, although the deployed duration can
be configured."

## Internal source notes — do not read verbatim to customers

The source-code facts used for this guide are:
- Tradies landing page: app/tradie-home/page.tsx and components/tradies/PricingTiers.tsx.
- Default plan prices and shared tier data: lib/config/subscriptions.ts.
- Feature thresholds and the meaning of marketplace whiteLabel: lib/utils/account.ts.
- SaaS payment activation gate: lib/services/saas-gate.ts.
- SaaS model derivation: lib/registration/derive-registration-fields.ts.
- Trial tier and default trial creation: lib/services/subscription-lifecycle.ts.
- Tradies host family: lib/utils/host-classification.ts.

These implementation notes are guardrails for the guide, not wording to disclose in a sales
conversation. When the runtime product changes, verify these sources and update this document
before changing customer-facing claims.
