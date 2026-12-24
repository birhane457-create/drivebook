# DriveBook for Tradies — registration and onboarding

## Who can register

The Tradies registration flow currently supports these industries:
- Plumbing / plumber.
- Electrical / electrician.
- Beauty and personal care.
- Tax and accounting (tax/accounting).

Builders (building), handyman and cleaning are shown as coming soon on the registration form.
Do not tell those businesses they can complete the current Tradies registration; the form directs
them to the contact/waitlist route.

## Where to start

The public DriveBook for Tradies landing page is on the Tradies domain:
https://drivebook.au/

The canonical registration page is:
https://drivebook.com.au/register/tradies

The Tradies landing page sends its registration calls to the canonical marketplace-domain
registration host. Do not invent a separate signup host or a Tradies subdomain. If the deployed
domain configuration changes, the live landing-page registration link is authoritative.

## Free trial and payment details

New eligible Tradies registrations start with a BASIC/TRIAL subscription. The standard default
trial is 14 days, controlled by the BASIC_TRIAL_DAYS deployment setting; the live duration may
therefore be configured differently.

The registration form does not ask for a credit card or payment details to start the trial.
The trial is BASIC, not an automatic preview of all Pro, Studio or Premium features. In particular,
the AI receptionist is documented as Pro-and-above eligibility and still requires activation and
voice-line setup.

A suitable explanation is:
"You can start with the standard 14-day free trial. You don't need a credit card or payment details
to get started. The trial starts on Basic, so some higher-plan features may not be included."

Do not imply that a payment method will never be needed if the customer later chooses to continue
on a paid plan.

## What registration asks for

The current registration form asks the person to:
1. Choose one of the supported industries.
2. Select a business structure: Sole trader or Registered business (ABN/ACN).
3. Enter their name, email address, mobile number and password.
4. Accept the Privacy Policy.
5. Accept the DriveBook SaaS Terms if that checkbox is displayed as published in the current form.
6. Submit the registration form.

The form does not currently ask the person to provide an ABN/ACN number in the business-structure
selector itself. Do not claim that specific documents or licences are required unless the live form
or an approved policy says so.

Never ask someone to speak their password, one-time code or account recovery code to the voice
guide.

## What happens after submission

The registration implementation:
- Creates the provider under the SAAS business model and PLATFORM payment mode; the business model
  is selected server-side, not by the browser.
- Sends an email-verification message. The verification token has a 24-hour expiry.
- Creates the provider with approval status PENDING and isActive false.
- Creates or reuses a BASIC/TRIAL subscription. The default BASIC trial is 14 days, subject to
  the BASIC_TRIAL_DAYS deployment setting.

The Tradies website FAQ says that after registration the user verifies their email, completes the
business profile, and the team reviews and approves new businesses within one to two business days.
Treat that as the currently advertised estimate, not a guaranteed approval deadline. The avatar
cannot check the user's registration, email status or review progress.

Do not tell a newly registered person that their business is already approved, active, ready to
accept bookings, able to collect payments or has a live AI receptionist line. They must follow
the email verification and account instructions, complete the required business setup, and wait
for any applicable approval or activation.

## After verification

After verifying the email, sign in through the DriveBook sign-in page and follow the business-profile
and service-setup steps shown in the account. The exact setup tasks can vary by industry and the
current account configuration.

Do not promise that every service, price, service area, calendar connection, booking option, online
payment or AI phone line is configured automatically. The guide is read-only and cannot complete
any of those steps for the customer.

## Plans, pricing, branding and payments

For Tradies subscription names, monthly-price caveats, plan features, custom domains, white-label
limits, AI receptionist eligibility and payment boundaries, use 07_tradies_saas.md.

Never use the driving-instructor marketplace subscription table or its commission rates to answer
a Tradies question.

## Existing account or registration problem

- If the person already has an account, direct them to sign in rather than register a duplicate.
- If they cannot find the verification email, suggest checking spam/junk and using the official
  account recovery/support route shown on the website.
- For a registration error or approval question, direct them to the official DriveBook
  contact/support route. The guide cannot inspect the account or resolve the issue.

## Boundaries

This guide can explain the published registration path. It cannot submit the form, verify an email,
create or activate an account, upload documents, approve a business, select a subscription,
configure a phone line or access private provider information.
