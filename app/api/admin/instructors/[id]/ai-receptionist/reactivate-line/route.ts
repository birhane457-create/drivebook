/**
 * POST /api/admin/instructors/[id]/ai-receptionist/reactivate-line
 *
 * Reactivates a suspended voice line. Does NOT automatically activate
 * a receptionist — it only restores a previously-suspended line.
 *
 * Permission: AI_RECEPTIONIST_MANAGE
 *
 * Preconditions (all must pass):
 * 1. Provider has a DrivingProviderProfile with an assigned voiceLine.
 * 2. voiceLineStatus is SUSPENDED (not NONE, not ACTIVE).
 * 3. Provider's linked Business is active (isActive: true).
 *    Reactivating a line for an inactive business would create a misleading
 *    ACTIVE status while calls could not actually be handled.
 * 4. BusinessAIConfig exists — reactivation without config would create a
 *    live line with no instructions for the AI to follow.
 *
 * Audit: logs actor, provider, action and outcome. Does NOT log phone number,
 * greeting scripts, FAQs or sensitive configuration content.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { requirePermission } from '@/lib/auth/requireRole'
import { PERM } from '@/lib/rbac/permissions'
import { reactivateVoiceLine } from '@/lib/services/voice-line-service'
import { writeAuditLogSafe } from '@/lib/services/audit'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions)
  const deny = await requirePermission(session, PERM.AI_RECEPTIONIST_MANAGE)
  if (deny) return deny

  const providerId = params.id
  const actorId = session!.user!.id!

  // ── Verify provider and business eligibility with error handling ───────────
  let provider
  try {
    provider = await prisma.provider.findUnique({
      where: { id: providerId },
      select: {
        id: true,
        name: true,
        business: {
          select: {
            isActive: true,
            aiConfig: { select: { id: true } },
          },
        },
      },
    })
  } catch (dbError: any) {
    console.error(`[Reactivate Voice Line] Database error fetching Provider ${providerId}:`, dbError)
    return NextResponse.json(
      { error: 'Database error fetching provider', code: 'DB_ERROR' },
      { status: 500 }
    )
  }

  if (!provider) {
    return NextResponse.json({ error: 'Provider not found' }, { status: 404 })
  }

  // Precondition 3: business must be active
  if (!provider.business) {
    return NextResponse.json(
      { error: 'Provider has no linked Business. Cannot reactivate without a business.' },
      { status: 400 }
    )
  }

  if (!provider.business.isActive) {
    return NextResponse.json(
      { error: 'Business is inactive. Reactivate the business before reactivating the voice line.' },
      { status: 400 }
    )
  }

  // Precondition 4: AI config must exist
  if (!provider.business.aiConfig) {
    return NextResponse.json(
      { error: 'No AI configuration found. Provider must complete Business Setup before the line can be reactivated.' },
      { status: 400 }
    )
  }

  // ── Check DrivingProviderProfile ──────────────────────────────────────────
  // Not every provider has a DrivingProviderProfile. Distinguish:
  // - Profile genuinely absent → return 400 (no line to reactivate)
  // - Database query failure → return 500
  let drivingProfile: { voiceLine: string | null; voiceLineStatus: string } | null = null
  try {
    drivingProfile = await (prisma as any).drivingProviderProfile.findUnique({
      where: { providerId },
      select: { voiceLine: true, voiceLineStatus: true },
    })
  } catch (dbError: any) {
    console.error(`[Reactivate Voice Line] Database error fetching DrivingProviderProfile for provider ${providerId}:`, dbError)
    return NextResponse.json(
      { error: 'Database error fetching provider profile', code: 'DB_ERROR' },
      { status: 500 }
    )
  }

  // Precondition 1: must have an assigned line
  if (!drivingProfile?.voiceLine) {
    return NextResponse.json(
      { error: 'Provider has no assigned voice line. Assign a number from Voice Lines first.' },
      { status: 400 }
    )
  }

  // Precondition 2: must be currently suspended
  if (drivingProfile.voiceLineStatus === 'ACTIVE') {
    return NextResponse.json(
      { error: 'Voice line is already active.' },
      { status: 409 }
    )
  }

  if (drivingProfile.voiceLineStatus !== 'SUSPENDED') {
    return NextResponse.json(
      { error: `Cannot reactivate a line with status: ${drivingProfile.voiceLineStatus}` },
      { status: 400 }
    )
  }

  // ── Reactivate ─────────────────────────────────────────────────────────────
  await reactivateVoiceLine(providerId)

  // ── Audit — no sensitive credential values ────────────────────────────────
  await writeAuditLogSafe({
    action: 'REACTIVATE_VOICE_LINE' as any,
    actorId,
    actorRole: 'ADMIN',
    targetType: 'provider',
    targetId: providerId,
    ipAddress: req.headers.get('x-forwarded-for') ?? req.headers.get('x-real-ip'),
    userAgent: req.headers.get('user-agent'),
    metadata: {
      providerName: provider.name,
      previousStatus: drivingProfile.voiceLineStatus,
      newStatus: 'ACTIVE',
      // phoneNumber intentionally omitted from audit log
    },
    success: true,
  })

  return NextResponse.json({
    success: true,
    providerId,
    voiceLineStatus: 'ACTIVE',
  })
}
