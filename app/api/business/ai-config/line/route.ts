/**
 * GET /api/business/ai-config/line
 *
 * Returns the signed-in provider's dedicated AI receptionist line for display
 * on their own dashboard — the number callers dial, its operational status,
 * and the setup steps still missing. Read-only.
 *
 * Response semantics:
 *   - phoneNumber/voiceLineStatus come from ProviderVoiceLine, the canonical
 *     industry-agnostic source of truth.
 *   - tierEligible reflects the PRO/STUDIO/PREMIUM requirement.
 *   - businessConfigured / capabilitiesEnabled reflect BusinessAIConfig and
 *     BusinessCapabilities readiness.
 *   - operationalHealth is always 'unverified': a database-assigned ACTIVE
 *     line is never presented as proof that a live call connects. The UI must
 *     keep displaying that caveat.
 *   - Twilio SIDs, account identifiers and any credential material are never
 *     returned — callers only need the dial-in number itself.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { isDedicatedLineTier } from '@/lib/services/voice-line-service'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const providerId = session?.user?.providerId
  if (!providerId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let provider
  try {
    provider = await prisma.provider.findUnique({
      where: { id: providerId },
      select: {
        id: true,
        subscriptionTier: true,
        voiceLine: { select: { phoneNumber: true, voiceLineStatus: true } },
        voiceLineRecord: { select: { answeredCalls: true, lastCallAt: true } },
        business: {
          select: {
            isActive: true,
            aiConfig: { select: { id: true } },
            capabilities: { select: { aiReceptionist: true, voiceLine: true } },
          },
        },
      },
    })
  } catch (dbError: any) {
    console.error(`[AI Line GET] Database error fetching Provider ${providerId}:`, dbError)
    return NextResponse.json(
      { error: 'Database error fetching provider', code: 'DB_ERROR' },
      { status: 500 }
    )
  }

  if (!provider) {
    return NextResponse.json({ error: 'Provider not found' }, { status: 404 })
  }

  const capabilitiesEnabled =
    provider.business?.capabilities?.aiReceptionist === true &&
    provider.business?.capabilities?.voiceLine === true

  // Recent activity — callbacks lodged through this line's provider in the
  // last 30 days, plus the line's lifetime answered-call counter and last
  // resolved call timestamp. Read-only visibility; usage is unlimited.
  let callbacksLast30d = 0
  try {
    callbacksLast30d = await prisma.voiceCallback.count({
      where: {
        providerId,
        createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
      },
    })
  } catch {
    callbacksLast30d = 0
  }

  return NextResponse.json({
    tierEligible: isDedicatedLineTier(provider.subscriptionTier ?? ''),
    subscriptionTier: provider.subscriptionTier,
    phoneNumber: provider.voiceLine?.phoneNumber ?? null,
    voiceLineStatus: provider.voiceLine?.voiceLineStatus ?? 'NONE',
    suspendedReason:
      provider.voiceLine?.voiceLineStatus === 'SUSPENDED'
        ? 'DriveBook paused this line — contact support to restore it.'
        : null,
    businessConfigured: !!provider.business?.aiConfig,
    capabilitiesEnabled,
    businessActive: provider.business?.isActive ?? false,
    activity: {
      callsAnswered: provider.voiceLineRecord?.answeredCalls ?? 0,
      lastCallAt: provider.voiceLineRecord?.lastCallAt ?? null,
      callbacksLast30d,
    },
    // Configuration-level status only — never proof of live call health.
    operationalHealth: 'unverified',
  })
}
