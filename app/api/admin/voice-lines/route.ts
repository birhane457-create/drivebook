import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import { assignVoiceLine, releaseVoiceLine, getPoolStats } from '@/lib/services/voice-line-service'
import { requirePermission } from '@/lib/auth/requireRole'
import { PERM } from '@/lib/rbac/permissions'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const deny = await requirePermission(session, PERM.OPERATIONS_VOICE_LINES_VIEW)
  if (deny) return deny

  const [stats, numbers] = await Promise.all([
    getPoolStats(),
    prisma.twilioPhoneNumber.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        provider: {
          select: { id: true, name: true, subscriptionTier: true },
        },
      },
    }),
  ])

  // Fetch voiceLineStatus for all assigned providers in a single query.
  // Canonical source: ProviderVoiceLine (industry-agnostic).
  const assignedProviderIds = numbers
    .map((n) => n.assignedTo)
    .filter((id): id is string => !!id)

  const voiceLines = assignedProviderIds.length > 0
    ? await prisma.providerVoiceLine.findMany({
        where: { providerId: { in: assignedProviderIds } },
        select: { providerId: true, voiceLineStatus: true },
      })
    : []

  const statusByProvider = new Map<string, string>(
    voiceLines.map((v: { providerId: string; voiceLineStatus: string }) => [v.providerId, v.voiceLineStatus])
  )

  // Callback activity per assigned provider within the last 30 days — feeds the
  // admin usage columns without touching provider-facing surfaces.
  const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  const callbackGroups = assignedProviderIds.length > 0
    ? await prisma.voiceCallback.groupBy({
        by: ['providerId'],
        where: { providerId: { in: assignedProviderIds }, createdAt: { gte: since30d } },
        _count: { _all: true },
      })
    : []
  const callbacksByProvider = new Map<string, number>(
    callbackGroups.map((g: any) => [g.providerId, g._count?._all ?? 0])
  )

  // Anomaly highlight threshold (calls/day average over the counters' lifetime
  // window). Visibility only — usage remains unlimited by decision.
  const alertPerDay = Number(process.env.VOICE_USAGE_ALERT_PER_DAY ?? 20)

  // Flatten voiceLineStatus onto the provider object for the UI, expose
  // inventory lifecycle fields plus masked identifier tails, usage counters and
  // the anomaly flag, and strip the full Twilio/Vapi identifiers from the
  // dashboard payload — the UI needs only recognisable tails.
  const flatNumbers = numbers.map((n) => {
    const { sid, vapiPhoneNumberId, accountSid, ...rest } = n as any
    const callbacks30d = n.assignedTo ? callbacksByProvider.get(n.assignedTo) ?? 0 : 0
    const usageAnomaly =
      !!n.answeredCalls && n.answeredCalls / 30 > alertPerDay
    return {
      ...rest,
      provider: n.provider
        ? {
            ...n.provider,
            voiceLineStatus: (n.assignedTo ? statusByProvider.get(n.assignedTo) : undefined) ?? 'NONE',
          }
        : null,
      provisioningStatus: n.provisioningStatus,
      provisioningError: n.provisioningError,
      purchasedAt: n.purchasedAt,
      lastVerifiedAt: n.lastVerifiedAt,
      isQuarantined: n.isQuarantined,
      hasTwilioSid: !!sid && !String(sid).startsWith('pending-'),
      sidTail: sid && !String(sid).startsWith('pending-') ? String(sid).slice(-6) : null,
      vapiIdTail: vapiPhoneNumberId ? String(vapiPhoneNumberId).slice(-6) : null,
      accountSidTail: accountSid ? String(accountSid).slice(-4) : null,
      answeredCalls: n.answeredCalls ?? 0,
      lastCallAt: n.lastCallAt ?? null,
      callbacks30d,
      usageAnomaly,
    }
  })

  return NextResponse.json({ stats, numbers: flatNumbers })
}

const addNumberSchema = z.object({
  sid: z.string().min(1, 'Twilio SID is required'),
  phoneNumber: z.string().min(1, 'Phone number is required'),
  friendlyName: z.string().optional(),
  areaCode: z.string().optional(),
  notes: z.string().optional(),
})

/**
 * POST /api/admin/voice-lines
 * Add a number to the pool (entered manually from Twilio console).
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const deny = await requirePermission(session, PERM.OPERATIONS_VOICE_LINES_MANAGE)
  if (deny) return deny

  const body = await req.json()
  const parsed = addNumberSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { sid, phoneNumber, friendlyName, areaCode, notes } = parsed.data

  // Check for duplicate
  const existing = await prisma.twilioPhoneNumber.findFirst({
    where: { OR: [{ sid }, { phoneNumber }] },
  })
  if (existing) {
    return NextResponse.json(
      { error: 'A number with this SID or phone number already exists in the pool.' },
      { status: 409 }
    )
  }

  const number = await prisma.twilioPhoneNumber.create({
    data: {
      sid,
      phoneNumber,
      friendlyName,
      areaCode,
      notes,
      status: 'AVAILABLE',
      // Console-purchased entry: lifecycle starts as PROVISIONED so the
      // assignment gate sees it as purchased and configured. Legacy MANUAL
      // rows remain assignable.
      provisioningStatus: 'PROVISIONED',
    },
  })

  return NextResponse.json({ number }, { status: 201 })
}
