#!/bin/sh
set -eu

LIVEKIT_URL="${LIVEKIT_URL:-${LIVEKIT_WS_URL:-}}"
export LIVEKIT_URL

if [ -z "$LIVEKIT_URL" ]; then
  echo "LIVEKIT_URL (or LIVEKIT_WS_URL) must be configured." >&2
  exit 1
fi

echo "Waiting for LiveKit endpoint $LIVEKIT_URL..."
python - <<'PY'
import os
import socket
import time
from urllib.parse import urlparse

url = urlparse(os.environ["LIVEKIT_URL"])
if url.scheme not in {"ws", "wss", "http", "https"} or not url.hostname:
    raise SystemExit("LIVEKIT_URL must be a valid ws:// or wss:// URL")

host = url.hostname
port = url.port or (443 if url.scheme in {"wss", "https"} else 80)
deadline = time.monotonic() + 120

while True:
    try:
        with socket.create_connection((host, port), timeout=3):
            print(f"LiveKit endpoint is reachable at {host}:{port}")
            raise SystemExit(0)
    except OSError:
        if time.monotonic() >= deadline:
            raise SystemExit(f"LiveKit endpoint did not become reachable at {host}:{port}")
        time.sleep(2)
PY

exec python agent.py start
