/**
 * Voice Line Assignment Service
 *
 * Manages the lifecycle of dedicated Twilio numbers for PRO+ providers.
 *
 * Source of truth: ProviderVoiceLine (industry-agnostic, all providers)
 * Mirror: DrivingProviderProfile.voiceLine / voiceLineSid / voiceLineStatus
 *         (driving-industry providers only, kept for driving dashboard backward compatibility)
 *
 * Functions:
 *   assignVoiceLine(providerId)         — auto-picks first AVAILABLE number
 *   assignSpecificVoiceLine(numberId)   — manual admin assignment of a specific number
 *   releaseVoiceLine(providerId)        — returns number to pool
 *   suspendVoiceLine(providerId)        — marks line SUSPENDED (number stays assigned)
 *   reactivateVoiceLine(providerId)     — returns SUSPENDED line to ACTIVE
 *   getPoolStats()                      — pool counts for admin dashboard
 *
 * Eligibility rules (enforced before any assignment):
 *   - Provider must be PRO, STUDIO or PREMIUM tier
 *   - Provider must have approvalStatus = 'APPROVED'
 *   - Provider must have a linked Business record (businessId not null)
 *   - Number must not be quarantined (isQuarantined = false)
 *
 * Concurrency: assignSpecificVoiceLine uses a SERIALIZABLE transaction with
 * withSerializableRetry (P2034 backoff). assignVoiceLine uses a simple $transaction.
 */

import { prisma } from '@/lib/prisma'
import { withSerializableRetry } from '@/lib/utils/transaction-retry'
import { importTwilioNumberIntoVapi, vapiConfigured } from '@/lib/services/vapi-service'

export const DEDICATED_LINE_TIERS = ['PRO', 'STUDIO', 'PREMIUM']

export function isDedicatedLineTier(tier: string): boolean {
  return DEDICATED_LINE_TIERS.includes(tier.toUpperCase())
}

// ── Canonical source of truth: ProviderVoiceLine ──────────────────────────────

async function getProviderVoiceLine(providerId: string) {
  return prisma.providerVoiceLine.findUnique({
    where: { providerId },
    select: { phoneNumber: true, voiceLineSid: true, voiceLineStatus: true, vapiPhoneNumberId: true },
  })
}

async function upsertProviderVoiceLine(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0] | typeof prisma,
  providerId: string,
  data: {
    phoneNumber?: string | null
    voiceLineSid?: string | null
    voiceLineStatus: string
    vapiPhoneNumberId?: string | null
    assignedAt?: Date | null
  }
) {
  return (tx as any).providerVoiceLine.upsert({
    where: { providerId },
    update: data,
    create: { providerId, ...data },
  })
}

// ── Driving mirror: DrivingProviderProfile ────────────────────────────────────
// Only called when the provider has industry = 'driving'.
// Keeps the driving dashboard in sync without making DrivingProviderProfile the master.

async function mirrorToDrivingProfile(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0] | typeof prisma,
  providerId: string,
  data: { voiceLine?: string | null; voiceLineSid?: string | null; voiceLineStatus?: string }
) {
  const profile = await (tx as any).drivingProviderProfile.findUnique({
    where: { providerId },
    select: { id: true },
  })
  if (!profile) return // No driving profile — this is a non-driving provider, skip mirror
  return (tx as any).drivingProviderProfile.update({
    where: { providerId },
    data,
  })
}

// ── Provider eligibility check ────────────────────────────────────────────────

