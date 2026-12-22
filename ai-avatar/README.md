# DriveBook standalone AI Voice Guide

This is a read-only voice guide with no DriveBook backend, database, authentication, webhook,
or state-changing integration. It answers only from Markdown in `knowledge/`.

## Contents

- `livekit/` Open-source LiveKit server configuration is in `livekit.yaml`
- `agent/` LiveKit Python voice worker
- `token-server/` short-lived token and per-IP rate-limit endpoint
- `frontend/` mobile web microphone client
- `knowledge/` read-only source documents

## Before running

1. Copy `.env.example` to `.env`.
2. Set `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and at least the credentials for the selected
   STT/LLM/TTS providers.
3. Replace placeholders in `knowledge/*.md` with confirmed DriveBook facts. For a production
   guide, remove `[PLACEHOLDER]` text rather than leaving it for the assistant to interpret.
4. The default OpenAI configuration needs `OPENAI_API_KEY` for the LLM, STT, and TTS.
5. The Docker LiveKit server and `livekit.yaml` use development key `devkey` / `devsecret`.
   Production deployments must generate new secrets and update both places.

## Local run

From PowerShell on Windows with Docker Desktop running:

```powershell
cd "E:\DOC\ai avator"
Copy-Item .env.example .env
# Edit .env and set OPENAI_API_KEY (and provider keys for non-default providers).
docker compose up --build
```

Open `http://localhost:8080`. Browser microphone access requires localhost or HTTPS. LiveKit
RTC uses ports 7880/tcp, 7881/tcp, and the UDP range configured in `livekit.yaml`.
Docker Compose publishes UDP 7882 and UDP 50000-50200 for this local setup.

The frontend asks `POST /api/token` for a LiveKit room. Tokens expire after
`SESSION_TTL_SECONDS` (default 180 seconds). The token endpoint also applies an in-memory
per-IP limit of `TOKEN_MAX_SESSIONS_PER_IP` within `TOKEN_RATE_WINDOW_SECONDS`.

Because the limit is process-local, run one token-server instance or put a shared/distributed
rate limiter in front of a horizontally scaled deployment.

## Provider configuration

The included agent supports:

- STT: `openai` (default) or `deepgram`
- TTS: `openai` (default) or `cartesia`
- LLM: OpenAI

Set `STT_PROVIDER`, `TTS_PROVIDER`, and the corresponding API key in `.env`. The modular
provider factories are in `agent/agent.py`. Faster-Whisper, Kokoro, or Piper can be added by
installing their LiveKit plugin packages and implementing their plugin constructors there;
the agent logic should not need to change. Do not merely select a provider name without adding
the matching constructor and package.

For a local STT/TTS deployment, inspect the installed LiveKit plugin API versions and pin
compatible versions in `agent/requirements.txt`.

## LiveKit agent worker

Docker Compose starts the worker. To run the agent directly:

```sh
cd agent
python -m venv .venv
# Windows:
.venv\Scripts\activate
# Linux/macOS:
# source .venv/bin/activate
pip install -r requirements.txt
cp ../.env.example ../.env
python agent.py start
```

## Production / Linux VPS

1. Create DNS records for the frontend and LiveKit (for example `guide.example.com` and
   `livekit.example.com`) and a reverse proxy with valid TLS certificates.
2. Put `LIVEKIT_PUBLIC_URL=wss://livekit.example.com` in `.env`.
3. Change `livekit.yaml` keys and set matching `LIVEKIT_API_KEY`/`LIVEKIT_API_SECRET` values.
4. If terminating TLS in front of LiveKit, configure the server/reverse proxy according to
   LiveKit's deployment documentation and expose required TCP/UDP RTC ports.
5. Serve the frontend via HTTPS because browsers allow microphone access only on HTTPS (or
   localhost). Update `frontend/nginx.conf` or place the frontend behind your TLS proxy.
6. Restrict or firewall administrative/server ports as appropriate.
7. Start:

```sh
docker compose up -d --build
docker compose logs -f
```

For `drivebook.com.au`, embedding may require CORS, CSP, frame, and DNS/TLS policy decisions.
This app has no dependency on any DriveBook backend or AI phone receptionist.

## Updating knowledge

Edit or add `.md` files under `knowledge/`. Restart the agent worker (or the `agent` container)
so startup reloads the documents. Markdown files are read-only from the agent's perspective;
the app exposes no knowledge-management or state-changing tools.

## Static actions

The two frontend buttons currently link to the DriveBook homepage. Replace each URL with the
confirmed browse-instructors and instructor-join URLs before launch.
