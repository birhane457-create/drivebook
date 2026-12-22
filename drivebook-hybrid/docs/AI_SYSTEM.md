# AI Voice Receptionist — System Guide

**Last Updated:** July 2026  
**AI Engine:** VAPI (Voice AI Platform)  
**Telephony:** Twilio  
**Deployment:** Railway (`voice.drivebook.com.au`)

---

## What It Does

The assistant loads context for the provider assigned to the trusted inbound number, answers supported business questions, checks packages and availability, and supports customer verification and read-only booking information.

`VAPI_SYSTEM_PROMPT.md` is the sole conversation prompt source. `config/vapi-assistant-runtime.json` is the checked-in proposal for Vapi keypad settings, server events, and function schemas. `server.js` dispatches calls and `utils/phone-tool-policy.js` applies per-tool policy. The checked-in manifest is not deployed, and live Vapi function schemas have not been inspected.

## Confirmation contract status

Telephone booking, cancellation and rescheduling must use proposal preparation, a direct caller keypad decision, and confirmed execution. The AI-side contract is documented in `docs/PHONE_CONFIRMATION_CONTRACT.md`. Its core API endpoints and durable proposal store are not yet implemented; until they are, the hybrid service intentionally rejects direct lifecycle mutation tools and confirmed execution fails closed. This repository change does not update Vapi or Railway configuration.

---

## Tool status (local dispatcher)

| Tool group | Status | Details |
|---|---|---|
| `lookupInstructor`, packages, availability, location, verification and read tools | Dispatcher-supported | Parameters are defined in `config/vapi-assistant-runtime.json`; provider scope is server-resolved. |
| `getInstructorRecommendations`, `findInstructors`, `searchInstructorsByLocation` | Compatibility | Retained for compatibility and server-scoped to the assigned provider. They must not select or switch providers. |
| `prepareBookingProposal`, `prepareCancellationProposal`, `prepareRescheduleProposal`, `executeConfirmedProposal` | Declared; core dependency missing | These route only through the confirmation orchestrator. The required core endpoints and durable authority are not implemented, so they fail closed. |
| `createBooking`, `cancelBooking`, `rescheduleBooking` | Blocked legacy dispatch names | The server rejects direct mutation calls. They are excluded from the intended Vapi assistant tool list. |
| `healthCheck` | Internal | Not an assistant function tool. |

---

## Legacy booking response behavior (not the current assistant flow)

Older documentation describes `createBooking` responses that included payment links and triggered SMS delivery. This is not the current phone assistant contract: direct `createBooking` is blocked, and no phone lifecycle mutation is enabled until the core confirmation authority exists. Do not use this section to configure the Vapi assistant.

Historical behavior was:
- `bookingType: 'now'` → student receives SMS with DriveBook payment page link
- `bookingType: 'later'` → student receives SMS with Stripe Checkout link

`main-app-proxy.js` previously detected the response and sent the appropriate SMS via Twilio.

---

## Session Recovery

If a call drops mid-booking, VAPI will start a new session. The hybrid service stores session state in Upstash Redis (1h TTL) so the conversation can resume. This is handled by `services/voice-session-service.js`.

---

## Call Flows

**Book Now (target flow; blocked until the core confirmation API exists):**
```
Caller calls the provider's assigned line → Vapi loads that provider's context →
getPackages and availability → prepareBookingProposal →
assistant reads the exact proposal → caller presses 1 or 2 →
executeConfirmedProposal → core atomically checks confirmation and current eligibility/availability →
Vapi reports only the authoritative result
```

**Book Later:**
```
Same confirmation boundary as Book Now; a changed booking type requires a fresh proposal.
```

**Cancel:**
```
Caller completes purpose-specific customer verification →
getCancellationPolicy → prepareCancellationProposal →
assistant reads exact consequence → caller presses 1 or 2 →
executeConfirmedProposal → core atomically verifies and performs cancellation
```

**Reschedule:** Customer verification and current availability are checked first, then `prepareRescheduleProposal` binds the existing and replacement slots. The caller presses 1 or 2 after hearing the exact proposal; only `executeConfirmedProposal` may request the mutation.

---

## Runtime source and deployment boundary

`VAPI_SYSTEM_PROMPT.md` is the only prompt source. `scripts/build-vapi-prompt.js` substitutes support contact values into the ignored built file. `config/vapi-assistant-runtime.json` declares the intended tool schemas, keypad plan and server-message requirements. The legacy `scripts/update-vapi-assistant.js` only patches a prompt and optional legacy server fields; it does not deploy the manifest or function schemas and must not be treated as a complete runtime updater. No Vapi configuration has been changed by this work.

---

## Testing

```bash
# Test a tool call directly
curl -X POST https://voice.drivebook.com.au/api/findInstructors \
  -H "Content-Type: application/json" \
  -d '{"suburb":"Bayswater","transmissionType":"Automatic"}'

# Test health
curl https://voice.drivebook.com.au/api/health
```

For end-to-end testing, call the VAPI test number from the VAPI dashboard (doesn't use Twilio credits).

---

## Known Issues / Limitations

- TTS (Adam, 11Labs) occasionally mispronounces Eritrean names. Consider `en-AU-NatashaNeural` (Azure) as an alternative.
- The `/set-password` flow (new accounts after voice booking) needs manual QA: call → book later → receive SMS → click link → correct email → set password.
- `SUPPORT_PHONE` in `VAPI_SYSTEM_PROMPT.md` is a placeholder until a real number is set.