async function assertProviderEligible(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0] | typeof prisma,
  providerId: string
): Promise<{ id: string; name: string; subscriptionTier: string | null }> {
  const provider = await (tx as any).provider.findUnique({
    where: { id: providerId },
    select: {
      id: true,
      name: true,
      subscriptionTier: true,
      approvalStatus: true,
      businessId: true,
    },
  })
  if (!provider) throw new Error('Provider not found')

  if (!isDedicatedLineTier(provider.subscriptionTier ?? '')) {
    throw new Error(
      `${provider.name} is on the ${provider.subscriptionTier} plan. ` +
      `A dedicated voice line requires PRO, STUDIO or PREMIUM.`
    )
  }

  if (provider.approvalStatus !== 'APPROVED') {
    throw new Error(
      `${provider.name} is not approved (status: ${provider.approvalStatus}). ` +
      `Approve the provider before assigning a voice line.`
    )
  }

  if (!provider.businessId) {
    throw new Error(
      `${provider.name} has no Business record. ` +
      `The provider must complete Business Setup before a voice line can be assigned.`
    )
  }

  return provider
}

// ── Pool-row eligibility (shared by both assignment paths) ─────────────────────

/**
 * A number may only be assigned when it is purchased, configured and eligible:
 *   - Not quarantined (checked here and again inside the assignment transaction).
 *   - Has a real Twilio SID (not a provisioning placeholder).
 *   - Provisioning lifecycle is not FAILED, RELEASED or still in progress.
 * MANUAL rows (numbers entered from the Twilio console) count as purchased;
 * PROVISIONED and VAPI_LINKED rows are API-purchased and fully configured.
 */
function assertNumberAssignable(row: {
  sid: string | null
  status: string
  provisioningStatus: string
  isQuarantined: boolean
}): void {
  if (row.isQuarantined) {
    throw new Error('Number is quarantined and cannot be assigned. Contact an administrator.')
  }
  if (!row.sid || row.sid.startsWith('pending-')) {
    throw new Error('Number has no purchased Twilio SID — provisioning has not completed.')
  }
  if (['FAILED', 'RELEASED', 'PROVISIONING'].includes(row.provisioningStatus)) {
    throw new Error(
      `Number is not assignable (provisioning status: ${row.provisioningStatus}). ` +
      `Only purchased, configured numbers can be assigned.`
    )
  }
}

/**
 * Best-effort Vapi link after a successful assignment. Runs outside the
 * assignment transaction — assignment never purchases or blocks on external
 * calls. Failures are recorded on the pool row so admins can see them; the
 * assignment itself stays intact and the route response is unaffected.
 */
