# DriveBook AI Business Guide

This is an experimental, read-only LiveKit voice assistant for prospective DriveBook providers. Its primary purpose is to explain DriveBook's supported business capabilities, practical benefits and high-level onboarding paths. It is not connected to the DriveBook application backend and cannot create accounts or change business data.

## Contents

- `livekit.yaml` LiveKit server configuration
- `agent/` LiveKit Python voice worker and quality-evaluation code
- `token-server/` short-lived token and per-IP rate-limit endpoint
- `frontend/` mobile-friendly microphone client
- `knowledge/` product and seller-assistant knowledge documents, including separate Tradies/SaaS plan and onboarding guides
- `tests/` knowledge and quality-system tests
- Docker Compose's `drivebook-ai-quality` volume stores the private quality database

## Knowledge principles

- Product claims must match current implementation and approved product documentation.
- Distinguish the driving-instructor marketplace from the separate Tradies / SaaS business model.
- Use 05_subscription_features.md only for instructors; use 07_tradies_saas.md and 08_tradies_onboarding.md for Tradies.
- Preserve explicit caveats where public Tradies marketing copy conflicts with feature gates or the documented SaaS product boundary.
- Explain capabilities and provider benefits at a high level. Do not turn the avatar into a reader of lengthy policy clauses.
- For detailed cancellation, refund, privacy or legal questions, point to the current official policy, terms or booking details.
- Clearly distinguish generally available, conditional and roadmap features.
- A subscription entitlement does not mean a capability has been configured or activated.
- Never invent requirements, prices, entitlements or operational status.

The agent loads all Markdown files under `knowledge/` at process startup. Restart the agent worker after changing knowledge files.

## Conversation quality system

The quality system is separate from the DriveBook application database. It uses a private SQLite database at `/data/drivebook-ai-quality.sqlite3`, mounted from the persistent Docker volume `drivebook-ai-quality`.

### Consent and data handling

- Quality logging is disabled by default. Set `QUALITY_LOGGING_ENABLED=true` only after the deployment's privacy notice and data-handling approach have been reviewed and approved.
- When enabled, the visitor sees an optional, unchecked consent box. A visitor can use the guide without opting in.
- The token server signs the visitor's explicit choice into LiveKit participant metadata. The worker fails closed and stores nothing unless both the server flag and signed participant consent are true.
- The worker stores committed text conversation items only. It does not store microphone audio or audio recordings.
- Common email-address, phone-number and payment-card patterns are redacted before text is written to SQLite. Redaction is best-effort, not guaranteed, and other personal details may remain; visitors are told not to provide passwords, payment details or sensitive personal information.
- Transcript messages are automatically deleted after `QUALITY_TRANSCRIPT_RETENTION_DAYS` (30 days by default). Evaluation flags, aggregate counts, proposal records and version hashes remain for quality history.
- The database is not exposed through a public API or the visitor frontend. Do not commit, publish or place the database file in a public/static directory.
- SQLite uses WAL mode and a busy timeout. The Compose volume is appropriate for a single-host deployment. Do not share the file across hosts or network filesystems, and do not run multiple scheduler replicas against it. Move to managed PostgreSQL before scaling to multiple hosts or concurrent worker fleets.

The consent notice version returned by the token service is signed into the participant metadata and recorded with each opted-in session. Increment QUALITY_CONSENT_NOTICE_VERSION whenever the visible consent wording or data-handling statement changes. This audit aid is not a substitute for review of DriveBook's published privacy notice and applicable legal requirements.

### Evaluation and proposal schedule

- A separate `quality-evaluator` service checks completed opted-in sessions every 24 hours.
- The first proposal window begins when the scheduler starts. Thereafter, proposal batches run every three days.
- A proposal is created only when the same heuristic signal appears in at least three distinct sessions in the preceding 30 days. Related sessions are grouped by issue category and broad question theme (for example, website/branding, pricing/subscriptions or cancellation/refunds) rather than generating one proposal per visitor question.
- The initial evaluator is deliberately deterministic. It flags possible knowledge gaps, missing policy signposting, overly long spoken answers, possible marketplace/SaaS routing mismatches and user questions without a following assistant answer.
- These are review signals, not factual-correctness scores. A flagged answer may be correct; an unflagged answer may still be wrong. The system does not automatically edit or publish prompts or knowledge.
- Every generated proposal starts in `DRAFT`. Human review, source-of-truth verification and regression testing are required before any change is made to the live guide.

