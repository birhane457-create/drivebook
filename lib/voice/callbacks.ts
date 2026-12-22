import { z } from 'zod'
import { prisma } from '@/lib/prisma'

export const callbackDetails = z.object({
  callerName: z.string().trim().min(1).max(120),
  callbackNumber: z.string().trim().regex(/^\+?[\d ()-]+$/).refine(value => {
    const digits = value.replace(/\D/g, '')
    return digits.length >= 8 && digits.length <= 15
  }),
  reason: z.string().trim().min(1).max(600),
  preferredTime: z.string().trim().max(120).optional(),
})

export type StoredCallbackDetails = {
  callId: string
  callerName: string
  callbackNumber: string
  reason: string
  preferredTime: string | null
}

export type SaveCallbackResult =
  | { status: 'saved'; callback: StoredCallbackDetails }
  | { status: 'conflict' }

function sameCallbackDetails(existing: StoredCallbackDetails, details: z.infer<typeof callbackDetails>) {
  return existing.callerName === details.callerName &&
    existing.callbackNumber === details.callbackNumber &&
    existing.reason === details.reason &&
    existing.preferredTime === (details.preferredTime || null)
}

export async function findCallbackReplay(
  providerId: string,
  callId: string,
  details: z.infer<typeof callbackDetails>,
  db: any = prisma,
): Promise<SaveCallbackResult | null> {
  const existingRows = await db.$queryRaw<StoredCallbackDetails[]>`SELECT
    "callId", "callerName", "callbackNumber", "reason", "preferredTime"
  FROM "VoiceCallback"
  WHERE "providerId" = ${providerId} AND "callId" = ${callId}
  LIMIT 1`
  const existing = existingRows[0]
  if (!existing) return null

  return sameCallbackDetails(existing, details)
    ? { status: 'saved', callback: existing }
    : { status: 'conflict' }
}

export async function saveCallback(
  providerId: string,
  callId: string,
  details: z.infer<typeof callbackDetails>,
  db: any = prisma,
): Promise<SaveCallbackResult> {
  const inserted = await db.$queryRaw<StoredCallbackDetails[]>`INSERT INTO "VoiceCallback" (
    "providerId", "callId", "callerName", "callbackNumber", "reason", "preferredTime"
  ) VALUES (
    ${providerId}, ${callId}, ${details.callerName}, ${details.callbackNumber}, ${details.reason}, ${details.preferredTime || null}
  ) ON CONFLICT ("providerId", "callId") DO NOTHING
  RETURNING "callId", "callerName", "callbackNumber", "reason", "preferredTime"`

  if (inserted[0]) return { status: 'saved', callback: inserted[0] }

  // Use a separate statement so READ COMMITTED transactions can observe a
  // concurrent insert after ON CONFLICT has waited for that transaction.
  const replay = await findCallbackReplay(providerId, callId, details, db)
  if (!replay) throw new Error('Callback conflict row could not be read.')
  return replay
}
