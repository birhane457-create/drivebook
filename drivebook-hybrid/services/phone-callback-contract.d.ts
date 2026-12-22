export interface PhoneCallbackDetails {
  callerName: string
  callbackNumber: string
  reason: string
  preferredTime: string | null
}

export interface SubmitPhoneCallbackRequest {
  /** Vapi call.id from the authenticated event, never from tool arguments. */
  callId: string
  /** Vapi message.phoneNumber.number from the authenticated event. */
  calledNumber: string
  callbackDetails: PhoneCallbackDetails
  callerAgreement: {
    status: 'affirmative'
    source: 'assistant-reported-spoken-affirmative-after-readback'
  }
  /** SHA-256 of the canonical callbackDetails JSON defined in the contract doc. */
  requestFingerprint: string
}

export interface PhoneCallbackPersistenceReceipt {
  status: 'persisted' | 'replayed'
  receiptId: string
  providerId: string
  callId: string
  calledNumber: string
  requestFingerprint: string
  savedAt: string
}
