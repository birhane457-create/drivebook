import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import { assignSpecificVoiceLine, releaseVoiceLine, suspendVoiceLine, reactivateVoiceLine } from '@/lib/services/voice-line-service'

export const dynamic = 'force-dynamic'

function requireAdmin(session: any) {
  if (!session?.user || !['ADMIN', 'SUPER_ADMIN'].includes(session!.user!.role)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return null
}

const actionSchema = z.object({
  action: z.enum(['assign', 'release', 'suspend', 'reactivate']),
  providerId: z.string().optional(), // required for assign
})

/**
 * PATCH /api/admin/voice-lines/:id
 * Perform an action on a specific number: assign | release | suspend | reactivate
 *
 * Auth: requireAdmin() — intentionally broader than AI_RECEPTIONIST_MANAGE.
 *
 * Policy rationale (confirmed Phase 1 review):
 *   This is a voice-line POOL management endpoint, not a subscription entitlement
 *   endpoint. Pool operations (assign, release, suspend, reactivate) are
 *   administrative overrides for exceptional cases — e.g. assigning a number to
 *   a legacy PRO instructor who existed before auto-assignment was introduced.
 *
 *   Normal provider eligibility (PRO+ subscription) is enforced by the
 *   subscription webhook (auto-assignment) and the AI Receptionist status display
 *   (which shows CONFIGURED_NO_LINE or NO_CONFIG if the number is assigned but the
 *   provider is not properly set up). Manual assignment does NOT grant or change
 *   subscription entitlements.
 *
 *   All manual pool operations are audit-logged with actor, provider, action and
 *   outcome. See writeAuditLogSafe() calls in the AI Receptionist routes.
 *
 * Do NOT change this to requirePermission(PERM.AI_RECEPTIONIST_MANAGE) without
 * first separating pool management from receptionist management in the UI and
 * permission model.
 */
 * assign:     assign this number to an instructor (providerId required)
 * release:    return to available pool (removes from instructor)
 * suspend:    keep assigned but mark SUSPENDED (calls fall to general line)
 * reactivate: un-suspend a suspended line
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

  const number = await prisma.twilioPhoneNumber.findUnique({ where: { id: numberId } })
  if (!number) return NextResponse.json({ error: 'Number not found' }, { status: 404 })

  try {
    switch (action) {
      case 'assign': {
        if (!providerId) {
          return NextResponse.json({ error: 'providerId is required for assign' }, { status: 400 })
        }
        
        // Use the service — all validation and concurrency safety handled there
        await assignSpecificVoiceLine(numberId, providerId, {
          adminUserId: session!.user.id,
        })
        break
      }

      case 'release': {
        if (!number.assignedTo) {
          return NextResponse.json({ error: 'Number is not assigned to anyone.' }, { status: 409 })
        }
        await releaseVoiceLine(number.assignedTo, { adminUserId: session!.user.id })
        break
      }

      case 'suspend': {
        if (!number.assignedTo) {
          return NextResponse.json({ error: 'Number is not assigned.' }, { status: 409 })
        }
        await suspendVoiceLine(number.assignedTo)
        break
      }

      case 'reactivate': {
        if (!number.assignedTo) {
          return NextResponse.json({ error: 'Number is not assigned.' }, { status: 409 })
        }
        await reactivateVoiceLine(number.assignedTo)
        break
      }
    }
  } catch (err: any) {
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
 * Remove a number from the pool entirely (only if AVAILABLE).
 * Does NOT cancel it in Twilio — admin must do that in the Twilio console.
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

  await prisma.twilioPhoneNumber.delete({ where: { id: params.id } })
  return NextResponse.json({ success: true })
}
