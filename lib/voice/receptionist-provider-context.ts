/**
 * Server-only telephone identity and eligibility resolver.
 *
 * Never create this context from a provider ID, caller identity, transcript, or
 * AI-generated tool argument. The inbound number is taken from Vapi's server
 * event metadata after Railway authenticates the webhook.
 */
import { prisma } from '@/lib/prisma'
import { requireActiveSubscription } from '@/lib/middleware/subscriptionValidation'
import { isDedicatedLineTier } from '@/lib/services/voice-line-service'
import {
  resolveReceptionistBusinessContext,
} from '@/lib/voice/receptionist-business-context'
import type {
  ReceptionistBusinessAction,
  ResolvedReceptionistBusinessContext,
} from '@/lib/voice/receptionist-business-context-data'

const E164_PHONE = /^\+[1-9][0-9]{7,14}$/
export type ReceptionistAction = ReceptionistBusinessAction

const providerContextBrand: unique symbol = Symbol('ReceptionistProviderContext')

/**
 * Trusted provider context resolved only on the server from an assigned phone
 * line and current account/business entitlements.
 */
export type ReceptionistProviderContext = Readonly<{
  readonly [providerContextBrand]: true
  channel: 'phone'
  inboundNumber: string
  providerId: string
  providerUserId: string
  providerName: string
  businessId: string
  businessName: string
  businessContext: ResolvedReceptionistBusinessContext['receptionistContext']
  allowedActions: readonly ReceptionistAction[]
}>

/**
 * Phone-line eligibility is deliberately explicit. The platform's documented
 * SaaS + direct-payment model is subscription-exempt; all other business
 * models require an active subscription or a trial with a recorded future end.
 */
export function isPhoneSubscriptionEligible(
  provider: {
    businessModel?: string | null
    paymentMode?: string | null
    subscriptionStatus?: string | null
    trialEndsAt?: Date | null
  },
  now = new Date(),
): boolean {
  if (provider.businessModel === 'SAAS' && provider.paymentMode === 'DIRECT') return true
  if (provider.subscriptionStatus === 'ACTIVE') return true
  return provider.subscriptionStatus === 'TRIAL' &&
    provider.trialEndsAt instanceof Date &&
    provider.trialEndsAt.getTime() > now.getTime()
}

/**
 * Resolve the provider only from the canonical inbound E.164 line.
 * Returns null for unknown, unassigned, suspended, inactive, or ineligible lines.
 * Database errors propagate so the caller can fail closed with a 503.
 */
export async function resolvePhoneReceptionistProviderContext(
  inboundNumber: string,
  db: any = prisma,
): Promise<ReceptionistProviderContext | null> {
  if (!E164_PHONE.test(inboundNumber)) return null

  const assignedLine = await db.twilioPhoneNumber.findUnique({
    where: { phoneNumber: inboundNumber },
    select: {
      phoneNumber: true,
      status: true,
      assignedTo: true,
      provider: {
        select: {
          id: true,
          userId: true,
          name: true,
          isActive: true,
          approvalStatus: true,
          subscriptionTier: true,
          subscriptionStatus: true,
          trialEndsAt: true,
          businessModel: true,
          paymentMode: true,
        },
      },
    },
  })

  const provider = assignedLine?.provider
  if (
    !assignedLine ||
    assignedLine.status !== 'ASSIGNED' ||
    !provider ||
    !assignedLine.assignedTo ||
    assignedLine.assignedTo !== provider.id ||
    !provider.userId ||
    provider.isActive !== true ||
    provider.approvalStatus !== 'APPROVED' ||
    !isDedicatedLineTier(provider.subscriptionTier) ||
    !isPhoneSubscriptionEligible(provider)
  ) {
    return null
  }

  const [profile, subscription] = await Promise.all([
    db.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
      select: { voiceLine: true, voiceLineStatus: true },
    }),
    requireActiveSubscription(provider.userId, db),
  ])

  if (
    !profile ||
    profile.voiceLine !== inboundNumber ||
    profile.voiceLineStatus !== 'ACTIVE' ||
    !subscription.valid
  ) {
    return null
  }

  const business = await resolveReceptionistBusinessContext(provider.id, db)
  if (
    !business ||
    business.templateSlug !== 'driving' ||
    !business.voiceLineEnabled
  ) {
    return null
  }

  const allowedActions = business.receptionistContext.allowedActions

  return {
    [providerContextBrand]: true,
    channel: 'phone',
    inboundNumber,
    providerId: provider.id,
    providerUserId: provider.userId,
    providerName: provider.name,
    businessId: business.businessId,
    businessName: business.receptionistContext.businessName,
    businessContext: business.receptionistContext,
    allowedActions,
  } as ReceptionistProviderContext
}
