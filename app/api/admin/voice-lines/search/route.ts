/**
 * GET /api/admin/voice-lines/search
 *
 * Lists purchasable Australian voice-capable numbers on the shared DriveBook
 * Twilio subaccount, for the admin purchase flow.
 *
 * Permission: OPERATIONS_VOICE_LINES_PURCHASE — searching is part of the
 * purchase capability and is intentionally not available to view-only staff.
 *
 * Credentials never cross this boundary: the response contains only E.164
 * numbers, friendly names and locality metadata.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { requirePermission } from '@/lib/auth/requireRole'
import { PERM } from '@/lib/rbac/permissions'
import { searchAvailableAuNumbers, twilioProvisioningConfigured } from '@/lib/services/twilio-provisioning'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const deny = await requirePermission(session, PERM.OPERATIONS_VOICE_LINES_PURCHASE)
  if (deny) return deny

  if (!twilioProvisioningConfigured()) {
    return NextResponse.json(
      { error: 'Twilio provisioning is not configured on this environment.' },
      { status: 503 }
    )
  }

  // Parse from req.url directly — works under the test NextRequest stub where
  // nextUrl mutation is unsupported.
  const url = new URL(req.url)
  const areaCode = url.searchParams.get('areaCode') ?? undefined

  try {
    const numbers = await searchAvailableAuNumbers({ areaCode: areaCode || undefined })
    return NextResponse.json({ numbers })
  } catch (err: any) {
    // Service errors are already credential-sanitized.
    return NextResponse.json({ error: err?.message ?? 'Twilio search failed' }, { status: 502 })
  }
}
