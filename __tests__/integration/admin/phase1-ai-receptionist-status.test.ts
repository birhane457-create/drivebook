/**
 * Phase 1 — AI Receptionist Admin: Status calculation tests
 *
 * Tests the pure deriveReceptionistStatus function.
 * No DB, no network, no mocks needed.
 *
 * Every branch of the precedence order must be covered.
 * Precedence (highest to lowest):
 *   NO_BUSINESS → BUSINESS_INACTIVE → SUSPENDED → NO_CONFIG
 *   → CONFIGURED_NO_LINE → ACTIVE
 */

import {
  deriveReceptionistStatus,
  type ReceptionistStatusInput,
} from '@/lib/receptionist/status'

// ── Helpers ───────────────────────────────────────────────────────────────────

function fullActive(): ReceptionistStatusInput {
  return {
    industry: 'driving',
    voiceLineStatus: 'ACTIVE',
    voiceLine: '+61894001234',
    businessIsActive: true,
    hasAIConfig: true,
    capabilityAIReceptionist: true,
    capabilityVoiceLine: true,
  }
}

// ── Status derivation ─────────────────────────────────────────────────────────

describe('deriveReceptionistStatus', () => {
  // 1. NO_BUSINESS
  it('returns NO_BUSINESS when businessIsActive is null', () => {
    expect(deriveReceptionistStatus({ ...fullActive(), businessIsActive: null }))
      .toBe('NO_BUSINESS')
  })

  it('returns NO_BUSINESS even when line is ACTIVE if no business', () => {
    expect(
      deriveReceptionistStatus({
        industry: 'driving',
        voiceLineStatus: 'ACTIVE',
        voiceLine: '+61894001234',
        businessIsActive: null,
        hasAIConfig: true,
        capabilityAIReceptionist: true,
        capabilityVoiceLine: true,
      })
    ).toBe('NO_BUSINESS')
  })

  // 2. BUSINESS_INACTIVE — takes precedence over SUSPENDED
  it('returns BUSINESS_INACTIVE when business.isActive is false', () => {
    expect(deriveReceptionistStatus({ ...fullActive(), businessIsActive: false }))
      .toBe('BUSINESS_INACTIVE')
  })

  it('returns BUSINESS_INACTIVE (not SUSPENDED) when business is inactive AND line is suspended', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        businessIsActive: false,
        voiceLineStatus: 'SUSPENDED',
      })
    ).toBe('BUSINESS_INACTIVE')
  })

  // 3. SUSPENDED — business active, but line explicitly suspended
  it('returns SUSPENDED when voiceLineStatus is SUSPENDED and business is active', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        voiceLineStatus: 'SUSPENDED',
      })
    ).toBe('SUSPENDED')
  })

  it('returns SUSPENDED even when aiConfig is missing, if line is suspended', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        voiceLineStatus: 'SUSPENDED',
        hasAIConfig: false,
      })
    ).toBe('SUSPENDED')
  })

  // 4. NO_CONFIG
  it('returns NO_CONFIG when business is active but aiConfig is missing', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        hasAIConfig: false,
      })
    ).toBe('NO_CONFIG')
  })

  // 5. CONFIGURED_NO_LINE — various sub-cases

  it('returns CONFIGURED_NO_LINE when capabilities row is absent (null)', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        capabilityAIReceptionist: null,
        capabilityVoiceLine: null,
      })
    ).toBe('CONFIGURED_NO_LINE')
  })

  it('returns CONFIGURED_NO_LINE when aiReceptionist capability is false', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        capabilityAIReceptionist: false,
      })
    ).toBe('CONFIGURED_NO_LINE')
  })

  it('returns CONFIGURED_NO_LINE when voiceLine capability is false', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        capabilityVoiceLine: false,
      })
    ).toBe('CONFIGURED_NO_LINE')
  })

  it('returns CONFIGURED_NO_LINE when no phone number is assigned', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        voiceLine: null,
        voiceLineStatus: 'NONE',
      })
    ).toBe('CONFIGURED_NO_LINE')
  })

  it('returns CONFIGURED_NO_LINE when voiceLineStatus is NONE (number never assigned)', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        voiceLine: null,
        voiceLineStatus: 'NONE',
      })
    ).toBe('CONFIGURED_NO_LINE')
  })

  it('returns CONFIGURED_NO_LINE when voiceLine exists but status is not ACTIVE', () => {
    expect(
      deriveReceptionistStatus({
        ...fullActive(),
        voiceLine: '+61894001234',
        voiceLineStatus: 'NONE',
      })
    ).toBe('CONFIGURED_NO_LINE')
  })

  // 6. ACTIVE
  it('returns ACTIVE when all conditions are met', () => {
    expect(deriveReceptionistStatus(fullActive())).toBe('ACTIVE')
  })

  // Precedence validation — ensure BUSINESS_INACTIVE beats SUSPENDED beats NO_CONFIG
  it('precedence: BUSINESS_INACTIVE > SUSPENDED', () => {
    const result = deriveReceptionistStatus({
      ...fullActive(),
      businessIsActive: false,
      voiceLineStatus: 'SUSPENDED',
    })
    expect(result).toBe('BUSINESS_INACTIVE')
  })

  it('precedence: SUSPENDED > NO_CONFIG', () => {
    const result = deriveReceptionistStatus({
      ...fullActive(),
      voiceLineStatus: 'SUSPENDED',
      hasAIConfig: false,
    })
    expect(result).toBe('SUSPENDED')
  })

  it('precedence: NO_CONFIG > CONFIGURED_NO_LINE', () => {
    const result = deriveReceptionistStatus({
      ...fullActive(),
      hasAIConfig: false,
      capabilityAIReceptionist: false,
      voiceLine: null,
    })
    expect(result).toBe('NO_CONFIG')
  })
  
  // Multi-industry support — AI Receptionist works for all industries with Business
  it('supports driving industry with full config', () => {
    expect(deriveReceptionistStatus({ ...fullActive(), industry: 'driving' }))
      .toBe('ACTIVE')
  })
  
  it('supports plumbing industry with full config', () => {
    expect(deriveReceptionistStatus({ ...fullActive(), industry: 'plumber' }))
      .toBe('ACTIVE')
  })
  
  it('supports beauty industry with full config', () => {
    expect(deriveReceptionistStatus({ ...fullActive(), industry: 'beauty' }))
      .toBe('ACTIVE')
  })
  
  it('supports tax industry with full config', () => {
    expect(deriveReceptionistStatus({ ...fullActive(), industry: 'tax' }))
      .toBe('ACTIVE')
  })
  
  it('supports other industry with full config', () => {
    expect(deriveReceptionistStatus({ ...fullActive(), industry: 'other' }))
      .toBe('ACTIVE')
  })
  
  it('supports null industry if Business exists (industry is optional)', () => {
    expect(deriveReceptionistStatus({ ...fullActive(), industry: null }))
      .toBe('ACTIVE')
  })
})
