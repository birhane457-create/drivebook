/**
 * POST /api/admin/voice-lines/provision
 *
 * Purchases a selected Australian number into the shared DriveBook Twilio
 * subaccount and records it in the inventory pool.
 *
 * Permission: OPERATIONS_VOICE_LINES_PURCHASE.
 *
 * Behaviour:
 *   201 — number purchased; returns the inventory record (identifiers only).
 *   400 — invalid request or Twilio rejection; the failed provisioning row is
 *         retained with provisioningError visible in the inventory listing.
 *   503 — provisioning not configured in this environment.
 *
 * Duplicate/retry purchases are idempotent at the service layer — a repeat
 * call for an already-owned number returns the canonical inventory row.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { requirePermission } from '@/lib/auth/requireRole'
import { PERM } from '@/lib/rbac/permissions'
import { z } from 'zod'
import {
  provisionVoiceNumber,
  twilioProvisioningConfigured,
} from '@/lib/services/twilio-provisioning'
import { prisma } from '@/lib/prisma'
import { writeAuditLogSafe } from '@/lib/services/audit'

export const dynamic = 'force-dynamic'

const provisionSchema = z.object({
  phoneNumber: z.string().regex(/^\+61\d{9,12}$/, 'Australian E.164 number (+61…) is required'),
  friendlyName: z.string().max(80).optional(),
  areaCode: z.string().max(4).optional(),
})

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const deny = await requirePermission(session, PERM.OPERATIONS_VOICE_LINES_PURCHASE)
  if (deny) return deny

  const actorId = session?.user?.id ?? null

  if (!twilioProvisioningConfigured()) {
    return NextResponse.json(
      { error: 'Twilio provisioning is not configured on this environment.' },
      { status: 503 }
    )
  }

  const body = await req.json().catch(() => null)
  const parsed = provisionSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { phoneNumber, friendlyName, areaCode } = parsed.data

  try {
    const result = await provisionVoiceNumber({
      phoneNumber,
      friendlyName,
      areaCode,
      adminUserId: actorId ?? undefined,
    })

    await writeAuditLogSafe({
      action: 'PURCHASE_VOICE_LINE' as any,
      actorId: actorId ?? 'system',
      actorRole: 'ADMIN',
      targetType: 'voice_line',
      targetId: result.poolId,
      ipAddress: req.headers.get('x-forwarded-for') ?? req.headers.get('x-real-ip'),
      userAgent: req.headers.get('user-agent'),
      // Phone numbers and SIDs deliberately omitted from audit metadata.
      metadata: { outcome: 'purchased', provisioningStatus: 'PROVISIONED' },
      success: true,
    })

    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: result.poolId } })

    return NextResponse.json(
      {
        number: {
          id: row?.id ?? result.poolId,
          phoneNumber: row?.phoneNumber ?? result.phoneNumber,
          friendlyName: row?.friendlyName ?? friendlyName ?? null,
          status: row?.status ?? 'AVAILABLE',
          provisioningStatus: row?.provisioningStatus ?? 'PROVISIONED',
          purchasedAt: row?.purchasedAt ?? null,
        },
      },
      { status: 201 }
    )
  } catch (err: any) {
    // Failure rows persist with provisioningError — surfaced via the listing.
    return NextResponse.json(
      { error: err?.message ?? 'Provisioning failed' },
      { status: 400 }
    )
  }
}
