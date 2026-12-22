import type {
  AuthoritativePhoneExecutionResult,
  DirectCallerDecisionEvent,
  DurablePhoneProposal,
  ExecuteConfirmedPhoneProposalRequest,
  ExpirePhoneProposalRequest,
  PreparePhoneProposalRequest,
  PhoneProposalDecisionReceipt,
} from './phone-confirmation-contract'

export const CORE_CONFIRMATION_PATHS: Readonly<{
  prepare: string
  decision: string
  expire: string
  execute: string
}>

export interface CoreConfirmationHttpResponse {
  status: number
  data: unknown
}

export type CoreConfirmationHttpClient = (options: Record<string, unknown>) => Promise<CoreConfirmationHttpResponse>

export interface CorePhoneConfirmationClient {
  prepareProposal(request: PreparePhoneProposalRequest): Promise<DurablePhoneProposal>
  recordCallerDecision(event: DirectCallerDecisionEvent): Promise<PhoneProposalDecisionReceipt>
  expireProposal(request: ExpirePhoneProposalRequest): Promise<unknown>
  executeConfirmedProposal(request: ExecuteConfirmedPhoneProposalRequest): Promise<AuthoritativePhoneExecutionResult>
}

export function createCorePhoneConfirmationClient(options: {
  axios: CoreConfirmationHttpClient
  baseUrl?: string
  apiKey?: string
  timeoutMs?: number
}): CorePhoneConfirmationClient
