# DriveBook AI Business Guide

This is an experimental, read-only LiveKit voice assistant for prospective DriveBook providers. Its primary purpose is to explain DriveBook's supported business capabilities, practical benefits and high-level onboarding paths. It is not connected to the DriveBook application backend and cannot create accounts or change business data.

## Contents

- `livekit.yaml` LiveKit server configuration
- `agent/` LiveKit Python voice worker
- `token-server/` short-lived token and per-IP rate-limit endpoint
- `frontend/` mobile-friendly microphone client
- `knowledge/` product and seller-assistant knowledge documents
- `tests/` lightweight knowledge-content contract tests

## Knowledge principles

- Product claims must match current implementation and approved product documentation.
- Distinguish the driving-instructor marketplace from the separate Tradies / SaaS business model.
- Explain capabilities and provider benefits at a high level. Do not turn the avatar into a reader of lengthy policy clauses.
- For detailed cancellation, refund, privacy or legal questions, point to the current official policy, terms or booking details.
- Clearly distinguish generally available, conditional and roadmap features.
- A subscription entitlement does not mean a capability has been configured or activated.
- Never invent requirements, prices, entitlements or operational status.

The agent loads all Markdown files under `knowledge/` at process startup. Restart the agent worker after changing knowledge files.

## Run knowledge contract tests

From the repository root:

```powershell
python -m unittest discover -s ai-avatar/tests -v
```

These are content-contract checks, not a substitute for end-to-end voice, retrieval, transcription or production tests.

## Run locally

1. Copy `.env.example` to `.env`.
2. Set `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and the credentials for the selected STT/LLM/TTS providers.
3. The default configuration uses OpenAI for STT, LLM and TTS.
4. Replace development LiveKit credentials before any public deployment.

From PowerShell with Docker Desktop:

```powershell
Copy-Item .env.example .env
# Edit .env and set the required credentials.
docker compose up --build
```

Open `http://localhost:8080`. Browser microphone access requires localhost or HTTPS.

## Current limitations

- Read-only informational guide.
- No DriveBook backend, database, account authentication or provider-specific context.
- No registration submission, profile configuration, booking, payment or subscription actions.
- No live account entitlement lookup.
- Knowledge is loaded at startup rather than dynamically retrieved.
- External actions are static website links; verify their destinations before public launch.

Do not describe this experiment as an autonomous onboarding assistant or AI receptionist. Those are separate capabilities and integrations.
