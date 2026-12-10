# DriveBook Security and Release Gates

## Credentials
- Secrets belong in a secret manager or untracked local environment file.
- Confirm env files are ignored by Git; never commit them.
- Keep browser bundles free of provider credentials and server secrets.
- Use separate credentials/projects for development, preview, and production where supported.
- Do not share secrets in ChatGPT, Codex prompts, issue trackers, logs, or screenshots.
- For incident response, preserve timestamps, audit events, usage exports, request IDs, and relevant logs before changing systems.
- Credential rotation/revocation requires explicit authorisation and a record of affected consumers.

## AI API cost controls
- Use a dedicated project and key for each environment or workload where practical.
- Set project budgets/alerts and monitor usage by key, model, endpoint, and time.
- Apply bounded input/output token limits, request timeouts, and bounded retries.
- Avoid health checks that repeatedly invoke a model when a non-billable local check is sufficient.
- Log an internal request correlation ID and returned provider request ID for each server-side call.
- Record application/service identity and environment. Never log secrets.
- Alert on unexpected request volume, token volume, model changes, or cost spikes.

## Authorization gates
For each protected action, validate server-side:
1. Authenticated caller/session or verified provider line
2. Correct tenant/provider ownership
3. Provider/account active status
4. Feature entitlement
5. Explicit action permission
6. Request validity and business constraints
7. Idempotency for repeatable side effects

## Financial-operation gates
- Confirm Stripe mode and account before tests.
- Use test credentials and isolated data for automated tests.
- Require approval for live charges, refunds, transfers, payouts, or customer communications.
- Preserve transaction boundaries and idempotency keys.
- Verify webhook-driven final state rather than assuming an API request means completion.

## Production release gates
- Approved scope and reviewed diff
- Passing relevant tests and type/build checks
- Reviewed migration and rollback strategy
- Verified production configuration without exposing secrets
- Permission, entitlement, tenant-isolation and abuse-case tests
- Monitoring and rollback/incident plan
- Explicit user approval before deployment
