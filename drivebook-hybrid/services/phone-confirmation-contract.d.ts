/**
 * AI-to-core contract for telephone receptionist action confirmation.
 *
 * Core owns proposal persistence, current provider/customer authorization,
 * one-time consumption and the financial/booking mutation transaction.
 */
export type PhoneProposalAction = 'book' | 'cancel' | 'reschedule'
export type CallerDecision = 'confirm' | 'decline'

export interface PreparePhoneProposalRequest {
  action: PhoneProposalAction
  callId: string
  calledNumber: string
  /** Model-originated action details, with identity/scope fields removed. */
  details: Record<string, unknown>
}

export interface PhoneProposalSnapshot {
  action: PhoneProposalAction
  customerReference: string | null
  customerFingerprint: string
  servicePackageFingerprint: string | null
  priceMinorUnits: number | null
  currency: string | null
  slot: null | {
    startAt: string
    endAt: string
    timezone: string
  }
  originalSlot: null | {
    startAt: string
    endAt: string
    timezone: string
  }
  locationFingerprint: string | null
  bookingReference: string | null
  cancellationTermsFingerprint: string | null
}

export interface DurablePhoneProposal {
  proposalId: string
  providerId: string
  callId: string
  calledNumber: string
  action: PhoneProposalAction
  proposalFingerprint: string
  expiresAt: string
  summary: string
  snapshot: PhoneProposalSnapshot
}

export interface DirectCallerDecisionEvent {
  source: 'vapi-keypad'
  eventId: string
  occurredAt: string
  callId: string
  calledNumber: string
  digit: '1' | '2'
  decision: CallerDecision
}

export interface VapiConversationMessage {
  role?: string
  message?: unknown
  metadata?: { keypadEntry?: unknown; [key: string]: unknown }
  [key: string]: unknown
}

export interface VapiServerMessage {
  type?: string
  timestamp?: unknown
  status?: unknown
  phoneNumber?: { number?: unknown; [key: string]: unknown }
  call?: { id?: unknown; [key: string]: unknown }
  messages?: VapiConversationMessage[]
  [key: string]: unknown
}

export interface PhoneProposalDecisionReceipt {
  source: 'vapi-keypad'
  status: 'confirmed' | 'declined' | 'expired' | 'duplicate' | 'mismatch'
  proposalId: string
  providerId: string
  callId: string
  calledNumber: string
  action: PhoneProposalAction
  proposalFingerprint: string
  eventId: string
  decision: CallerDecision
  decidedAt: string
  expiresAt: string
}

export interface ExpirePhoneProposalRequest {
  callId: string
  calledNumber: string
  eventId: string
  occurredAt: string
  reason: 'call-ended' | 'proposal-timeout'
}

export interface ExecuteConfirmedPhoneProposalRequest {
  callId: string
  calledNumber: string
  executionToolCallId: string
}

export interface AuthoritativePhoneExecutionResult {
  status: 'executed' | 'expired' | 'declined' | 'unconfirmed' | 'duplicate' | 'mismatch'
  proposal: DurablePhoneProposal
  confirmation: PhoneProposalDecisionReceipt
  executedAt: string
  /** Sanitized response suitable to return to the model/caller. */
  callerFacingResult: string
}

export interface PhoneConfirmationAuthority {
  prepareProposal(request: PreparePhoneProposalRequest): Promise<DurablePhoneProposal>
  recordCallerDecision(event: DirectCallerDecisionEvent): Promise<PhoneProposalDecisionReceipt>
  expireProposal(request: ExpirePhoneProposalRequest): Promise<unknown>
  executeConfirmedProposal(
    request: ExecuteConfirmedPhoneProposalRequest,
  ): Promise<AuthoritativePhoneExecutionResult>
}
