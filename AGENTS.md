# DriveBook — Codex Engineering Instructions

These instructions apply to all work in this repository. Follow them together with any more specific AGENTS.md files in subdirectories.

## Source of truth
- The checked-out source code, Prisma schema, migrations, tests, and current Git history are the evidence for implementation claims.
- Do not treat old documentation, prior AI responses, issue descriptions, or audit summaries as proof that a feature exists or a finding is fixed.
- Before changing code, inspect the current branch, working-tree state, relevant implementation, callers, tests, and recent history.
- Clearly distinguish verified facts, assumptions, proposed changes, and unverified deployment state.

## DriveBook product boundaries
- Marketplace production reliability is the primary release priority.
- SaaS work must not destabilise the production marketplace; use isolated development/preview work where appropriate.
- DriveBook serves driving instructors and students as well as broader trade/service businesses. Do not force trade workflows into driving-lesson data models.
- Treat Capacitor/mobile-specific work as out of scope for core web reviews unless explicitly requested. Do not revive obsolete “mobile portal” assumptions.
- Use the product name “DriveBook” unless a separately approved legal entity name is required.

## Required workflow for substantial tasks
1. Orient: inspect repository, branch, status, remotes when relevant, and applicable local instructions. Do not assume the repository or remote is the one used in a previous task.
2. Audit: trace the real code path end-to-end, including API routes, services, permissions, database schema, integrations, UI callers, and tests.
3. Report: list findings with severity, exact file paths/symbols, evidence, impact, and confidence. Do not exaggerate.
4. Plan: propose a narrowly scoped implementation and identify migrations, compatibility risks, and test strategy.
5. Approval: obtain explicit user approval before high-impact changes, destructive migrations, production operations, credential changes, financial transactions, or deployment.
6. Implement: change only the approved scope. Avoid unrelated refactors and speculative abstractions.
7. Verify: run targeted tests, type checks, lint/build checks where practical; inspect the final diff and search for regressions.
8. Report: state changed files, actual command results, failures/not-run checks, remaining risks, commit/PR status, and deployment status. Never claim a deployment or test succeeded unless observed.

For audit-only requests, do not edit files. For implementation requests, do not silently expand scope.

## Security and tenant isolation
- Never print, copy into chat, commit, or place secrets in source code, documentation, client bundles, screenshots, or logs.
- Never create, rotate, revoke, transmit, or change credentials without explicit approval.
- Keep provider API keys server-side. Never use NEXT_PUBLIC_ for secrets.
- Treat user input, webhook payloads, assistant identity, metadata, and client-supplied provider IDs as untrusted.
- Enforce authentication, provider/tenant ownership, entitlement, status, and action-level permissions on the server for every sensitive operation.
- Do not rely on UI visibility, assistant configuration, or prior authorization as a security boundary.
- Preserve auditability and redact personal data and credentials from logs.

## Payments, bookings, subscriptions, wallets and payouts
- Treat Stripe, bookings, wallet balances, subscriptions, transfers, refunds, and payouts as high-risk.
- Preserve transaction atomicity, idempotency, locked pricing/economics, and explicit payment-state transitions.
- Never run live financial actions for testing without explicit approval.
- Use isolated test accounts, test credentials, and test data. Confirm environment mode before payment testing.
- Do not weaken production safeguards or bypass ownership/eligibility checks to make tests pass.
- Do not infer payout success from transfer creation; verify the actual lifecycle and webhook state.

## AI and external API usage
- Use only explicitly configured, approved server-side credentials.
- Separate development and production credentials/projects where possible; never assume which credential a process inherited.
- Avoid unnecessary repeated model calls and large repeated context payloads. Use bounded input/output tokens, timeouts, retry limits, and explicit model selection.
- Record application name, environment, route/tool, model, timestamp, internal correlation ID, provider request ID, and usage where available. Never log prompts containing sensitive personal data unless explicitly approved and appropriately protected.
- Do not run scheduled, unattended, or autonomous AI jobs unless explicitly requested and approved.
- Do not assume an API key was used merely because it exists in an env file; inspect the actual process environment and runtime configuration without revealing secrets.

## Git and deployment discipline
- Preserve existing user changes. Inspect git status before editing.
- Do not switch branches, reset, rebase, force-push, merge, push, or deploy without explicit authorization.
- Do not commit secrets, local env files, generated build output, or unrelated files.
- Keep schema migrations explicit and reviewable. Do not run destructive migrations without approval.
- Never claim production readiness based only on local tests.

## Completion report format
- Scope and findings
- Files changed
- Behaviour changed
- Tests/checks run with exact outcomes
- Checks not run and why
- Security/data/payment implications
- Remaining risks and follow-up work
- Commit/PR/deployment status (only if actually performed)
