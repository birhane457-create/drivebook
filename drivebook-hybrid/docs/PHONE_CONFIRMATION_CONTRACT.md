# Telephone receptionist confirmation contract

**Status: AI-side contract implemented; core API and persistence are not implemented.**

The hybrid service must never treat model arguments such as `confirmed: true`, a transcript paraphrase, or a Vapi function call by itself as caller consent. The AI-side adapter calls only the core confirmation interface below. If that interface is unavailable, mismatched, expired, or returns no authoritative bound result, it returns an error and does not call the existing direct booking/cancellation/reschedule routes.

## Vapi source contract

Vapi sends server events as POST envelopes with `message.type` and `message.call`. Its `conversation-update` payload carries the current conversation history in `message.messages`, so previous keypad entries can be present. A direct keypad entry made with `keypadInputPlan.triggerResponseEnabled: false` is a user message with `metadata.keypadEntry: true`. The parser therefore considers only the newest committed message, and accepts it only when it is that tagged user message with exact text `User's Keypad Entry: 1` or `User's Keypad Entry: 2`. Older keypad entries in history never authorize an action. The event also needs an authenticated call ID, trusted destination number and event timestamp. Other shapes fail closed. See [Vapi keypad input settings](https://docs.vapi.ai/documentation/assistants/conversation-behavior/keypad-input-settings) and [Vapi server events](https://docs.vapi.ai/server-url/events).

This source code does not configure Vapi. The deployed assistant must separately enable keypad input, deliver `conversation-update` messages to the authenticated server URL, and tell the caller to press 1 or 2. Until that external configuration is verified, there is no usable confirmation event and core execution must reject.

The event example in Vapi's docs does not show a stable per-message ID. The AI adapter derives an event fingerprint from the authenticated call ID, line, timestamp and digit. Core must enforce a unique event record and a one-time proposal transition; the fingerprint alone is not the concurrency boundary.

## AI-to-core API contract

All proposed routes below require the internal voice-service credential. The core resolves the provider from the trusted assigned line; it must reject model-supplied provider/business IDs. These endpoints do not exist in the current core source and are not implemented by this package.

### Prepare an action proposal

`POST /api/voice/receptionist/proposals/prepare`

Request:

```json
{
  "action": "book | cancel | reschedule",
  "callId": "Vapi call ID from authenticated event metadata",
  "calledNumber": "trusted assigned destination number",
  "details": { "...": "requested action details; no provider identity" }
}
```

Core must re-resolve current provider assignment, eligibility and action permissions. It validates the package and price, customer/OTP proof, slot, timezone, contact and location data. It stores an immutable canonical snapshot and returns:

```json
{
  "proposalId": "opaque random ID",
  "providerId": "server-resolved provider ID",
  "callId": "same call ID",
  "calledNumber": "same assigned number",
  "action": "book | cancel | reschedule",
  "proposalFingerprint": "64-character SHA-256 of canonical immutable snapshot",
  "expiresAt": "UTC timestamp, no more than 120 seconds after creation",
  "summary": "exact caller-facing details to read back",
  "snapshot": {
    "action": "...",
    "customerReference": "verified customer ID or null for a new customer",
    "customerFingerprint": "canonical customer/contact binding",
    "servicePackageFingerprint": "package/service identity or null",
    "priceMinorUnits": 12300,
    "currency": "AUD",
    "slot": { "startAt": "UTC timestamp", "endAt": "UTC timestamp", "timezone": "IANA zone" },
    "originalSlot": null,
    "locationFingerprint": "canonical location binding or null",
    "bookingReference": null,
    "cancellationTermsFingerprint": null
  }
}
```

For cancellation, bind the booking and cancellation consequence. For rescheduling, bind the booking, original slot, replacement slot and customer proof. The AI returns only the summary and expiry to the model; identifiers remain internal.

### Record keypad confirmation or decline

`POST /api/voice/receptionist/proposals/keypad-decision`

Request:

```json
{
  "source": "vapi-keypad",
  "eventId": "AI-derived stable event fingerprint",
  "occurredAt": "Vapi event timestamp",
  "callId": "authenticated Vapi call ID",
  "calledNumber": "authenticated Vapi destination number",
  "digit": "1 | 2",
  "decision": "confirm | decline"
}
```

Core maps 1 to confirm and 2 to decline. It must locate the one active proposal for that exact call and line; reject events predating the proposal, outside its short expiry, from another provider/line, with an already-seen event ID, or against a non-prepared proposal. It must atomically record one decision. A repeated delivery must be reported as duplicate and must not create another transition.

### Expire a proposal

`POST /api/voice/receptionist/proposals/expire`

The AI sends a call-ended signal when it has authenticated correlation metadata. Core also enforces expiry itself on every decision and execution attempt; a webhook timeout or missed call-ended event must not leave a usable proposal. No keypad input means no confirmation and therefore no execution.

### Execute the confirmed proposal

`POST /api/voice/receptionist/proposals/execute-confirmed`

Request contains only `callId`, trusted `calledNumber` and the Vapi execution tool-call ID. It must not accept an action, provider, customer, service, time, price or confirmation claim from the model. In one database transaction, core finds the active confirmed proposal, rechecks provider eligibility/action permission, customer ownership/OTP proof and current availability, atomically consumes the one-use confirmation, performs the appropriate mutation, and persists the exact outcome/idempotency result.

The response must include the proposal binding and a confirmation receipt that match the call, line, action, proposal fingerprint and a direct `vapi-keypad` decision of `confirm`. It must return `status: "executed"` only when the mutation and consumption commit together. Exact execution retries return the stored same result; changed or replayed requests return a conflict/no-action result. The AI validates the receipt before returning the outcome to Vapi.

## Persistence requirements for core

- Durable, immutable proposal snapshot with provider, call, line, action, customer/verification reference, service/package, price/currency, exact slot/timezone, contact/location fingerprints, proposal fingerprint, state and expiry.
- Explicit states such as `PREPARED`, `CONFIRMED`, `DECLINED`, `EXPIRED`, `EXECUTED`; database-enforced state requirements and terminal timestamps.
- Unique proposal IDs and unique Vapi event IDs; at most one active proposal per call. Concurrency-safe compare-and-transition from `PREPARED`.
- Atomic one-time confirmation consumption with final mutation, current authorization checks and availability recheck.
- Idempotency by proposal and execution tool-call ID, with exact request/result matching.
- Retention and access controls for call IDs, customer references and contact/location fingerprints.
- No fallback to process memory or the existing voice-session map if storage or transaction work fails.

## Failure behavior

Missing/malformed event metadata, unsupported digits, a latest message that is not a directly tagged keypad entry, wrong call/line, stale event, duplicate event, expiry, disabled action, suspended provider, unavailable authority, invalid receipt, or failed atomic execution means no mutation. A caller must prepare and confirm a new proposal after any material change.

## Required tests before enabling the workflow

Core must test concurrent identical confirmation deliveries, concurrent execution attempts, expiry/replay, provider reassignment or suspension between prepare and execute, disabled actions, customer/OTP mismatch, changed price/package/customer/slot/location, availability changes, and transaction rollback. AI mocked tests do not verify these database guarantees.
