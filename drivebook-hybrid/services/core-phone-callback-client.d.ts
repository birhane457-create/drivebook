import type { PhoneCallbackPersistenceReceipt, SubmitPhoneCallbackRequest } from './phone-callback-contract'

export const CORE_PHONE_CALLBACK_PATH: '/api/voice/receptionist/callbacks'

export interface CorePhoneCallbackHttpResponse {
  status: number
  data: unknown
}

export type CorePhoneCallbackHttpClient = (options: Record<string, unknown>) => Promise<CorePhoneCallbackHttpResponse>

export interface CorePhoneCallbackClient {
  submitCallback(request: SubmitPhoneCallbackRequest): Promise<PhoneCallbackPersistenceReceipt | { status: 'conflict' | 'unauthorized' }>
}

export function createCorePhoneCallbackClient(options: {
  axios: CorePhoneCallbackHttpClient
  baseUrl?: string
  apiKey?: string
  timeoutMs?: number
}): CorePhoneCallbackClient
