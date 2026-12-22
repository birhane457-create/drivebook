import json
import os
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from livekit import api


app = FastAPI()
api_key = os.getenv("LIVEKIT_API_KEY", "")
api_secret = os.getenv("LIVEKIT_API_SECRET", "")
public_livekit_url = os.getenv("LIVEKIT_PUBLIC_URL", "ws://localhost:7880")
app_env = os.getenv("APP_ENV", "development").lower()
session_ttl = max(30, min(600, int(os.getenv("SESSION_TTL_SECONDS", "180"))))
window_seconds = max(1, int(os.getenv("TOKEN_RATE_WINDOW_SECONDS", "60")))
max_sessions = max(1, int(os.getenv("TOKEN_MAX_SESSIONS_PER_IP", "10")))
quality_logging_enabled = os.getenv("QUALITY_LOGGING_ENABLED", "false").lower() == "true"
consent_notice_version = os.getenv("QUALITY_CONSENT_NOTICE_VERSION", "").strip()
requests_by_ip = defaultdict(deque)
rate_check_count = 0


def configuration_errors(
    environment: str,
    signing_key: str,
    signing_secret: str,
    browser_livekit_url: str,
    quality_enabled: bool = False,
    notice_version: str = "",
    worker_livekit_url: str = "ws://livekit:7880",
) -> list[str]:
    errors = []
    if not signing_key:
        errors.append("LIVEKIT_API_KEY is missing")
    if not signing_secret:
        errors.append("LIVEKIT_API_SECRET is missing")
    if environment not in {"development", "test", "production"}:
        errors.append("APP_ENV must be development, test or production")
    if environment == "production":
        if signing_key == "devkey" or "local-development-secret" in signing_secret:
            errors.append("Production must not use the local development LiveKit credentials")
        if not browser_livekit_url.startswith("wss://"):
            errors.append("Production LIVEKIT_PUBLIC_URL must use wss://")
        if not worker_livekit_url.startswith("wss://"):
            errors.append("Production LIVEKIT_WS_URL must use wss://")
    elif not browser_livekit_url.startswith(("ws://", "wss://")):
        errors.append("LIVEKIT_PUBLIC_URL must use ws:// or wss://")
    if not worker_livekit_url.startswith(("ws://", "wss://")):
        errors.append("LIVEKIT_WS_URL must use ws:// or wss://")
    if quality_enabled and not notice_version:
        errors.append("QUALITY_CONSENT_NOTICE_VERSION is required when quality logging is enabled")
    return errors


def _current_configuration_errors() -> list[str]:
    return configuration_errors(
        app_env,
        api_key,
        api_secret,
        public_livekit_url,
        quality_logging_enabled,
        consent_notice_version,
        os.getenv("LIVEKIT_WS_URL", "ws://livekit:7880"),
    )


def client_ip(request: Request) -> str:
    # Frontend Nginx overwrites X-Real-IP with its socket peer address.
    # Do not trust the left-most X-Forwarded-For value supplied by a browser.
    real_ip = request.headers.get("x-real-ip", "").strip()
    return real_ip or (request.client.host if request.client else "unknown")


def is_rate_limited(ip: str, now: float | None = None) -> bool:
    global rate_check_count
    current = time.monotonic() if now is None else now
    window = requests_by_ip[ip]
    while window and current - window[0] > window_seconds:
        window.popleft()

    rate_check_count += 1
    if rate_check_count % 128 == 0:
        stale = [
            key for key, values in requests_by_ip.items()
            if not values or current - values[-1] > window_seconds
        ]
        for key in stale:
            requests_by_ip.pop(key, None)

    if len(window) >= max_sessions:
        return True
    window.append(current)
    return False


@app.get("/healthz")
async def healthz():
    errors = _current_configuration_errors()
    if errors:
        return JSONResponse(status_code=503, content={"status": "not_ready", "checks": errors})
    return {"status": "ok"}


@app.get("/api/config")
async def config():
    enabled = quality_logging_enabled and bool(consent_notice_version)
    return {
        "quality_logging_enabled": enabled,
        "quality_consent_notice_version": consent_notice_version if enabled else None,
    }


@app.post("/api/token")
async def token(request: Request):
    if _current_configuration_errors():
        return JSONResponse(status_code=503, content={"error": "Voice service is not configured."})

    ip = client_ip(request)
    if is_rate_limited(ip):
        return JSONResponse(
            status_code=429,
            headers={"Retry-After": str(window_seconds)},
            content={"error": "Too many sessions. Please wait before trying again."},
        )

    try:
        payload = await request.json()
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        return JSONResponse(status_code=400, content={"error": "Invalid request body."})

    # Consent and its version/timestamp are signed by the server, not accepted from the browser.
    consent = (
        quality_logging_enabled
        and bool(consent_notice_version)
        and payload.get("quality_logging_consent") is True
    )
    metadata = {"quality_logging_consent": consent}
    if consent:
        metadata.update(
            {
                "quality_consent_notice_version": consent_notice_version,
                "quality_consented_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            }
        )

    room_name = f"drivebook-guide-{uuid.uuid4().hex}"
    identity = f"browser-{uuid.uuid4().hex}"
    grant = api.VideoGrants(room_join=True, room=room_name, can_publish=True, can_subscribe=True)
    signed_token = (
        api.AccessToken(api_key, api_secret)
        .with_identity(identity)
        .with_name("DriveBook Guide Visitor")
        .with_metadata(json.dumps(metadata))
        .with_ttl(timedelta(seconds=session_ttl))
        .with_grants(grant)
        .to_jwt()
    )
    return {
        "token": signed_token,
        "url": public_livekit_url,
        "room": room_name,
        "ttl": session_ttl,
    }
