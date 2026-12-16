/**
 * GET /api/admin/voice-lines/providers?q=
 *
 * Returns providers eligible to receive a dedicated voice line, replacing the
 * old free-text provider-id input in the admin UI with a searchable picker.
 *
 * Eligibility mirrors the assignment gates (voice-line-service):
 *   - PRO / STUDIO / PREMIUM subscription tier
 *   - APPROVED approval status
 *   - linked Business record present
 *
 * Permission: OPERATIONS_VOICE_LINES_VIEW — read-only provider lookup feeding
 * the assign flow; assignment itself is gated separately.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { requirePermission } from '@/lib/auth/requireRole'
import { PERM } from '@/lib/rbac/permissions'
import { prisma } from '@/lib/prisma'
import { DEDICATED_LINE_TIERS } from '@/lib/services/voice-line-service'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const deny = await requirePermission(session, PERM.OPERATIONS_VOICE_LINES_VIEW)
  if (deny) return deny

  // Parse from req.url directly — works under the test NextRequest stub.
  const url = new URL(req.url)
  const q = (url.searchParams.get('q') ?? '').trim()

  const providers = await prisma.provider.findMany({
    where: {
      subscriptionTier: { in: DEDICATED_LINE_TIERS },
      approvalStatus: 'APPROVED',
      businessId: { not: null },
      ...(q ? { name: { contains: q, mode: 'insensitive' as const } } : {}),
    },
    select: {
      id: true,
      name: true,
      subscriptionTier: true,
      business: { select: { name: true } },
      voiceLine: { select: { phoneNumber: true } },
    },
    orderBy: { name: 'asc' },
    take: 50,
  })

  return NextResponse.json({
    providers: providers.map((p) => ({
      id: p.id,
      name: p.name,
      subscriptionTier: p.subscriptionTier,
      businessName: p.business?.name ?? null,
      hasVoiceLine: !!p.voiceLine?.phoneNumber,
    })),
  })
}
