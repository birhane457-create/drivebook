/**
 * POST /api/admin/instructors/[id]/ai-receptionist/suspend-line
 *
 * Suspends the provider's voice line so incoming calls fall to the general
 * DriveBook line. The TwilioPhoneNumber record stays ASSIGNED — the number
 * is not returned to the pool.
 *
 * Permission: AI_RECEPTIONIST_MANAGE
 *
 * Preconditions:
 * - Provider must have a DrivingProviderProfile with an assigned voiceLine.
 * - voiceLineStatus must be ACTIVE (suspending an already-suspended line is a no-op error).
 *
 * Audit: logs actor, provider, action and outcome. Does NOT log phone number,
 * greeting scripts, FAQs or any sensitive configuration content.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { requirePermission } from '@/lib/auth/requireRole'
import { PERM } from '@/lib/rbac/permissions'
import { suspendVoiceLine } from '@/lib/services/voice-line-service'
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

  // ── Verify provider exists with error handling ─────────────────────────────
  let provider
  try {
    provider = await prisma.provider.findUnique({
      where: { id: providerId },
      select: { id: true, name: true },
    })
  } catch (dbError: any) {
    console.error(`[Suspend Voice Line] Database error fetching Provider ${providerId}:`, dbError)
    return NextResponse.json(
      { error: 'Database error fetching provider', code: 'DB_ERROR' },
      { status: 500 }
    )
  }
  
  if (!provider) {
    return NextResponse.json({ error: 'Provider not found' }, { status: 404 })
  }

  // ── Check DrivingProviderProfile ──────────────────────────────────────────
  // Not every provider has a DrivingProviderProfile. Distinguish:
  // - Profile genuinely absent → return 400 (no line to suspend)
  // - Database query failure → return 500
  let drivingProfile: { voiceLine: string | null; voiceLineStatus: string } | null = null
  try {
    drivingProfile = await (prisma as any).drivingProviderProfile.findUnique({
      where: { providerId },
      select: { voiceLine: true, voiceLineStatus: true },
    })
  } catch (dbError: any) {
    console.error(`[Suspend Voice Line] Database error fetching DrivingProviderProfile for provider ${providerId}:`, dbError)
    return NextResponse.json(
      { error: 'Database error fetching provider profile', code: 'DB_ERROR' },
      { status: 500 }
    )
  }

  if (!drivingProfile?.voiceLine) {
    return NextResponse.json(
      { error: 'Provider has no assigned voice line to suspend.' },
      { status: 400 }
    )
  }

  if (drivingProfile.voiceLineStatus === 'SUSPENDED') {
    return NextResponse.json(
      { error: 'Voice line is already suspended.' },
      { status: 409 }
    )
  }

  if (drivingProfile.voiceLineStatus !== 'ACTIVE') {
    return NextResponse.json(
      { error: `Cannot suspend a line with status: ${drivingProfile.voiceLineStatus}` },
      { status: 400 }
    )
  }

  // ── Suspend ────────────────────────────────────────────────────────────────
  await suspendVoiceLine(providerId)

  // ── Audit — no sensitive credential values ────────────────────────────────
  await writeAuditLogSafe({
    action: 'SUSPEND_VOICE_LINE' as any,
    actorId,
    actorRole: 'ADMIN',
    targetType: 'provider',
    targetId: providerId,
    ipAddress: req.headers.get('x-forwarded-for') ?? req.headers.get('x-real-ip'),
    userAgent: req.headers.get('user-agent'),
    metadata: {
      providerName: provider.name,
      // previousStatus recorded so audit trail is self-contained
      previousStatus: drivingProfile.voiceLineStatus,
      newStatus: 'SUSPENDED',
      // phoneNumber intentionally omitted from audit log
    },
    success: true,
  })

  return NextResponse.json({
    success: true,
    providerId,
    voiceLineStatus: 'SUSPENDED',
  })
}
