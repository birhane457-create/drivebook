/**
 * Phone-channel callback/quote request lodging.
 *
 * Trusted identity only: the provider id arrives from the phone tool policy's
 * trusted-line injection (hybrid dispatcher), never from model arguments. The
 * persist key derives from the Vapi call id supplied by the dispatcher, so
 * tool-call replay converges on the existing VoiceCallback row instead of
 * creating duplicates. Provider eligibility mirrors the assistant-request
 * gates so suspended or disabled lines cannot lodge requests.
 *
 * This records a REQUEST the provider must respond to. It never creates
 * bookings, collects payments, issues refunds, or changes wallet balances,
 * and success must never be phrased to the caller as a confirmed quote or
 * booking.
 */
import { z } from 'zod'
import { callbackDetails, saveCallback, type StoredCallbackDetails } from '@/lib/voice/callbacks'

export const phoneCallbackRequestInput = z.object({
  providerId: z.string().trim().min(1).max(128),
  callId: z.string().trim().min(1).max(128),
  details: callbackDetails,
}).strict()

export type PhoneCallbackLodgeResult =
  | { status: 'saved'; httpStatus: 200; callback: StoredCallbackDetails }
  | { status: 'conflict'; httpStatus: 409; code: 'CALLBACK_IDEMPOTENCY_CONFLICT' }
  | { status: 'rejected'; httpStatus: number; code: string }

const REJECTION_STATUS: Record<string, number> = {
  INVALID_CALLBACK_REQUEST: 400,
  PROVIDER_NOT_FOUND: 404,
  PROVIDER_INACTIVE: 403,
  VOICE_LINE_NOT_ACTIVE: 403,
  BUSINESS_UNAVAILABLE: 403,
  CAPABILITIES_DISABLED: 403,
  CALLBACK_ACTION_NOT_ALLOWED: 403,
}

type EligibilityRow = {
  id: string
  isActive: boolean
  voiceLine: { phoneNumber: string | null; voiceLineStatus: string } | null
  business: {
    isActive: boolean
    aiConfig: { allowedActions: string[] | null } | null
    capabilities: { aiReceptionist: boolean; voiceLine: boolean } | null
  } | null
} | null

async function loadEligibility(db: any, providerId: string): Promise<{ code?: string; row?: EligibilityRow }> {
  const row: EligibilityRow = await db.provider.findUnique({
    where: { id: providerId },
    select: {
      id: true,
      isActive: true,
      voiceLine: { select: { phoneNumber: true, voiceLineStatus: true } },
      business: {
        select: {
          isActive: true,
          aiConfig: { select: { allowedActions: true } },
          capabilities: { select: { aiReceptionist: true, voiceLine: true } },
        },
      },
    },
  })
  if (!row) return { code: 'PROVIDER_NOT_FOUND' }
  if (row.isActive !== true) return { code: 'PROVIDER_INACTIVE' }
  if (!row.voiceLine?.phoneNumber || row.voiceLine.voiceLineStatus !== 'ACTIVE') return { code: 'VOICE_LINE_NOT_ACTIVE' }
  const business = row.business
  if (!business?.isActive || !business.aiConfig) return { code: 'BUSINESS_UNAVAILABLE' }
  const caps = business.capabilities
  if (!caps?.aiReceptionist || !caps?.voiceLine) return { code: 'CAPABILITIES_DISABLED' }
  const actions = Array.isArray(business.aiConfig.allowedActions) ? business.aiConfig.allowedActions : []
  if (!actions.includes('message') && !actions.includes('quote')) return { code: 'CALLBACK_ACTION_NOT_ALLOWED' }
  return { row }
}

export async function lodgePhoneCallbackRequest(
  db: any,
  input: unknown,
): Promise<PhoneCallbackLodgeResult> {
  const parsed = phoneCallbackRequestInput.safeParse(input)
  if (!parsed.success) {
    return { status: 'rejected', httpStatus: REJECTION_STATUS.INVALID_CALLBACK_REQUEST, code: 'INVALID_CALLBACK_REQUEST' }
  }
  const { providerId, callId, details } = parsed.data

  const eligibility = await loadEligibility(db, providerId)
  if (eligibility.code) {
    return { status: 'rejected', httpStatus: REJECTION_STATUS[eligibility.code], code: eligibility.code }
  }

  const persistKey = `phone:${callId}`
  const result = await saveCallback(providerId, persistKey, details, db)
  if (result.status === 'conflict') {
    return { status: 'conflict', httpStatus: 409, code: 'CALLBACK_IDEMPOTENCY_CONFLICT' }
  }
  return { status: 'saved', httpStatus: 200, callback: result.callback }
}
