/**
 * POST /api/admin/voice-lines/:id/verify
 *
 * Runs operational routing verification for one inventory number:
 *   1. Ensures the number is linked in Vapi (imports it when the Vapi
 *      phone-number ID is missing), so verification covers the full chain.
 *   2. Verifies the Twilio voice webhook matches VOICE_WEBHOOK_URL.
 *   3. Verifies the Vapi number's assistant-request URL still targets
 *      DriveBook's assistant-resolution endpoint.
 *
 * Permission: OPERATIONS_VOICE_LINES_VERIFY.
 *
 * Response semantics — important:
 *   ok: true means the CONFIGURED ROUTING CHAIN matches expectations at
 *   verification time (Twilio webhook URL and Vapi assistant-request URL).
 *   It is NOT proof that a live call will succeed, and NOT proof that a
 *   provider's assistant is operationally healthy. The response carries an
 *   explicit disclaimer so the admin UI never presents verification as live
 *   operational health.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { requirePermission } from '@/lib/auth/requireRole'
import { PERM } from '@/lib/rbac/permissions'
import { prisma } from '@/lib/prisma'
import { verifyNumberWebhook } from '@/lib/services/twilio-provisioning'
import { importTwilioNumberIntoVapi, verifyVapiRouting, vapiConfigured } from '@/lib/services/vapi-service'
import { writeAuditLogSafe } from '@/lib/services/audit'

export const dynamic = 'force-dynamic'

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions)
  const deny = await requirePermission(session, PERM.OPERATIONS_VOICE_LINES_VERIFY)
  if (deny) return deny

  const actorId = session?.user?.id ?? 'system'
  const poolId = params.id

  const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: poolId } })
  if (!row) return NextResponse.json({ error: 'Number not found' }, { status: 404 })

  const results: {
    twilioWebhookOk: boolean | null
    vapiRoutingOk: boolean | null
    vapiImported: boolean
    errors: string[]
  } = {
    twilioWebhookOk: null,
    vapiRoutingOk: null,
    vapiImported: false,
    errors: [],
  }

  // ── 1. Ensure Vapi linkage before verifying routing ──────────────────────
  let vapiId = row.vapiPhoneNumberId
  if (vapiConfigured() && (!vapiId || row.provisioningStatus !== 'VAPI_LINKED')) {
    try {
      const imported = await importTwilioNumberIntoVapi(poolId)
      vapiId = imported.vapiPhoneNumberId
      results.vapiImported = true
    } catch (err: any) {
      results.errors.push(String(err?.message ?? 'Vapi import failed').slice(0, 200))
    }
  }

  // ── 2. Twilio voice-webhook verification ───────────────────────────────────
  try {
    const twilioCheck = await verifyNumberWebhook(poolId)
    results.twilioWebhookOk = twilioCheck.ok
    if (!twilioCheck.ok) results.errors.push('Twilio voice webhook mismatch')
  } catch (err: any) {
    results.errors.push(String(err?.message ?? 'Twilio verification failed').slice(0, 200))
  }

  // ── 3. Vapi assistant-request routing verification ────────────────────────
  if (vapiId) {
    try {
      const vapiCheck = await verifyVapiRouting(poolId)
      results.vapiRoutingOk = vapiCheck.ok
      if (!vapiCheck.ok) results.errors.push('Vapi assistant-request URL mismatch')
    } catch (err: any) {
      results.errors.push(String(err?.message ?? 'Vapi verification failed').slice(0, 200))
    }
  } else if (!results.errors.length) {
    results.errors.push('Vapi integration not configured — routing could not be verified')
  }

  const ok =
    results.twilioWebhookOk === true &&
    (results.vapiRoutingOk === true || results.vapiRoutingOk === null)

  // ── 4. Record the verification outcome ────────────────────────────────────
  await writeAuditLogSafe({
    action: 'VERIFY_VOICE_LINE_ROUTING' as any,
    actorId,
    actorRole: 'ADMIN',
    targetType: 'voice_line',
    targetId: poolId,
    ipAddress: req.headers.get('x-forwarded-for') ?? req.headers.get('x-real-ip'),
    userAgent: req.headers.get('user-agent'),
    // Phone numbers and SIDs deliberately omitted from audit metadata.
    metadata: {
      outcome: ok ? 'verified' : 'failed',
      twilioWebhookOk: results.twilioWebhookOk,
      vapiRoutingOk: results.vapiRoutingOk,
      vapiImported: results.vapiImported,
    },
    success: ok,
  })

  return NextResponse.json({
    ok,
    ...results,
    lastVerifiedAt: ok ? new Date().toISOString() : null,
    // Explicit disclaimer — verification is configuration-level only.
    disclaimer:
      'Verification confirms configured routing endpoints only. It is not proof that a live call will connect or that the provider assistant is operationally healthy.',
  })
}