The current implementation provides a command-line review report, not an admin dashboard:

```powershell
docker compose exec quality-evaluator python quality_evaluator.py report
```

Run a one-off evaluation or proposal batch:

```powershell
docker compose exec quality-evaluator python quality_evaluator.py evaluate
docker compose exec quality-evaluator python quality_evaluator.py propose
```

The evaluator retains no raw visitor excerpts in proposals. Each proposal contains an issue summary, priority and count of distinct sessions. Reviewers must compare the issue against approved DriveBook product facts before changing knowledge.

### Database operations

The SQLite file is stored in the named Docker volume, not the repository. Preserve that volume when redeploying. Removing it with `docker compose down -v` deletes the quality database. Expired transcript rows are deleted with SQLite secure-delete enabled and the WAL is checkpointed after cleanup; this is not a guarantee that copies in old backups or storage snapshots are erased.

Create a consistent online backup through SQLite's backup API:

```powershell
docker compose -f ai-avatar/docker-compose.yml exec quality-evaluator python quality_evaluator.py backup --to /tmp/drivebook-ai-quality-backup.sqlite3
docker compose -f ai-avatar/docker-compose.yml cp quality-evaluator:/tmp/drivebook-ai-quality-backup.sqlite3 ./drivebook-ai-quality-backup.sqlite3
```

Copy backups off the host and protect them with access controls and a separate retention policy. Do not copy only the live database file while WAL writes may be active.

The quality database stores hashes of the prompt and knowledge loaded for each session. Those hashes identify which configuration was active; they are not copies of the prompt or knowledge source files.

## Run knowledge and quality tests

From the repository root:

```powershell
python -m unittest discover -s ai-avatar/tests -v
```

These tests cover content contracts (including strict instructor/Tradies separation), Tradies onboarding and plan boundaries, transcript redaction/retention and first-pass heuristic behaviour. The branch-specific GitHub Actions workflow runs this suite on AI-avatar changes. These checks are not a substitute for end-to-end voice, deployment-volume, concurrency, privacy or production tests.

## Run locally

Run these commands from the repository root in PowerShell:

```powershell
Copy-Item ai-avatar/.env.example ai-avatar/.env
# Edit ai-avatar/.env and set OPENAI_API_KEY.
python -m unittest discover -s ai-avatar/tests -v
docker compose --env-file ai-avatar/.env -f ai-avatar/docker-compose.yml --profile local-livekit config --quiet
docker compose --env-file ai-avatar/.env -f ai-avatar/docker-compose.yml --profile local-livekit up --build -d
docker compose --env-file ai-avatar/.env -f ai-avatar/docker-compose.yml --profile local-livekit ps
```

Open `http://localhost:8080`. Browser microphone access requires localhost or HTTPS. Check `agent`, `token-server` and `livekit` logs if the voice session does not connect:

```powershell
docker compose --env-file ai-avatar/.env -f ai-avatar/docker-compose.yml --profile local-livekit logs --tail=100 agent token-server livekit
```

The local LiveKit server uses the credentials in `ai-avatar/livekit.yaml`; the default `.env.example` values match it. If you change the local API key or secret, update both files. Quality logging remains disabled by default. Do not use real customer conversations during local verification.

To stop services without deleting the local SQLite volume:

```powershell
docker compose --env-file ai-avatar/.env -f ai-avatar/docker-compose.yml --profile local-livekit down
```

Do not add `-v` unless you intentionally want to delete the local quality database.

## Hosted deployment preparation

The Compose stack can connect to a managed or externally hosted LiveKit server. For that deployment, do not activate the `local-livekit` profile. Set these values in the host's private environment:

- `APP_ENV=production`
- `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` to the actual LiveKit project credentials (the service refuses the local development pair in production)
- `LIVEKIT_WS_URL=wss://...` for the worker connection
- `LIVEKIT_PUBLIC_URL=wss://...` for browsers
- `OPENAI_API_KEY` and any selected provider keys
- `QUALITY_LOGGING_ENABLED=false` until DriveBook has approved the visitor notice, retention policy and operational access controls

The public frontend must be served over HTTPS, and both browser-facing and worker-facing LiveKit endpoints must use WSS. Keep the SQLite volume on one persistent host and run exactly one quality-evaluator replica; the token-server's in-memory rate limiter also requires a single replica. Do not mount the same SQLite file across hosts or network filesystems.

