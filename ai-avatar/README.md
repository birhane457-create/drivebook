# DriveBook AI Business Guide

This is an experimental, read-only public product-discovery and onboarding guide for prospective
DriveBook providers. It supports text chat and LiveKit voice. Its primary purpose is to understand
a visitor's business and goals, explain verified DriveBook capabilities, describe the free trial
accurately, and guide interested people to the correct registration path. It is not connected to
the DriveBook application backend and cannot create accounts or change business data.

## Contents

- `livekit.yaml` LiveKit server configuration
- `agent/` LiveKit Python voice worker and quality-evaluation code
- `token-server/` short-lived token and per-IP rate-limit endpoint
- `frontend/` mobile-friendly microphone and text-chat client
- `chat-server/` same-origin text-chat API and visitor-consented history
- `knowledge/` product, onboarding and business-specific capability documents
- `tests/` knowledge and quality-system tests
- Docker Compose's `drivebook-ai-quality` volume stores the private quality database
- Docker Compose's `drivebook-ai-chat-history` volume stores visitor-consented text history

## Knowledge principles

- Product claims must match current implementation and approved product documentation.
- Distinguish the driving-instructor marketplace from the separate Tradies / SaaS business model.
- Use 05_subscription_features.md only for instructors; use 07_tradies_saas.md and
  08_tradies_onboarding.md for Tradies.
- Use 09_public_onboarding_playbook.md for the public visitor journey, capability map, trial
  explanation and registration routes.
- Preserve explicit caveats where public Tradies marketing copy conflicts with feature gates or the
  documented SaaS product boundary.
- Clearly distinguish generally available, conditional and roadmap capabilities.
- A subscription entitlement does not mean a capability has been configured or activated.
- Never invent requirements, prices, entitlements or operational status.

## Shared public-guide runtime

Text chat and LiveKit voice now call the same `agent/guide_runtime.py` reasoning function.
Each completed turn makes one OpenAI Responses API request using strict JSON Schema output.
The runtime keeps explicit visitor facts separate from replaceable inferences, enforces bounded
session state (1,200 serialized characters), and uses a process-local cache with a 15-minute TTL
and a maximum of 2,000 sessions. Text state is held behind an HttpOnly, short-lived browser cookie;
voice state exists only for the LiveKit agent session. No permanent visitor profile is created.

The model may propose an action ID, but Python validates the visitor category and resolves the
destination from the allowlisted Action Registry. The model cannot supply a URL. Text action cards
are rendered from the validated response. Voice action cards are sent to the browser only after
the associated speech playback finishes without interruption.

The current runtime waits for the completed structured response before passing the answer to TTS.
Incremental JSON-field streaming and provisional sentence delivery are not implemented yet; this
is a remaining latency/streaming acceptance item. An incomplete or invalid response is rejected
without updating session state or publishing an action card.

Set `GUIDE_MODEL` to select the same reasoning model for text and voice. The default remains
`gpt-4o-mini`; benchmark model identifiers must be verified against the connected API account
before use. Do not assume the proposed Luna/Sol benchmark names are available.

The current branch adds unit coverage for state bounds, category/action guards and ephemeral cache
limits. The full 65-scenario text/voice acceptance suite, 30 held-out scenarios, conversion/resolution
telemetry and model-cost benchmarking remain outstanding and must pass before production launch.

## Conversation quality system

The quality system is separate from the DriveBook application database. It uses a private SQLite
database at `/data/drivebook-ai-quality.sqlite3`, mounted from the persistent Docker volume
`drivebook-ai-quality`.

### Consent and data handling

- Quality logging is disabled by default. Set `QUALITY_LOGGING_ENABLED=true` only after the
  deployment's privacy notice and data-handling approach have been reviewed and approved.
- When enabled, the visitor sees an optional, unchecked consent box. A visitor can use the guide
  without opting in.
- When a visitor opts in, a separate quality-review copy of the text transcript may be stored for
  up to 30 days and reviewed to improve the guide. Quality review is distinct from saving chat
  history for browser restoration.
- The worker stores committed text conversation items only. It does not store microphone audio or
  audio recordings.
- Common email-address, phone-number and payment-card patterns are redacted before text is written
  to SQLite. Redaction is best-effort, not guaranteed, and other personal details may remain;
  visitors are told not to provide passwords, payment details or sensitive personal information.
- The database is not exposed through a public API or the visitor frontend. Do not commit, publish
  or place the database file in a public/static directory.
- SQLite uses WAL mode and a busy timeout. The Compose volume is appropriate for a single-host
  deployment. Do not share the file across hosts or network filesystems, and do not run multiple
  scheduler replicas against it. Move to managed PostgreSQL before scaling to multiple hosts or
  concurrent worker fleets.

The consent notice version returned by the token service is signed into the participant metadata
and recorded with each opted-in session. Increment QUALITY_CONSENT_NOTICE_VERSION whenever the
visible consent wording or data-handling statement changes. This audit aid is not a substitute for
review of DriveBook's published privacy notice and applicable legal requirements.

### Evaluation and proposal schedule

- A separate quality-evaluator service checks completed opted-in sessions every 24 hours.
- The first proposal window begins when the scheduler starts. Thereafter, proposal batches run
  every three days.
- A proposal is created only when the same heuristic signal appears in at least three distinct
  sessions in the preceding 30 days. Related sessions are grouped by issue category and broad
  question theme rather than generating one proposal per visitor question.
- The initial evaluator is deliberately deterministic. It flags possible knowledge gaps, missing
  policy signposting, overly long spoken answers, possible marketplace/SaaS routing mismatches and
  user questions without a following assistant answer.
- These are review signals, not factual-correctness scores. A flagged answer may be correct; an
  unflagged answer may still be wrong. The system does not automatically edit or publish prompts or
  knowledge.
- Every generated proposal starts in DRAFT. Human review, source-of-truth verification and
  regression testing are required before any change is made to the live guide.

The current implementation provides a command-line review report, not an admin dashboard. It does
not yet provide product-interest segmentation, feature-demand dashboards or signup-conversion
reporting.

## Visitor history and consent

Saved text history is off by default. A visitor must select the save-history option. The server
then issues a cryptographically random HttpOnly cookie scoped to /api/chat; SQLite stores only its
SHA-256 hash. Saved chat is stored in drivebook-ai-chat.sqlite3, in the separate
drivebook-ai-chat-history volume, for up to CHAT_HISTORY_RETENTION_DAYS days (30 by default).
A visitor can delete it, and an hourly cleanup task removes expired records.

Without save-history consent, text context is held only in the page and is lost on refresh. The
history database is separate from the quality database. If quality logging is enabled, a second,
separately consented checkbox allows a redacted copy to enter the quality-review store. Deleting
saved history does not delete a separately consented quality copy, which follows its own retention
policy. Do not use shared browser profiles for saved conversations or enter sensitive information.

The current implementation supports one saved conversation per browser profile, not signed-in or
cross-device account history. Keep one chat-server replica and one host for SQLite.

## Current limitations

- Read-only public product and onboarding guide; no DriveBook application backend, provider
  database access or private account context.
- No registration submission, profile configuration, booking, payment or subscription actions.
- No live account entitlement lookup.
- Knowledge is loaded at startup rather than dynamically retrieved.
- The quality evaluator uses heuristics; it does not independently verify answer facts or use an
  LLM judge.
- No quality or product-insights admin dashboard, proposal approval UI or full scenario-based
  conversational regression suite yet.
- No automatic prompt or knowledge modification or deployment.
- Do not describe this experiment as an autonomous account-creation agent or an AI receptionist.
  It is a public read-only product-discovery and onboarding guide.
