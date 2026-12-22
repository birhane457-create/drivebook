import json
import os
import time
import uuid
from collections import defaultdict, deque
from datetime import timedelta

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from livekit import api


app = FastAPI()
livekit_url = os.getenv("LIVEKIT_URL", "http://livekit:7880")
api_key = os.getenv("LIVEKIT_API_KEY", "")
api_secret = os.getenv("LIVEKIT_API_SECRET", "")
session_ttl = int(os.getenv("SESSION_TTL_SECONDS", "180"))
window_seconds = int(os.getenv("TOKEN_RATE_WINDOW_SECONDS", "60"))
max_sessions = int(os.getenv("TOKEN_MAX_SESSIONS_PER_IP", "10"))
quality_logging_enabled = os.getenv("QUALITY_LOGGING_ENABLED", "false").lower() == "true"
requests_by_ip = defaultdict(deque)


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


@app.get("/api/config")
async def config():
    # Only expose the on/off state; database details remain server-side.
    return {"quality_logging_enabled": quality_logging_enabled}


@app.post("/api/token")
async def token(request: Request):
    ip = client_ip(request)
    now = time.monotonic()
    window = requests_by_ip[ip]
    while window and now - window[0] > window_seconds:
        window.popleft()
    if len(window) >= max_sessions:
        return JSONResponse(
            status_code=429,
            content={"error": "Too many sessions. Please wait before trying again."},
        )
    window.append(now)

    if not api_key or not api_secret:
        return JSONResponse(status_code=500, content={"error": "LiveKit credentials are not configured."})

    try:
        payload = await request.json()
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        return JSONResponse(status_code=400, content={"error": "Invalid request body."})

    # The server signs this value into participant metadata. The worker ignores
    # client-supplied metadata and checks this signed claim plus the server flag.
    consent = quality_logging_enabled and payload.get("quality_logging_consent") is True

    room_name = f"drivebook-guide-{uuid.uuid4().hex}"
    identity = f"browser-{uuid.uuid4().hex}"
    grant = api.VideoGrants(room_join=True, room=room_name, can_publish=True, can_subscribe=True)
    token = (
        api.AccessToken(api_key, api_secret)
        .with_identity(identity)
        .with_name("DriveBook Guide Visitor")
        .with_metadata(json.dumps({"quality_logging_consent": consent}))
        .with_ttl(timedelta(seconds=session_ttl))
        .with_grants(grant)
        .to_jwt()
    )
    return {
        "token": token,
        "url": os.getenv("LIVEKIT_PUBLIC_URL", "ws://localhost:7880"),
        "room": room_name,
        "ttl": session_ttl,
    }