async function linkNumberInVapiBestEffort(poolId: string): Promise<void> {
  try {
    if (!vapiConfigured()) return
    const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: poolId } })
    if (!row || row.vapiPhoneNumberId) return
    if (!row.sid || row.sid.startsWith('pending-')) return
    await importTwilioNumberIntoVapi(poolId)
  } catch (err: any) {
    // Record the linking failure without failing the assignment.
    try {
      await prisma.twilioPhoneNumber.update({
        where: { id: poolId },
        data: { provisioningError: String(err?.message ?? 'Vapi linking failed').slice(0, 500) },
      })
    } catch {
      /* pool row vanished — nothing further to record */
    }
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Auto-assign the first AVAILABLE number to a provider.
 * Used by the subscription webhook on PRO upgrade.
 */
export async function assignVoiceLine(
  providerId: string,
  options: { adminUserId?: string; areaCode?: string } = {}
): Promise<{ phoneNumber: string; sid: string; friendlyName: string | null }> {
  const provider = await assertProviderEligible(prisma, providerId)

  const existing = await getProviderVoiceLine(providerId)
  if (existing?.phoneNumber) {
    throw new Error(
      `Provider ${provider.name} already has a voice line: ${existing.phoneNumber}. Release it first.`
    )
  }

  const available = await prisma.twilioPhoneNumber.findFirst({
    where: {
      status: 'AVAILABLE',
      isQuarantined: false,
      ...(options.areaCode ? { areaCode: options.areaCode } : {}),
    },
    orderBy: { createdAt: 'asc' },
  })

  const number =
    available ??
    (options.areaCode
      ? await prisma.twilioPhoneNumber.findFirst({
          where: { status: 'AVAILABLE', isQuarantined: false },
          orderBy: { createdAt: 'asc' },
        })
      : null)

  if (!number) {
    throw new Error('No Twilio numbers available in the pool. Add more numbers via the admin panel.')
  }

  assertNumberAssignable(number)

  const now = new Date()

  await prisma.$transaction(async (tx) => {
    await tx.twilioPhoneNumber.update({
      where: { id: number.id },
      data: { status: 'ASSIGNED', assignedTo: providerId, assignedAt: now, assignedBy: options.adminUserId ?? null },
    })
    await upsertProviderVoiceLine(tx, providerId, {
      phoneNumber: number.phoneNumber,
      voiceLineSid: number.sid,
      voiceLineStatus: 'ACTIVE',
      assignedAt: now,
    })
    // Mirror to DrivingProviderProfile only if driving profile exists
    await mirrorToDrivingProfile(tx, providerId, {
      voiceLine: number.phoneNumber,
      voiceLineSid: number.sid,
      voiceLineStatus: 'ACTIVE',
    })
  })

  // Best-effort Vapi link — outside the assignment transaction.
  await linkNumberInVapiBestEffort(number.id)

  return { phoneNumber: number.phoneNumber, sid: number.sid, friendlyName: number.friendlyName }
}

/**
 * Assign a SPECIFIC voice line number to a provider (manual admin assignment).
 * Uses a SERIALIZABLE transaction with retry to prevent concurrent double-assignment.
 */
export async function assignSpecificVoiceLine(
  numberId: string,
  providerId: string,
  options: { adminUserId?: string } = {}
): Promise<{ phoneNumber: string; sid: string; friendlyName: string | null }> {
  const result = await withSerializableRetry(
    () => prisma.$transaction(
      async (tx) => {
        // Re-fetch number inside transaction to ensure it's still AVAILABLE
        const number = await tx.twilioPhoneNumber.findUnique({ where: { id: numberId } })
        if (!number) throw new Error('Number not found')
        if (number.status !== 'AVAILABLE') {
          throw new Error(`Number is ${number.status} — release it first before reassigning.`)
        }
        // Purchased/configured/eligible gate — reassessed inside the transaction.
        assertNumberAssignable(number)

        // Validate provider eligibility inside transaction
        const provider = await assertProviderEligible(tx, providerId)

        // Check for existing assignment inside transaction (prevents race)
        const existing = await (tx as any).providerVoiceLine.findUnique({
          where: { providerId },
          select: { phoneNumber: true },
        })
        if (existing?.phoneNumber) {
          throw new Error(
            `${provider.name} already has a voice line: ${existing.phoneNumber}. Release it first.`
          )
        }

        const now = new Date()

        await tx.twilioPhoneNumber.update({
          where: { id: numberId },
          data: { status: 'ASSIGNED', assignedTo: providerId, assignedAt: now, assignedBy: options.adminUserId ?? null },
        })

        await upsertProviderVoiceLine(tx, providerId, {
          phoneNumber: number.phoneNumber,
          voiceLineSid: number.sid,
          voiceLineStatus: 'ACTIVE',
          assignedAt: now,
        })

        // Mirror to DrivingProviderProfile only if driving profile exists
        await mirrorToDrivingProfile(tx, providerId, {
          voiceLine: number.phoneNumber,
          voiceLineSid: number.sid,
          voiceLineStatus: 'ACTIVE',
        })

        return { phoneNumber: number.phoneNumber, sid: number.sid, friendlyName: number.friendlyName }
      },
      { isolationLevel: 'Serializable' }
    ),
    { operationName: 'assign-specific-voice-line' }
  )

  // Best-effort Vapi link — outside the assignment transaction.
  await linkNumberInVapiBestEffort(numberId)

  return result
}

/**
 * Release a voice line back to the pool.
 */
export async function releaseVoiceLine(
  providerId: string,
  options: { adminUserId?: string } = {}
): Promise<void> {
  const existing = await getProviderVoiceLine(providerId)
  if (!existing?.phoneNumber) return  // Nothing to release

  const now = new Date()

  await prisma.$transaction(async (tx) => {
    await tx.twilioPhoneNumber.updateMany({
      where: { assignedTo: providerId },
      data: {
        status: 'AVAILABLE',
        assignedTo: null,
        assignedAt: null,
        releasedAt: now,
        releasedBy: options.adminUserId ?? null,
        // Release clears quarantine so the number is cleanly reusable;
        // admins must quarantine deliberately before any reuse instead.
        isQuarantined: false,
      },
    })
    await upsertProviderVoiceLine(tx, providerId, {
      phoneNumber: null,
      voiceLineSid: null,
      voiceLineStatus: 'NONE',
      assignedAt: null,
    })
    await mirrorToDrivingProfile(tx, providerId, {
      voiceLine: null,
      voiceLineSid: null,
      voiceLineStatus: 'NONE',
    })
  })
}

/**
 * Suspend a voice line. The number stays ASSIGNED in the pool — calls stop routing.
 */
export async function suspendVoiceLine(providerId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await upsertProviderVoiceLine(tx, providerId, { voiceLineStatus: 'SUSPENDED' })
    await mirrorToDrivingProfile(tx, providerId, { voiceLineStatus: 'SUSPENDED' })
  })
}

