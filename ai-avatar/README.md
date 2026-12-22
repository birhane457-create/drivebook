# DriveBook AI Business Guide

This is an experimental, read-only LiveKit voice assistant for prospective DriveBook providers. Its primary purpose is to explain DriveBook's supported business capabilities, practical benefits and high-level onboarding paths. It is not connected to the DriveBook application backend and cannot create accounts or change business data.

## Contents

- `livekit.yaml` LiveKit server configuration
- `agent/` LiveKit Python voice worker and quality-evaluation code
- `token-server/` short-lived token and per-IP rate-limit endpoint
- `frontend/` mobile-friendly microphone client
- `knowledge/` product and seller-assistant knowledge documents
- `tests/` knowledge and quality-system tests
- Docker Compose's `drivebook-ai-quality` volume stores the private quality database

## Knowledge principles

- Product claims must match current implementation and approved product documentation.
- Distinguish the driving-instructor marketplace from the separate Tradies / SaaS business model.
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

The current consent text is an implementation starting point, not a substitute for review of DriveBook's published privacy notice and applicable legal requirements.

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

The SQLite file is stored in the named Docker volume, not the repository. Preserve that volume when redeploying. Removing it with `docker compose down -v` deletes the quality database. Expired transcript rows are deleted with SQLite secure-delete enabled and the WAL is checkpointed after cleanup; this is not a guarantee that copies in old backups or storage snapshots are erased. Back up the database using SQLite's backup API or a consistent volume snapshot; do not copy only the main database file while WAL writes may be active.

The quality database stores hashes of the prompt and knowledge loaded for each session. Those hashes identify which configuration was active; they are not copies of the prompt or knowledge source files.

## Run knowledge and quality tests

From the repository root:

```powershell
python -m unittest discover -s ai-avatar/tests -v
```

These tests cover content contracts, transcript redaction/retention and first-pass heuristic behaviour. The branch-specific GitHub Actions workflow runs this suite on AI-avatar changes. These checks are not a substitute for end-to-end voice, deployment-volume, concurrency, privacy or production tests.

## Run locally

1. Copy `.env.example` to `.env`.
2. Set `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and the credentials for the selected STT/LLM/TTS providers.
3. The default configuration uses OpenAI for STT, LLM and TTS.
4. Keep quality logging disabled until the privacy notice is approved. Then set `QUALITY_LOGGING_ENABLED=true` to show the optional visitor consent control.
5. Replace development LiveKit credentials before any public deployment.

From PowerShell with Docker Desktop:

```powershell
Copy-Item .env.example .env
# Edit .env and set the required credentials.
docker compose up --build
```

Open `http://localhost:8080`. Browser microphone access requires localhost or HTTPS. The Compose startup includes the separate quality-evaluator service.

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
