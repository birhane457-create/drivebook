/**
 * lib/receptionist/status.ts
 *
 * Derives the ReceptionistStatus for a provider from their DB records.
 *
 * Rules — evaluated in this EXACT precedence order:
 *
 *  1. NO_BUSINESS        — Provider has no linked Business record.
 *  2. BUSINESS_INACTIVE  — Business.isActive is false.
 *  3. SUSPENDED          — DrivingProviderProfile.voiceLineStatus === 'SUSPENDED'.
 *  4. NO_CONFIG          — Business exists and is active, but BusinessAIConfig is absent.
 *  5. CONFIGURED_NO_LINE — aiConfig present, capabilities enabled, but no ACTIVE voice line.
 *  6. ACTIVE             — All conditions met; note that operational health (Vapi/webhook)
 *                          cannot be verified from DB alone — callers should display
 *                          "Configured — operational health unverified" unless a live
 *                          health check is performed separately.
 *  7. UNSUPPORTED        — Reserved for future use. Currently all industries with a Business
 *                          can use AI Receptionist if they have PRO+ tier.
 *
 * Missing BusinessCapabilities records are treated as all-false (not all-true).
 * This prevents a missing record from silently enabling a feature.
 *
 * AI Receptionist is a Business-level feature available to all industries
 * (driving, plumbing, beauty, tax, other) via PRO+ subscription tiers.
 */

export type ReceptionistStatus =
  | 'NO_BUSINESS'
  | 'BUSINESS_INACTIVE'
  | 'SUSPENDED'
  | 'NO_CONFIG'
  | 'CONFIGURED_NO_LINE'
  | 'ACTIVE'
  | 'UNSUPPORTED'

export interface ReceptionistStatusInput {
  /** Provider.industry — for display/logging only, not for feature gating */
  industry: string | null
  /** voiceLineStatus from DrivingProviderProfile — null if no profile exists */
  voiceLineStatus: string | null
  /** voiceLine (phone number string) from DrivingProviderProfile — null if no profile */
  voiceLine: string | null
  /** Business.isActive — null if no Business linked */
  businessIsActive: boolean | null
  /** BusinessAIConfig exists */
  hasAIConfig: boolean
  /**
   * BusinessCapabilities.aiReceptionist — null if BusinessCapabilities row is absent.
   * A missing row is treated as false, not true.
   */
  capabilityAIReceptionist: boolean | null
  /**
   * BusinessCapabilities.voiceLine capability flag — null if row is absent.
   */
  capabilityVoiceLine: boolean | null
}

/**
 * Derive the receptionist status from a set of DB field values.
 *
 * This is a pure function — no DB calls, no side effects.
 * Tests must cover all branches.
 */
/**
 * Derive the receptionist status from a set of DB field values.
 *
 * This is a pure function — no DB calls, no side effects.
 * Tests must cover all branches.
 *
 * AI Receptionist is a Business-level feature available to all industries
 * (driving, plumbing, beauty, tax, other) via PRO+ subscription tiers.
 * Industry field is used for display/logging only, not for feature gating.
 */
export function deriveReceptionistStatus(input: ReceptionistStatusInput): ReceptionistStatus {
  const {
    industry, // used for logging/display only
    voiceLineStatus,
    voiceLine,
    businessIsActive,
    hasAIConfig,
    capabilityAIReceptionist,
    capabilityVoiceLine,
  } = input

  // 1. No Business record at all
  //    AI Receptionist requires a Business (multi-vertical support).
  if (businessIsActive === null) {
    return 'NO_BUSINESS'
  }

  // 2. Business exists but is inactive
  //    Checked BEFORE SUSPENDED so business-inactive state is always visible.
  if (!businessIsActive) {
    return 'BUSINESS_INACTIVE'
  }

  // 3. Voice line explicitly suspended
  //    Business is active, but line is suspended — keep this visible.
  if (voiceLineStatus === 'SUSPENDED') {
    return 'SUSPENDED'
  }

  // 4. No AI configuration
  if (!hasAIConfig) {
    return 'NO_CONFIG'
  }

  // 5. Capabilities missing or disabled
  //    Treat null (missing row) as false — do not infer enabled from absence.
  const aiEnabled = capabilityAIReceptionist === true
  const lineEnabled = capabilityVoiceLine === true

  if (!aiEnabled || !lineEnabled) {
    return 'CONFIGURED_NO_LINE'
  }

  // 6. Config and capabilities present, but no ACTIVE voice line assigned
  if (!voiceLine || voiceLineStatus !== 'ACTIVE') {
    return 'CONFIGURED_NO_LINE'
  }

  // 7. All conditions met.
  //    Note: this does NOT verify Vapi/webhook operational health.
  //    Callers should display "Configured — operational health unverified"
  //    unless a live health check has been performed and confirmed.
  return 'ACTIVE'
}

/** Human-readable label and colour class for each status */
export const RECEPTIONIST_STATUS_META: Record<
  ReceptionistStatus,
  { label: string; description: string; colour: 'green' | 'yellow' | 'red' | 'grey' | 'orange' }
> = {
  ACTIVE: {
    label: 'Configured',
    description: 'AI configuration and voice line are set up. Operational health unverified — Vapi/webhook status requires live check.',
    colour: 'yellow',
  },
  SUSPENDED: {
    label: 'Suspended',
    description: 'Voice line is suspended. Incoming calls will not be answered by the AI.',
    colour: 'red',
  },
  CONFIGURED_NO_LINE: {
    label: 'Configured — no line',
    description: 'AI is configured but no active phone number is assigned. Assign a number from Voice Lines to go live.',
    colour: 'yellow',
  },
  NO_CONFIG: {
    label: 'Not configured',
    description: 'No AI configuration found. Provider must complete Business Setup to enable the receptionist.',
    colour: 'grey',
  },
  NO_BUSINESS: {
    label: 'No business record',
    description: 'Provider has no linked Business record. AI Receptionist requires a Business.',
    colour: 'grey',
  },
  BUSINESS_INACTIVE: {
    label: 'Business inactive',
    description: 'Provider\'s business is inactive. Reactivate the business before enabling the receptionist.',
    colour: 'orange',
  },
  UNSUPPORTED: {
    label: 'Unsupported',
    description: 'This provider type does not support AI Receptionist.',
    colour: 'grey',
  },
}
