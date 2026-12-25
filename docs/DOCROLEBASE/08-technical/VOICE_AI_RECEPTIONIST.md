# Voice AI Receptionist

**Status:** Phone channel live for business Q&A, read-only availability, and callback/quote requests. Booking, payment, refund, and wallet actions remain unavailable by phone. Browser receptionist supports OTP-verified proposals and mutations.

---

## Architecture

| Component | Technology | Role |
|---|---|---|
| Vapi | GPT-4o-mini + 11Labs voice | Call media, transcription, tool-calls |
| Hybrid voice service (Railway) | Node/Express (`drivebook-hybrid/`) | Vapi webhook, assistant-request forwarding, tool dispatch with trusted provider injection |
| Next.js app | Next.js 14 | Assistant resolution, tool executors, callback persistence |

Runtime resolution: every inbound call triggers Vapi's assistant-request against `POST /api/voice/assistant-request`, which resolves the dialled DriveBook number to its assigned provider, voice line, business, and `BusinessAIConfig`, and returns a provider-specific assistant. Nothing provider-specific is stored in Vapi.

Fail-closed gates on assistant-request (all return 404 and the call falls to the general line): unknown number; number not ASSIGNED, quarantined, or not VAPI_LINKED; provider inactive; voice line missing or not ACTIVE; business missing/inactive; no AI config; AI receptionist or voice-line capability disabled.

## Phone tool policy

`lib/voice/phone-tool-policy.json` + `lib/voice/phone-tool-policy.js` define the only tools a phone assistant may invoke. The hybrid dispatcher runs every tool call through `preparePhoneToolCall`, which rejects non-allowlisted names, strips model-supplied identity arguments (`providerId`, `instructorId`, `businessId`, `businessSlug`), and injects the trusted provider id resolved from the inbound line. Suspended, unassigned, or ineligible lines resolve no trusted context, so provider-scoped tools are denied for them.

**Provider-scoped tools (require trusted line):**

| Tool | Executor | Purpose |
|---|---|---|
| `getPackages` | GET `/api/packages` | Verbatim package strings |
| `getAvailableSlots` | GET `/api/availability/slots` | Live slot availability |
| `checkAvailability` | POST `/api/voice/availability` | Slot conflict check with alternatives |
| `validateLocation` | POST `/api/locations/validate` | Postcode/suburb validation |
| `checkServiceArea` | GET `/api/public/check-service-area` | Service-area coverage |
| `requestCallback` | POST `/api/voice/callbacks` | Callback/quote request lodging |

**Disabled on the phone channel:** `createBooking`, `cancelBooking`, `rescheduleBooking`, `lookupBookings`, `getPublicBooking`, `getBookingTimeline`, `getPaymentStatus`, `getPaymentSummary`, `getCancellationPolicy`, `sendOtp`, `confirmOtp`, instructor discovery tools. The legacy `POST /api/voice/bookings` writer returns 410 with the payment-flow rationale, and the hybrid proxy blocks phone POSTs to booking, bulk-booking, callback, and public cancel/reschedule paths so only the dispatcher can reach the callback executor.

Assistant manifests are filtered through the same policy, so a fully eligible provider's phone assistant exposes `requestCallback` plus the read-only provider-scoped tools; providers without an active trusted line receive no assistant at all. The assistant prompt permits lodging a callback/quote request only after confirming caller details and consent, forbids claiming any booking, payment, quote, or callback as confirmed, and directs booking/payment requests to the provider's approved channel.

## Callback/quote request flow (phone)

1. Assistant confirms caller name, callback number, reason (quote details), optional preferred time, and consent to be contacted, then invokes `requestCallback`.
2. Hybrid resolves the trusted provider from the inbound line and dispatches `POST /api/voice/callbacks` with the trusted provider id and Vapi call id; model-supplied identity is stripped beforehand.
3. The executor authenticates via the voice-service credential, rate-limits per provider, re-verifies provider eligibility (active provider, ACTIVE line, active business with AI config, capabilities enabled, `quote` or `message` allowed action), and persists one `VoiceCallback` row keyed `(providerId, phone:{callId})`.
4. Replay of the same tool call converges on the existing row (`saved: true` again); a differing payload for the same call returns 409 `CALLBACK_IDEMPOTENCY_CONFLICT`.
5. An audit log entry (`VOICE_CALLBACK_REQUESTED`, channel `phone`) records the lodging without storing caller PII beyond the callback record itself.

The provider remains responsible for responding to the request. No booking, payment, refund, or wallet mutation occurs anywhere in this flow.

## Browser receptionist

`POST /api/voice/browser` serves the provider-dashboard text receptionist behind provider session auth, subscription checks, and business context resolution. Booking proposals require live package and availability tools plus explicit human confirmation; cancellation and reschedule require email OTP verification, provider-scoped booking lookup, and delegation to the public OTP mutation routes, which enforce the CRIT-1 authorization locking contract. Chat never claims completion unless the browser returns a successful result; callbacks persist through the same idempotent `VoiceCallback` mechanism under a browser conversation key.

## Operational traceability

- Per-number usage counters (`answeredCalls`, `lastCallAt`) increment on each resolved assistant handoff.
- Vapi webhook secrets verify fail-closed with constant-time comparison in hybrid middleware; missing configuration rejects.
- Tool dispatch, policy denials, and proxy requests are logged by the hybrid service with request ids; assistant-request declines log their gate reason.
- Callback lodgings are auditable via `VoiceCallback` rows and `VOICE_CALLBACK_REQUESTED` audit entries.

## Live acceptance checklist (operator)

Run against the assigned real instructor line, capturing transcripts/recordings where authorized, assistant-request logs with gate reasons, usage-counter deltas, and the callback record from step 3.

**Deployment parity (prerequisite):** record the deployed hybrid service's revision or commit hash and confirm it contains the `requestCallback` dispatch mapping and the phone tool policy with `requestCallback` on the provider-scoped allowlist. The app side under test must be the build containing commit `71fac81f3` or later. Do not run the checklist against a hybrid revision predating the callback policy change.

**Consent evidence:** for step 3, retain the transcript or recording segment showing the caller confirming their name, callback number, quote reason, and agreement to be contacted before the assistant invoked `requestCallback`. Consent is verified by comparing that segment's timestamp against the `VoiceCallback` row (`phone:{callId}` key) and the `VOICE_CALLBACK_REQUESTED` audit entry; prompt-level confirmation alone is not accepted as consent evidence.

1. Greeting uses the provider's configured greeting; FAQ answers come only from configured FAQ/business description.
2. Availability question is answered from the live availability tool, not opening hours.
3. Quote/callback request: assistant confirms name, number, reason, consent; call ends with a non-confirmation phrasing; `VoiceCallback` row exists keyed `phone:{callId}`; a repeat invocation does not create a second row; consent evidence captured per the paragraph above.
4. Booking and payment requests are refused and redirected to the approved channel; no booking or payment claim is spoken.
5. A suspended or ineligible line's call falls to the general DriveBook line (assistant-request returns 404 for that number).
6. Calling a second provider's line yields only that provider's context; no cross-provider information appears.
7. Transcript review confirms no invented prices, policies, bookings, or payment confirmations.

## Deployment

Hybrid service and Vapi assistant configuration deploy independently of the Next.js app. Assistant behavior changes that alter tools require updating the assistant-request toolset only; the phone policy JSON is the single source of tool availability.
