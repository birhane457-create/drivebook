# Phone callback Core contract (proposal only)

The AI service implements a client for `POST /api/voice/receptionist/callbacks`. This is a proposed Core-owned endpoint; this work does not add the endpoint, persistence, schema, or migration. Until Core implements and reviews it, the phone callback tool must fail closed.

## Request

The AI service sends JSON using its configured service API key in `x-api-key`, over the configured Core base URL, with a finite request timeout. The body is:

```json
{
  "callId": "<authenticated Vapi message.call.id>",
  "calledNumber": "+61412345678",
  "callbackDetails": {
    "callerName": "Sam Customer",
    "callbackNumber": "+61400123456",
    "reason": "Ask about lesson availability",
    "preferredTime": "Weekday afternoon"
  },
  "callerAgreement": {
    "status": "affirmative",
    "source": "assistant-reported-spoken-affirmative-after-readback"
  },
  "requestFingerprint": "<64 lowercase hexadecimal SHA-256 characters>"
}
```

`preferredTime` is `null` when the caller did not provide one. The AI server obtains `callId` and `calledNumber` from the authenticated Vapi event. The model cannot submit provider, business, call, or destination-number identity. Core must resolve the current provider assignment from `calledNumber`, authorize callback submission for that provider, validate the service identity, and reject an unassigned, inactive, suspended, or ineligible provider.

The fingerprint is SHA-256 over UTF-8 `JSON.stringify` of an object with properties in exactly this order: `callerName`, `callbackNumber`, `reason`, `preferredTime`. Names and reasons are trimmed; callback numbers have spaces, parentheses, and hyphens removed; an absent preferred time is `null`.

## Core persistence and idempotency requirements

- Persist the callback durably before returning success.
- Enforce uniqueness on the Core-resolved `(providerId, callId)` pair atomically. A read-then-write check without a database-enforced uniqueness/transaction boundary is insufficient.
- If the pair already exists with the same independently recomputed fingerprint, return the same original receipt and saved timestamp with `status: "replayed"`.
- If the pair exists with different callback details, return HTTP 409 and do not change the original callback.
- A database or authorization failure must not return a success receipt.
- Do not return callback records belonging to other providers.

## Success receipt

Return HTTP 200/201 and a JSON object with:

```json
{
  "status": "persisted",
  "receiptId": "<stable opaque receipt ID>",
  "providerId": "<Core-resolved provider ID>",
  "callId": "<request callId>",
  "calledNumber": "<request calledNumber>",
  "requestFingerprint": "<recomputed fingerprint>",
  "savedAt": "<original durable UTC timestamp>"
}
```

Exact retries return the same receipt identity and timestamp, with `status: "replayed"`. The AI service validates every listed binding before it tells the caller that the callback was saved. Missing, malformed, stale, or mismatched receipts are failures. HTTP 401/403 means the phone line is not authorized; HTTP 409 means the call already has a different callback request.

## Consent limitation

The AI tool is exposed only after the prompt directs the assistant to read back the collected fields and get a clear affirmative spoken answer; the server also requires `callerAgreed: true` and does not submit on false or missing consent. The model/tool interface does not independently prove the caller's speech. If Core or product policy requires independently verifiable consent, a separate direct-event consent contract is required before deployment. Silence and ambiguous responses must never trigger the tool.

## Deployment gate

This client and contract are source-level only. Do not expose the tool in a live assistant until Core implements the endpoint and its durable, provider-scoped authorization/idempotency contract is separately verified.
