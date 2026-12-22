# Deployment Guide — drivebook-hybrid

**Last Updated:** July 2026  
**Platform:** Railway  
**URL:** https://voice.drivebook.com.au

---

## Environment Variables

All secrets are set in Railway's environment panel. Reference: `.env.voice-service.example`

```
# VAPI
VAPI_API_KEY=                    # VAPI dashboard API key
VAPI_PHONE_NUMBER=               # Assigned VAPI number (E.164)
VAPI_ASSISTANT_ID=               # Assistant ID from VAPI dashboard

# Main DriveBook app
MAIN_APP_URL=https://drivebook.com.au
VOICE_SERVICE_API_KEY=           # Shared secret for /api/* calls

# Twilio (SMS only — calls handled by VAPI)
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_PHONE_NUMBER=             # Fallback SMS number

# Upstash Redis (session recovery)
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=

# Support contact (embedded in VAPI prompt)
SUPPORT_PHONE=                   # e.g. 0488 000 000 (real number)

# Server
PORT=3000
NODE_ENV=production
```

After changing `SUPPORT_PHONE`, rebuild the VAPI prompt:
```bash
node scripts/build-vapi-prompt.js
```
Then update the prompt in the VAPI dashboard.

---

## Deploy

Railway auto-deploys on push to `main`. No Docker build step required — Railway uses the `npm start` command from `package.json`.

**To trigger a manual redeploy:** push to `main` or click "Redeploy" in Railway dashboard.

**Health check:** `GET https://voice.drivebook.com.au/api/health`  
Expected: `{"status":"ok"}`

---

## VAPI Configuration

VAPI assistant is configured in the VAPI dashboard at https://app.vapi.ai.

`VAPI_SYSTEM_PROMPT.md` is the authoritative conversation prompt. `config/vapi-assistant-runtime.json` is the canonical **proposal** for function schemas, keypad settings and required server events; it has not been deployed or compared with a live assistant.

The intended assistant configuration uses the shared static `VAPI_ASSISTANT_ID` contract, the hybrid root Server URL, and `assistant.serverMessages` containing `tool-calls`, `conversation-update` and `status-update`. The route also handles `assistant-request`, which Vapi may send for an inbound phone number without a fixed assistant ID; that request is not required when the phone number is already linked to a static assistant. The intended `keypadInputPlan` enables input, uses a 2-second timeout and `#` delimiter, and sets `triggerResponseEnabled` to `false`. A Vapi custom credential must send the `x-vapi-secret` header expected by `middleware/auth.js`. Do not store a credential ID or secret in this manifest.

Do not set a function-tool-level Server URL: Vapi gives that higher precedence than the assistant Server URL for tool calls. The intended function tools inherit the assistant endpoint. Phone-number and organization Server URL settings remain external and must be checked before any separately authorized deployment.

`scripts/update-vapi-assistant.js` is a legacy prompt-only updater using the older `serverUrl`/`serverUrlSecret` fields. It does not deploy `config/vapi-assistant-runtime.json` or synchronize tool schemas, so do not use it as a complete runtime updater. The current Vapi API describes an assistant `server` object and tool-level Server URLs; verify the active account/API mapping before any deployment. See [Vapi server URL precedence](https://docs.vapi.ai/server-url/setting-server-urls) and [assistant fields](https://docs.vapi.ai/api-reference/assistants/create?explorer=true).

The phone proposal-confirmation flow is not deployable yet: its core proposal/confirmation endpoints and durable transaction support are pending. Do not expose direct lifecycle mutation tools. The manifest excludes `createBooking`, `cancelBooking` and `rescheduleBooking`; local server dispatch rejects those legacy names in any case.

After a separate deployment authorization, build the prompt with `node scripts/build-vapi-prompt.js`, compare the generated prompt and runtime manifest with the assistant's actual configuration, and verify the webhook credential, event subscriptions and every function schema before publishing. This package performed no Vapi update.

---

## Twilio Configuration

Twilio handles the phone number pool. Each PRO+ instructor number is:
- Owned by DriveBook's Twilio account
- Webhook configured to: `https://voice.drivebook.com.au/api/voice/incoming`
- Managed via `/admin/voice-lines` in the admin dashboard

**Add a new number to pool:**
1. Buy in Twilio Console
2. Set webhook URL above
3. Add to pool via `/admin/voice-lines` → Add Number

---

## Logs

View in Railway dashboard → Deployments → Logs.

Key log patterns to watch:
- `VAPI tool call:` — tool invocations from VAPI
- `SMS sent` — Twilio delivery confirmation
- `Session recovered` — Redis session resume
- `ERROR` — any errors needing investigation

---

## Rollback

In Railway: Deployments → select previous deployment → Redeploy.

---

## Local Development

```bash
cp .env.voice-service.example .env
npm install
npm run dev       # nodemon with auto-reload
```

Test VAPI webhooks locally with ngrok:
```bash
ngrok http 3000
# Use the ngrok URL in VAPI dashboard temporarily
```
