/**
 * GET /api/admin/instructors/[id]/ai-receptionist
 *
 * Returns the AI Receptionist status and configuration for a provider.
 * Read-only. No mutations.
 *
 * Permission: AI_RECEPTIONIST_VIEW
 *
 * The response includes a server-derived `receptionistStatus` so the UI
 * never calculates status from raw fields. Status precedence is defined in
 * lib/receptionist/status.ts.
 *
 * Important: `receptionistStatus === 'ACTIVE'` means the DB records look
 * operational. It does NOT confirm that Vapi/webhook is live. The UI must
 * display "Configured — operational health unverified" for ACTIVE status
 * unless a separate live health check is performed.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { requirePermission } from '@/lib/auth/requireRole'
import { PERM } from '@/lib/rbac/permissions'
import { deriveReceptionistStatus, type ReceptionistStatusInput } from '@/lib/receptionist/status'
import { isDedicatedLineTier } from '@/lib/services/voice-line-service'

export const dynamic = 'force-dynamic'

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions)
  const deny = await requirePermission(session, PERM.AI_RECEPTIONIST_VIEW)
  if (deny) return deny

  const providerId = params.id

  // ── 1. Provider exists check with error handling ───────────────────────────
  let provider
  try {
    provider = await prisma.provider.findUnique({
      where: { id: providerId },
      select: {
        id: true,
        name: true,
        subscriptionTier: true,
        approvalStatus: true,
        isActive: true,
        industry: true,
        businessId: true,
        // TwilioPhoneNumber assigned to this provider
        voiceLineRecord: {
          select: {
            id: true,
            phoneNumber: true,
            friendlyName: true,
            status: true,
            assignedAt: true,
            assignedBy: true,
          },
        },
        // Business and all receptionist-relevant sub-records
        business: {
          select: {
            id: true,
            name: true,
            templateSlug: true,
            isActive: true,
            paymentModel: true,
            aiConfig: {
              select: {
                greetingScript: true,
                faq: true,
                allowedActions: true,
                openingHours: true,
                personality: true,
                updatedAt: true,
              },
            },
            capabilities: {
              select: {
                aiReceptionist: true,
                voiceLine: true,
              },
            },
          },
        },
      },
    })
  } catch (dbError: any) {
    console.error(`[AI Receptionist GET] Database error fetching Provider ${providerId}:`, dbError)
    return NextResponse.json(
      { error: 'Database error fetching provider', code: 'DB_ERROR' },
      { status: 500 }
    )
  }

  if (!provider) {
    return NextResponse.json({ error: 'Provider not found' }, { status: 404 })
  }

  // ── 2. Driving profile — voice line fields live here ───────────────────────
  // Not every provider has a DrivingProviderProfile. Distinguish:
  // - Profile genuinely absent (null) → treat as no line
  // - Database query failure → return 500
  let drivingProfile: { voiceLine: string | null; voiceLineStatus: string; voiceLineSid: string | null } | null = null
  try {
    drivingProfile = await (prisma as any).drivingProviderProfile.findUnique({
      where: { providerId },
      select: {
        voiceLine: true,
        voiceLineStatus: true,
        voiceLineSid: true,
      },
    })
  } catch (dbError: any) {
    console.error(`[AI Receptionist GET] Database error fetching DrivingProviderProfile for provider ${providerId}:`, dbError)
    return NextResponse.json(
      { error: 'Database error fetching provider profile', code: 'DB_ERROR' },
      { status: 500 }
    )
  }

  // ── 3. Derive status (pure, no DB calls) ───────────────────────────────────
  const statusInput: ReceptionistStatusInput = {
    industry: provider.industry ?? null,
    voiceLineStatus: drivingProfile?.voiceLineStatus ?? null,
    voiceLine: drivingProfile?.voiceLine ?? null,
    businessIsActive: provider.business?.isActive ?? null,
    hasAIConfig: !!provider.business?.aiConfig,
    capabilityAIReceptionist: provider.business?.capabilities?.aiReceptionist ?? null,
    capabilityVoiceLine: provider.business?.capabilities?.voiceLine ?? null,
  }
  const receptionistStatus = deriveReceptionistStatus(statusInput)

  // ── 4. Build response — never include sensitive credential values ──────────
  return NextResponse.json({
    providerId,
    providerName: provider.name,
    subscriptionTier: provider.subscriptionTier,
    eligibleForLine: isDedicatedLineTier(provider.subscriptionTier ?? ''),

    // Derived operational status
    receptionistStatus,

    // Voice line (from TwilioPhoneNumber pool record)
    assignedNumber: provider.voiceLineRecord
      ? {
          id: provider.voiceLineRecord.id,
          phoneNumber: provider.voiceLineRecord.phoneNumber,
          friendlyName: provider.voiceLineRecord.friendlyName,
          poolStatus: provider.voiceLineRecord.status,
          assignedAt: provider.voiceLineRecord.assignedAt,
        }
      : null,

    // Voice line profile (from DrivingProviderProfile)
    voiceLine: drivingProfile?.voiceLine ?? null,
    voiceLineStatus: drivingProfile?.voiceLineStatus ?? 'NONE',
    // voiceLineSid intentionally omitted — Twilio credential, not needed in UI

    // Business
    business: provider.business
      ? {
          id: provider.business.id,
          name: provider.business.name,
          templateSlug: provider.business.templateSlug,
          isActive: provider.business.isActive,
          paymentModel: provider.business.paymentModel,
        }
      : null,

    // AI configuration — omit greeting/faq content to avoid logging sensitive data;
    // presence flags and metadata only.
    aiConfig: provider.business?.aiConfig
      ? {
          hasGreetingScript: !!provider.business.aiConfig.greetingScript,
          greetingScriptPreview: provider.business.aiConfig.greetingScript
            ? provider.business.aiConfig.greetingScript.slice(0, 120) + (provider.business.aiConfig.greetingScript.length > 120 ? '…' : '')
            : null,
          faqCount: Array.isArray(provider.business.aiConfig.faq)
            ? (provider.business.aiConfig.faq as unknown[]).length
            : 0,
          allowedActions: provider.business.aiConfig.allowedActions,
          openingHours: provider.business.aiConfig.openingHours,
          personality: provider.business.aiConfig.personality,
          lastUpdated: provider.business.aiConfig.updatedAt,
        }
      : null,

    // Capabilities — missing row treated as all-false (enforced in status derivation)
    capabilities: provider.business?.capabilities
      ? {
          aiReceptionist: provider.business.capabilities.aiReceptionist,
          voiceLine: provider.business.capabilities.voiceLine,
        }
      : null,
  })
}
