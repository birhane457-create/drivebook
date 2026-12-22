import type {
  PhoneConfirmationAuthority,
  VapiServerMessage,
} from './phone-confirmation-contract'

export interface CallerKeypadEvent {
  source: 'vapi-keypad'
  eventId: string
  occurredAt: string
  callId: string
  calledNumber: string
  digit: '1' | '2'
  decision: 'confirm' | 'decline'
}

export type KeypadParseResult =
  | { status: 'accepted'; event: CallerKeypadEvent }
  | { status: 'ignored'; reason: string }
  | { status: 'rejected'; reason: string }

export function parseVapiKeypadDecision(message: unknown): KeypadParseResult
export function validateProposal(proposal: unknown, expected: {
  action: 'book' | 'cancel' | 'reschedule'
  callId: string
  calledNumber: string
}): boolean
export function validateDecisionReceipt(receipt: unknown, event: CallerKeypadEvent): boolean
export function validateExecutionResult(result: unknown, expected: {
  callId: string
  calledNumber: string
}): boolean
export function createPhoneConfirmationOrchestrator(authority: PhoneConfirmationAuthority): {
  dispatchToolCall(
    toolName: string,
    args: unknown,
    message: VapiServerMessage | unknown,
    toolCallId: string,
  ): Promise<{ result: string } | { error: string } | null>
  handleConversationUpdate(message: unknown): Promise<{ status: string; reason?: string; eventId?: string }>
  expireCallProposal(message: unknown): Promise<{ status: string }>
}
