import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import {
  assignSpecificVoiceLine,
  releaseVoiceLine,
  suspendVoiceLine,
  reactivateVoiceLine,
  quarantineVoiceNumber,
  unquarantineVoiceNumber,
} from '@/lib/services/voice-line-service'
import { writeAuditLogSafe } from '@/lib/services/audit'

export const dynamic = 'force-dynamic'

function requireAdmin(session: any) {
  if (!session?.user || !['ADMIN', 'SUPER_ADMIN'].includes(session!.user!.role)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return null
}

const actionSchema = z.object({
  action: z.enum(['assign', 'release', 'suspend', 'reactivate', 'quarantine', 'unquarantine']),
  providerId: z.string().optional(), // required for assign
})

/**
 * PATCH /api/admin/voice-lines/:id
 * Perform an action on a specific pool number:
 *   assign | release | suspend | reactivate | quarantine | unquarantine
 *
 * Actions:
 *   assign:        assign this number to an instructor (providerId required)
 *   release:       return to available pool (removes from instructor)
 *   suspend:       keep assigned but mark SUSPENDED (assistant routing declines)
 *   reactivate:    un-suspend a suspended line
 *   quarantine:    hold the number pending admin review; assignment and live
 *                  routing are both declined until unquarantined
 *   unquarantine:  lift the hold; returns to AVAILABLE (or ASSIGNED if assigned)
 *
 * Eligibility: assignment only accepts purchased, configured, non-quarantined
 * numbers and eligible providers — enforced inside the assignment transaction
 * (voice-line-service). No purchase or external API call happens inside that
 * transaction; Vapi linking runs best-effort after commit.
 *
 * Auth: requireAdmin() — intentionally broader than AI_RECEPTIONIST_MANAGE.
 *
 * Policy rationale (confirmed Phase 1 review):
 *   This is a voice-line POOL management endpoint, not a subscription
 *   entitlement endpoint. Pool operations are administrative overrides for
 *   exceptional cases — e.g. assigning a number to a legacy PRO instructor who
 *   existed before auto-assignment was introduced.
 *
 *   Normal provider eligibility (PRO+ subscription) is enforced by the
 *   subscription webhook (auto-assignment) and the AI Receptionist status
 *   display. Manual assignment does NOT grant or change subscription
 *   entitlements.
 *
 *   Every action — success or failure — is audit-logged with actor, pool
 *   number id, provider association and outcome. Phone numbers, SIDs and any
 *   credential material are excluded from audit metadata.
 *
 * Do NOT change this to requirePermission(PERM.AI_RECEPTIONIST_MANAGE) without
 * first separating pool management from receptionist management in the UI and
 * permission model.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions)
  const authError = requireAdmin(session)
  if (authError) return authError

  const body = await req.json()
  const parsed = actionSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { action, providerId } = parsed.data
  const numberId = params.id
  const actorId = session!.user!.id!

  const number = await prisma.twilioPhoneNumber.findUnique({ where: { id: numberId } })
  if (!number) return NextResponse.json({ error: 'Number not found' }, { status: 404 })

  const auditBase = {
    actorId,
    actorRole: 'ADMIN',
    targetType: 'voice_line',
    targetId: numberId,
    ipAddress: req.headers.get('x-forwarded-for') ?? req.headers.get('x-real-ip'),
    userAgent: req.headers.get('user-agent'),
    // Phone numbers and SIDs deliberately omitted from audit metadata.
  }

  try {
    switch (action) {
      case 'assign': {
        if (!providerId) {
          return NextResponse.json({ error: 'providerId is required for assign' }, { status: 400 })
        }

        // Use the service — all validation and concurrency safety handled there
        await assignSpecificVoiceLine(numberId, providerId, { adminUserId: actorId })

        await writeAuditLogSafe({
          ...auditBase,
          action: 'ASSIGN_VOICE_LINE' as any,
          metadata: { providerId, outcome: 'assigned' },
          success: true,
        })
        break
      }

      case 'release': {
        if (!number.assignedTo) {
          return NextResponse.json({ error: 'Number is not assigned to anyone.' }, { status: 409 })
        }
        await releaseVoiceLine(number.assignedTo, { adminUserId: actorId })

        await writeAuditLogSafe({
          ...auditBase,
          action: 'RELEASE_VOICE_LINE' as any,
          metadata: { providerId: number.assignedTo, outcome: 'released' },
          success: true,
        })
        break
      }

      case 'suspend': {
        if (!number.assignedTo) {
          return NextResponse.json({ error: 'Number is not assigned.' }, { status: 409 })
        }
        await suspendVoiceLine(number.assignedTo)

        await writeAuditLogSafe({
          ...auditBase,
          action: 'SUSPEND_VOICE_LINE' as any,
          metadata: { providerId: number.assignedTo, outcome: 'suspended' },
          success: true,
        })
        break
      }

      case 'reactivate': {
        if (!number.assignedTo) {
          return NextResponse.json({ error: 'Number is not assigned.' }, { status: 409 })
        }
        await reactivateVoiceLine(number.assignedTo)

        await writeAuditLogSafe({
          ...auditBase,
          action: 'REACTIVATE_VOICE_LINE' as any,
          metadata: { providerId: number.assignedTo, outcome: 'reactivated' },
          success: true,
        })
        break
      }

      case 'quarantine': {
        await quarantineVoiceNumber(numberId, { adminUserId: actorId })

        await writeAuditLogSafe({
          ...auditBase,
          action: 'QUARANTINE_VOICE_LINE' as any,
          metadata: { providerId: number.assignedTo ?? null, outcome: 'quarantined' },
          success: true,
        })
        break
      }

      case 'unquarantine': {
        await unquarantineVoiceNumber(numberId, { adminUserId: actorId })

        await writeAuditLogSafe({
          ...auditBase,
          action: 'UNQUARANTINE_VOICE_LINE' as any,
          metadata: { providerId: number.assignedTo ?? null, outcome: 'unquarantined' },
          success: true,
        })
        break
      }
    }
  } catch (err: any) {
    // Record the failed override attempt — manual overrides are auditable
    // in both directions.
    await writeAuditLogSafe({
      ...auditBase,
      action: `${String(action).toUpperCase()}_VOICE_LINE` as any,
      metadata: {
        providerId: providerId ?? number.assignedTo ?? null,
        outcome: 'failed',
        reason: String(err?.message ?? '').slice(0, 200),
      },
      success: false,
    })
    return NextResponse.json({ error: err.message }, { status: 400 })
  }

  // Return updated number
  const updated = await prisma.twilioPhoneNumber.findUnique({
    where: { id: numberId },
    include: {
      provider: { select: { id: true, name: true, subscriptionTier: true } },
    },
  })

  return NextResponse.json({ number: updated })
}

/**
 * DELETE /api/admin/voice-lines/:id
 * Remove a number record from the pool entirely (only if AVAILABLE and not
 * quarantined). Does NOT cancel it in Twilio — admin must do that in the
 * Twilio console (or via the provisioning service's release flow).
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions)
  const authError = requireAdmin(session)
  if (authError) return authError

  const number = await prisma.twilioPhoneNumber.findUnique({ where: { id: params.id } })
  if (!number) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  if (number.status === 'ASSIGNED') {
    return NextResponse.json(
      { error: 'Cannot delete an assigned number. Release it first.' },
      { status: 409 }
    )
  }
  if (number.isQuarantined) {
    return NextResponse.json(
      { error: 'Cannot delete a quarantined number. Unquarantine it first.' },
      { status: 409 }
    )
  }

  await prisma.twilioPhoneNumber.delete({ where: { id: params.id } })
  return NextResponse.json({ success: true })
}