The Nginx configuration uses the TCP peer address for rate limiting and deliberately does not trust arbitrary browser-supplied forwarded headers. When deploying behind a load balancer or reverse proxy, configure Nginx to trust only that proxy's known IP ranges before deriving the real client IP. Otherwise, all visitors may be rate-limited as the proxy's IP.

This repository does not deploy itself or provision TLS, managed LiveKit, DNS, independent backups or monitoring. The local self-hosted LiveKit profile is for development only. Public self-hosted LiveKit requires separate production networking, TLS, public media routing and deployment configuration; the local `livekit.yaml` is not a production server configuration.

## Current limitations

- Read-only informational guide.
- No DriveBook application backend, provider database access or provider-specific context.
- No registration submission, profile configuration, booking, payment or subscription actions.
- No live account entitlement lookup.
- Knowledge is loaded at startup rather than dynamically retrieved.
- The first-pass quality evaluator uses heuristics; it does not independently verify answer facts or use an LLM judge.
- No quality admin dashboard, proposal approval UI or scenario-based conversational regression suite yet. Draft proposals are inspectable through the command-line report. Basic unit tests run in branch CI.
- No automatic prompt or knowledge modification or deployment.
- External actions are static website links; verify their destinations before public launch.

Do not describe this experiment as an autonomous onboarding assistant or AI receptionist. Those are separate capabilities and integrations.


## Text chat and saved history

Text chat is the default interaction; voice remains available as a separate mode. Both use the shared instructions and approved knowledge loaded by `agent/guide_core.py`. The text API calls the configured OpenAI chat model directly and does not create a LiveKit room, request microphone permission, or invoke speech recognition or synthesis.

The `chat-server` service runs on the internal Docker network. Nginx proxies same-origin `/api/chat/` requests to it. The browser receives only the API responses; the OpenAI key and any saved-history token remain server-side.

### Visitor history and consent

Saved text history is off by default. A visitor must select the save-history option. The server then issues a cryptographically random HttpOnly cookie scoped to `/api/chat`; SQLite stores only its SHA-256 hash. Requests are same-origin checked. Saved chat is stored in `drivebook-ai-chat.sqlite3`, in the separate `drivebook-ai-chat-history` volume, for up to `CHAT_HISTORY_RETENTION_DAYS` days (30 by default). A visitor can delete it, and an hourly cleanup task removes expired records.

Without save-history consent, text context is held only in the page and sent with each message; it is not saved by the server and is lost on refresh. The history database is separate from the quality database. If quality logging is enabled, a second, separately consented checkbox allows a redacted copy to enter the quality-review store. Deleting saved history does not delete a separately consented quality copy, which follows its own retention policy. Do not use shared browser profiles for saved conversations or enter sensitive information.

The text quality-review session can be ended with the Finish quality review action. If the browser is closed first, the existing quality scheduler's stale-session recovery can close the session. Quality proposals remain drafts and require human review.

### API routes

- `GET /api/chat/config`: greeting, history retention and quality-review availability.
- `GET /api/chat/session`: restores the current browser's saved conversation.
- `POST /api/chat/session`: creates saved history after explicit consent.
- `POST /api/chat/messages`: generates a text reply; unsaved mode sends in-memory history from the browser.
- `POST /api/chat/session/finish`: closes quality review while retaining saved chat.
- `DELETE /api/chat/session`: deletes saved history and clears its cookie.

### Run and test

From the DriveBook repository root:

```powershell
python -m pip install -r ai-avatar/token-server/requirements.txt
python -m pip install -r ai-avatar/chat-server/requirements.txt
python -m unittest discover -s ai-avatar/tests -v
Copy-Item ai-avatar/.env.example ai-avatar/.env
# Set OPENAI_API_KEY in ai-avatar/.env.
docker compose --env-file ai-avatar/.env -f ai-avatar/docker-compose.yml --profile local-livekit config --quiet
docker compose --env-file ai-avatar/.env -f ai-avatar/docker-compose.yml --profile local-livekit up --build -d
```

Open `http://localhost:8080`. Text chat works without microphone permission. To verify persistence, send a message with save-history unchecked and refresh (the chat should reset); then select save history, send another message and refresh (the conversation should be restored). Check both database volumes separately.

Do not use `docker compose down -v` unless intentionally deleting both databases. Use SQLite's online backup API for backups; do not copy an active database file directly.

The current implementation supports one saved conversation per browser profile, not signed-in or cross-device account history. Keep one chat-server replica and one host for SQLite. This feature's unit tests and Compose build do not establish browser, HTTPS, production-network or privacy acceptance.
