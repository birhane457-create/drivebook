#!/bin/sh
set -eu

LIVEKIT_HOST="${LIVEKIT_HOST:-livekit}"
LIVEKIT_PORT="${LIVEKIT_PORT:-7880}"
export LIVEKIT_HOST LIVEKIT_PORT

echo "Waiting for LiveKit at ${LIVEKIT_HOST}:${LIVEKIT_PORT}..."
python - <<'PY'
import os
import socket
import time

host = os.getenv("LIVEKIT_HOST", "livekit")
port = int(os.getenv("LIVEKIT_PORT", "7880"))
deadline = time.monotonic() + 120

while True:
    try:
        with socket.create_connection((host, port), timeout=2):
            print(f"LiveKit is ready at {host}:{port}")
            raise SystemExit(0)
    except OSError:
        if time.monotonic() >= deadline:
            raise SystemExit(f"LiveKit did not become ready at {host}:{port}")
        time.sleep(2)
PY

exec python agent.py start
