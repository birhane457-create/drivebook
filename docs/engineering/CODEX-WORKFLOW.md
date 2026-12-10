# DriveBook Codex Development Workflow

## Purpose
Provide a repeatable, evidence-led process for repository work. This document defines process, not a claim that any feature or audit finding is currently complete.

## Task classes
- Audit only: inspect and report; no edits.
- Plan: inspect and propose changes; no edits unless explicitly approved.
- Implementation: make only the approved changes and verify them.
- Incident/security investigation: preserve evidence; do not rotate credentials, delete logs, or alter deployments unless separately authorised.
- Release/deployment: require explicit approval and a verified release checklist.

## Standard task lifecycle
### 1. Establish context
- Confirm repository, branch, working-tree status, and active remote.
- Read root and relevant nested AGENTS.md files.
- Identify the applicable product area and environment (local, preview, production).
- Locate current requirements, audit tracker, and prior decisions in the repository; verify they are current.

### 2. Audit actual implementation
Trace the complete user-to-database/integration path:
- UI entry point and client-side state
- API route and request validation
- Authentication and authorization
- Tenant/provider ownership
- Entitlements, account status, and action permissions
- Service/business logic
- Prisma schema, migrations, and transaction boundaries
- External provider calls and webhook handling
- Tests, logging, retries, and failure handling

For each finding record:
- ID and severity
- Status: FINDING → VERIFIED → FIX → FIX-VERIFIED → CLOSED
- Exact file path and symbol/line evidence
- Reproduction or test evidence
- User/business/security impact
- Proposed remediation and regression test

Do not mark a finding fixed or closed based only on a code edit or passing mocked test.

### 3. Present a bounded plan
State:
- What is in scope and explicitly out of scope
- Files/modules likely to change
- Data migration or compatibility implications
- Security and payment implications
- Tests required
- Any decision requiring the user's input

Wait for approval where the task is high impact or the user requested audit first.

### 4. Implement safely
- Make the smallest complete change.
- Preserve existing behaviour outside the approved scope.
- Keep marketplace and SaaS entitlement models distinct where required.
- Keep driving lesson booking and trade quote/job-intake workflows separate.
- Apply server-side authorization on every action, not just at session start.
- Make retries idempotent where an operation can create a booking, callback, payment, transfer, or other side effect.

### 5. Verify
Run relevant focused tests first, then broader checks as appropriate:
- Unit/integration tests for changed paths
- Tenant isolation and authorization tests
- Validation and negative-path tests
- Idempotency/retry tests for side effects
- Prisma/client/type checks when schema or types change
- Lint and production build where practical
- git diff --check and final diff review

Report exact command outcomes. If a test uses mocks, say so. Do not describe mocked tests as live provider verification.

### 6. Release gate
Before any production release:
- Confirm intended branch and commit.
- Confirm build and tests.
- Review migrations and rollback/forward-fix strategy.
- Confirm environment variables and provider modes without exposing values.
- Confirm feature flags, entitlements, permissions, and operational monitoring.
- Obtain explicit approval to deploy.
- Verify the deployed commit and smoke-test the deployed system.

## AI receptionist-specific guardrails
- Treat the gateway as a shared service, not a separate Vapi account/system per provider.
- Resolve the provider from a verified inbound number or authenticated browser session; never trust a client-supplied provider ID.
- Keep driving and trade workflows distinct. Driving may check lesson availability and create lesson bookings; trades may collect service/job/quote enquiries. Do not create driving lessons for trades.
- Resolve provider configuration, status, entitlement, and permitted actions at runtime.
- Re-check entitlement, provider status, ownership, and action permission on every tool invocation, including mid-call.
- Callback creation must be provider-scoped, validated, idempotent, and visible only to the correct provider.
- Keep payment collection and financial actions outside voice unless separately designed, audited, and approved.
- Distinguish browser text simulation from real telephony/Vapi calls. Do not claim voice is verified without an actual controlled phone test.
- Measure voice/API costs before defining included minutes, overages, or commercial pricing.
- Before paid telephony provisioning, prove the workflow locally with controlled test data and no live financial side effects.
