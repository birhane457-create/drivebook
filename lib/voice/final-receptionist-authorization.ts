import { prisma } from '@/lib/prisma'
import { resolveBusinessId } from '@/lib/branding/resolution'
import { requireActiveSubscription } from '@/lib/middleware/subscriptionValidation'
import { resolvePhoneReceptionistProviderContext, type ReceptionistAction } from '@/lib/voice/receptionist-provider-context'

export type BrowserReceptionistIdentity = Readonly<{ providerId: string; userId: string }>
type AuthorizationDatabase = any

const browserIdentity = Symbol.for('drivebook.browser-receptionist-identity')

export type FinalProviderAuthorization =
  | { ok: true; providerId: string | null }
  | { ok: false; status: 401 | 403 | 503; error: string }

/** Attach only identity resolved from the authenticated provider session. */
export function attachBrowserReceptionistIdentity<T extends Request>(
  request: T,
  identity: BrowserReceptionistIdentity,
): T {
  if (!identity.providerId || !identity.userId) {
    throw new Error('A session-derived provider identity is required.')
  }
  Object.defineProperty(request, browserIdentity, {
    value: Object.freeze({ ...identity }),
    configurable: false,
  })
  return request
}

/** Recheck the browser session's provider relationship and current entitlement. */
export async function authorizeBrowserReceptionistIdentity(
  identity: BrowserReceptionistIdentity,
  action: ReceptionistAction,
  db: AuthorizationDatabase = prisma,
): Promise<FinalProviderAuthorization> {
  try {
    const provider = await db.provider.findUnique({
      where: { id: identity.providerId },
      select: {
        id: true,
        userId: true,
        subscriptionTier: true,
        approvalStatus: true,
        isActive: true,
      },
    })
    if (
      !provider ||
      provider.id !== identity.providerId ||
      provider.userId !== identity.userId ||
      provider.approvalStatus !== 'APPROVED' ||
      provider.isActive !== true ||
      !['PRO', 'STUDIO', 'PREMIUM'].includes(provider.subscriptionTier ?? '')
    ) {
      return { ok: false, status: 403, error: 'The provider is no longer authorized for this receptionist action.' }
    }

    const access = await requireActiveSubscription(identity.userId, db)
    if (!access.valid) {
      return { ok: false, status: 403, error: access.message || 'The provider subscription is not active.' }
    }

    const businessId = await resolveBusinessId(provider.id, db)
    const business = businessId ? await db.business.findUnique({
      where: { id: businessId },
      select: {
        id: true,
        isActive: true,
        templateSlug: true,
        capabilities: { select: { aiReceptionist: true } },
        aiConfig: { select: { allowedActions: true } },
      },
    }) : null
    const allowedActions = business?.aiConfig?.allowedActions
    if (
      !business ||
      business.id !== businessId ||
      business.isActive !== true ||
      business.templateSlug !== 'driving' ||
      business.capabilities?.aiReceptionist !== true ||
      !Array.isArray(allowedActions) ||
      !allowedActions.includes(action)
    ) {
      return { ok: false, status: 403, error: 'This receptionist action is no longer enabled.' }
    }

    return { ok: true, providerId: provider.id }
  } catch {
    return { ok: false, status: 503, error: 'Unable to verify current receptionist authorization.' }
  }
}

/**
 * Authorize from trusted server-side channel context. Browser identity is
 * attached after session lookup. Phone identity requires the internal key and
 * the called number Railway resolved from authenticated Vapi metadata.
 *
 * A request with no receptionist context remains customer self-service; its
 * customer ownership proof is checked separately by the operation handler.
 */
export async function authorizeFinalReceptionistAction(
  request: Request,
  action: ReceptionistAction,
  db: AuthorizationDatabase = prisma,
): Promise<FinalProviderAuthorization> {
  const browser = (request as any)[browserIdentity] as BrowserReceptionistIdentity | undefined
  if (browser) {
    return authorizeBrowserReceptionistIdentity(browser, action, db)
  }

  const calledNumber = request.headers.get('x-receptionist-called-number')
  const serviceKey = request.headers.get('x-api-key')
  if (!calledNumber && !serviceKey) return { ok: true, providerId: null }

  if (
    !process.env.VOICE_SERVICE_API_KEY ||
    serviceKey !== process.env.VOICE_SERVICE_API_KEY ||
    !calledNumber
  ) {
    return { ok: false, status: 401, error: 'Trusted receptionist context is invalid.' }
  }

  try {
    const context = await resolvePhoneReceptionistProviderContext(calledNumber, db)
    if (!context || !context.allowedActions.includes(action)) {
      return { ok: false, status: 403, error: 'The provider line or receptionist entitlement is no longer authorized for this action.' }
    }
    return { ok: true, providerId: context.providerId }
  } catch {
    return { ok: false, status: 503, error: 'Unable to verify current receptionist authorization.' }
  }
}

/** Recheck channel authorization and ensure it still owns the target booking. */
export async function authorizeFinalReceptionistProvider(
  request: Request,
  booking: { providerId: string },
  action: ReceptionistAction,
  db: AuthorizationDatabase = prisma,
): Promise<FinalProviderAuthorization> {
  const authorization = await authorizeFinalReceptionistAction(request, action, db)
  if (!authorization.ok || authorization.providerId === null) return authorization
  if (authorization.providerId !== booking.providerId) {
    return { ok: false, status: 403, error: 'The receptionist identity is not authorized for this booking.' }
  }
  return authorization
}