/**
 * Reactivate a suspended voice line.
 */
export async function reactivateVoiceLine(providerId: string): Promise<void> {
  const existing = await getProviderVoiceLine(providerId)
  if (!existing?.phoneNumber) throw new Error('No voice line to reactivate')
  await prisma.$transaction(async (tx) => {
    await upsertProviderVoiceLine(tx, providerId, { voiceLineStatus: 'ACTIVE' })
    await mirrorToDrivingProfile(tx, providerId, { voiceLineStatus: 'ACTIVE' })
  })
}

/**
 * Quarantine a pool number — held pending admin review; cannot be assigned and
 * assistant routing is declined. Retains any current assignment for audit.
 */
export async function quarantineVoiceNumber(
  poolId: string,
  options: { adminUserId?: string } = {}
): Promise<void> {
  const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: poolId } })
  if (!row) throw new Error('Number not found in inventory.')
  if (row.isQuarantined) throw new Error('Number is already quarantined.')

  await prisma.twilioPhoneNumber.update({
    where: { id: poolId },
    data: {
      isQuarantined: true,
      status: 'QUARANTINE',
      notes: options.adminUserId ? `quarantined by ${options.adminUserId}` : row.notes,
    },
  })
}

/**
 * Lift a quarantine. The number returns to AVAILABLE only when it is not
 * currently assigned — an assigned number resumes ASSIGNED status.
 */
export async function unquarantineVoiceNumber(
  poolId: string,
  options: { adminUserId?: string } = {}
): Promise<void> {
  const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: poolId } })
  if (!row) throw new Error('Number not found in inventory.')
  if (!row.isQuarantined) throw new Error('Number is not quarantined.')

  const assigned = !!row.assignedTo
  await prisma.twilioPhoneNumber.update({
    where: { id: poolId },
    data: {
      isQuarantined: false,
      status: assigned ? 'ASSIGNED' : 'AVAILABLE',
      notes: options.adminUserId ? `unquarantined by ${options.adminUserId}` : row.notes,
    },
  })
}

/**
 * Pool counts for the admin dashboard.
 */
export async function getPoolStats() {
  const [available, assigned, provisioning, failed, quarantine, total] = await Promise.all([
    prisma.twilioPhoneNumber.count({ where: { status: 'AVAILABLE' } }),
    prisma.twilioPhoneNumber.count({ where: { status: 'ASSIGNED' } }),
    prisma.twilioPhoneNumber.count({ where: { status: 'PROVISIONING' } }),
    prisma.twilioPhoneNumber.count({ where: { status: 'FAILED' } }),
    prisma.twilioPhoneNumber.count({ where: { isQuarantined: true } }),
    prisma.twilioPhoneNumber.count(),
  ])
  return { available, assigned, provisioning, failed, quarantine, total }
}
