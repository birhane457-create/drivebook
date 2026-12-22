/**
 * Shared, non-identifying business information supplied to browser and phone
 * receptionists. Provider and business IDs are intentionally excluded from
 * this model-facing projection.
 */
export const RECEPTIONIST_ACTIONS = ['book', 'reschedule', 'cancel', 'message'] as const

export type ReceptionistBusinessAction = typeof RECEPTIONIST_ACTIONS[number]

export type ReceptionistPackageContext = Readonly<{
  provider?: Readonly<{ name?: string; hourlyRate?: number }>
  packages: readonly Readonly<Record<string, any>>[]
  voicePackages?: readonly string[]
  testPackage?: Readonly<Record<string, any>>
  platformFee?: Readonly<Record<string, any>>
  notes?: readonly string[]
}>

export type ReceptionistBusinessContext = Readonly<{
  businessName: string
  description: string
  openingHours: string
  greeting: string | null
  faq: unknown
  services: readonly Readonly<{
    name: string
    description: string | null
    durationMinutes: number
    price: number
    canBook: boolean
    canQuote: boolean
  }>[]
  packages: ReceptionistPackageContext | null
  allowedActions: readonly ReceptionistBusinessAction[]
  availability: Readonly<{
    timezone: string
    openingHours: string
    requiresLiveLookup: true
  }>
}>

export type ResolvedReceptionistBusinessContext = Readonly<{
  /** Internal identity for server-side authorization only; never model-facing. */
  businessId: string
  templateSlug: string | null
  voiceLineEnabled: boolean
  receptionistContext: ReceptionistBusinessContext
}>

export type ReceptionistBusinessContextDependencies = Readonly<{
  resolveBusinessId: (providerId: string) => Promise<string | null>
  findBusiness: (businessId: string) => Promise<ReceptionistBusinessSource | null>
  loadPackages: (providerId: string) => Promise<unknown>
}>

type BusinessServiceSource = {
  name: string
  description?: string | null
  duration: number
  price: number | string | { toNumber?: () => number }
  aiCanBook?: boolean
  aiCanQuote?: boolean
}

export type ReceptionistBusinessSource = {
  id: string
  name: string
  timezone?: string | null
  templateSlug?: string | null
  isActive: boolean
  capabilities?: { aiReceptionist?: boolean | null; voiceLine?: boolean | null } | null
  aiConfig?: {
    businessDescription?: string | null
    openingHours?: string | null
    greetingScript?: string | null
    faq?: unknown
    allowedActions?: unknown
  } | null
  services?: readonly BusinessServiceSource[] | null
}

function asFiniteNumber(value: BusinessServiceSource['price']): number {
  const number = typeof value === 'object' && value !== null && typeof value.toNumber === 'function'
    ? value.toNumber()
    : Number(value)
  return Number.isFinite(number) ? number : 0
}

function packageProjection(value: unknown): ReceptionistPackageContext | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const source = value as Record<string, unknown>
  const provider = source.provider && typeof source.provider === 'object'
    ? source.provider as Record<string, unknown>
    : null

  // The pricing endpoint includes provider.id. Only the public name and rate
  // are useful to the receptionist; omit all database identity fields.
  return {
    ...(provider ? {
      provider: {
        ...(typeof provider.name === 'string' ? { name: provider.name } : {}),
        ...(Number.isFinite(Number(provider.hourlyRate)) ? { hourlyRate: Number(provider.hourlyRate) } : {}),
      },
    } : {}),
    ...(Array.isArray(source.packages) ? { packages: source.packages } : { packages: [] }),
    ...(Array.isArray(source.voicePackages) ? { voicePackages: source.voicePackages } : {}),
    ...(source.testPackage && typeof source.testPackage === 'object' ? { testPackage: source.testPackage } : {}),
    ...(source.platformFee && typeof source.platformFee === 'object' ? { platformFee: source.platformFee } : {}),
    ...(Array.isArray(source.notes) ? { notes: source.notes } : {}),
  }
}

/**
 * Build the same safe business projection for both receptionist channels.
 * Missing or disabled AI configuration fails closed; callers retain their own
 * authenticated provider identity and authorization checks.
 */
export function buildReceptionistBusinessContext(
  business: ReceptionistBusinessSource | null | undefined,
  packages: unknown = null,
): ReceptionistBusinessContext | null {
  if (
    !business ||
    business.isActive !== true ||
    business.capabilities?.aiReceptionist !== true ||
    !business.aiConfig
  ) {
    return null
  }

  const configuredActions = business.aiConfig.allowedActions
  const allowedActions = Array.isArray(configuredActions)
    ? RECEPTIONIST_ACTIONS.filter(action => configuredActions.includes(action))
    : []
  const openingHours = typeof business.aiConfig.openingHours === 'string'
    ? business.aiConfig.openingHours
    : ''
  const timezone = typeof business.timezone === 'string' && business.timezone.trim()
    ? business.timezone
    : 'Australia/Perth'
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone })
  } catch {
    return null
  }

  return {
    businessName: business.name,
    description: typeof business.aiConfig.businessDescription === 'string'
      ? business.aiConfig.businessDescription
      : '',
    openingHours,
    greeting: typeof business.aiConfig.greetingScript === 'string'
      ? business.aiConfig.greetingScript
      : null,
    faq: business.aiConfig.faq ?? [],
    services: (business.services ?? []).map(service => ({
      name: service.name,
      description: service.description ?? null,
      durationMinutes: Number.isFinite(service.duration) ? service.duration : 0,
      price: asFiniteNumber(service.price),
      canBook: service.aiCanBook === true,
      canQuote: service.aiCanQuote === true,
    })),
    packages: packageProjection(packages),
    allowedActions,
    availability: {
      timezone,
      openingHours,
      requiresLiveLookup: true,
    },
  }
}

/**
 * Resolve only from an already trusted provider identity. Browser callers pass
 * the session provider ID; phone callers pass the provider found through the
 * trusted assigned inbound number. No model argument enters this function.
 */
export async function resolveReceptionistBusinessContextForProvider(
  providerId: string,
  dependencies: ReceptionistBusinessContextDependencies,
): Promise<ResolvedReceptionistBusinessContext | null> {
  if (typeof providerId !== 'string' || !providerId.trim()) return null

  const businessId = await dependencies.resolveBusinessId(providerId)
  if (!businessId) return null

  const business = await dependencies.findBusiness(businessId)
  if (!business || business.id !== businessId) return null

  const initialContext = buildReceptionistBusinessContext(business)
  if (!initialContext) return null

  const packages = business.templateSlug === 'driving'
    ? await dependencies.loadPackages(providerId)
    : null
  const receptionistContext = buildReceptionistBusinessContext(business, packages)
  if (!receptionistContext) return null

  return {
    businessId,
    templateSlug: business.templateSlug ?? null,
    voiceLineEnabled: business.capabilities?.voiceLine === true,
    receptionistContext,
  }
}
