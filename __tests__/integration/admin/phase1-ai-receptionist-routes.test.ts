/**
 * Phase 1 — AI Receptionist Admin: Route-level RBAC and behaviour tests
 *
 * Tests the GET, suspend-line and reactivate-line route handlers using
 * Vitest mocks for session and Prisma. No real DB connections.
 *
 * Coverage:
 *  GET  — RBAC, provider not found, NO_BUSINESS, NO_CONFIG, ACTIVE,
 *         no DrivingProviderProfile, BUSINESS_INACTIVE, missing capabilities,
 *         greeting script preview truncation
 *  POST suspend-line   — RBAC, provider not found, no profile, no line,
 *                        already suspended, happy path
 *  POST reactivate-line — RBAC, provider not found, no business, inactive
 *                         business, no aiConfig, no line, already ACTIVE,
 *                         happy path, no profile
 *
 * All mocks use Vitest (vi.*) — no Jest syntax.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

// ── Mocks (must be declared before any import of the mocked module) ─────────

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/auth/requireRole', () => ({ requirePermission: vi.fn() }))
vi.mock('@/lib/services/audit', () => ({ writeAuditLogSafe: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/services/voice-line-service', () => ({
  suspendVoiceLine:    vi.fn().mockResolvedValue(undefined),
  reactivateVoiceLine: vi.fn().mockResolvedValue(undefined),
  isDedicatedLineTier: vi.fn((tier: string) => ['PRO', 'STUDIO', 'PREMIUM'].includes(tier)),
  DEDICATED_LINE_TIERS: ['PRO', 'STUDIO', 'PREMIUM'],
}))

// Prisma mock — returns undefined for every method unless overridden per-test
const mockProvider = { findUnique: vi.fn() }
const mockDrivingProfile = { findUnique: vi.fn() }

vi.mock('@/lib/prisma', () => ({
  prisma: new Proxy({} as any, {
    get(_: any, prop: string) {
      if (prop === 'provider')              return mockProvider
      if (prop === 'drivingProviderProfile') return mockDrivingProfile
      return vi.fn()
    },
  }),
}))

// ── Imports after mocks ──────────────────────────────────────────────────────

import { getServerSession } from 'next-auth'
import { requirePermission } from '@/lib/auth/requireRole'
import { suspendVoiceLine, reactivateVoiceLine } from '@/lib/services/voice-line-service'
import { GET }                from '@/app/api/admin/instructors/[id]/ai-receptionist/route'
import { POST as suspendPOST }    from '@/app/api/admin/instructors/[id]/ai-receptionist/suspend-line/route'
import { POST as reactivatePOST } from '@/app/api/admin/instructors/[id]/ai-receptionist/reactivate-line/route'

// ── Fixtures ─────────────────────────────────────────────────────────────────

const adminSession = { user: { id: 'admin-1', role: 'ADMIN', email: 'admin@test.com' } }
const permAllow  = null                      // requirePermission returns null = allowed
const permDeny   = { status: 403 } as any   // non-null = denied

function makeReq(id: string, body?: object): NextRequest {
  const url = `http://localhost/api/admin/instructors/${id}/ai-receptionist`
  if (body) {
    return new NextRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  return new NextRequest(url)
}

/** Full provider fixture — override individual fields per test */
function fullProvider(overrides: Record<string, any> = {}) {
  return {
    id: 'prov-1',
    name: 'Test Provider',
    subscriptionTier: 'PRO',
    approvalStatus: 'APPROVED',
    isActive: true,
    industry: 'driving',
    businessId: 'biz-1',
    voiceLineRecord: {
      id: 'num-1', phoneNumber: '+61894001234', friendlyName: 'Perth Line',
      status: 'ASSIGNED', assignedAt: new Date('2026-01-01'), assignedBy: 'admin-1',
    },
    business: {
      id: 'biz-1', name: 'Test Business', templateSlug: 'driving',
      isActive: true, paymentModel: 'marketplace',
      aiConfig: {
        greetingScript: 'Thanks for calling.',
        faq: [{ q: 'Hours?', a: '9-5' }],
        allowedActions: ['book', 'callback'],
        openingHours: 'Mon-Fri 9am-5pm',
        personality: 'friendly',
        updatedAt: new Date('2026-06-01'),
      },
      capabilities: { aiReceptionist: true, voiceLine: true },
    },
    ...overrides,
  }
}

/** Full DrivingProviderProfile fixture */
function fullDrivingProfile(overrides: Record<string, any> = {}) {
  return { voiceLine: '+61894001234', voiceLineStatus: 'ACTIVE', voiceLineSid: 'PN123', ...overrides }
}

// ── Setup ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getServerSession).mockResolvedValue(adminSession as any)
  vi.mocked(requirePermission).mockResolvedValue(permAllow)
})

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/admin/instructors/[id]/ai-receptionist
// ═══════════════════════════════════════════════════════════════════════════════

describe('GET /api/admin/instructors/[id]/ai-receptionist', () => {
  it('R-01: returns 403 without AI_RECEPTIONIST_VIEW permission', async () => {
    vi.mocked(requirePermission).mockResolvedValue(permDeny)
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(403)
  })

  it('R-02: returns 404 when provider not found', async () => {
    mockProvider.findUnique.mockResolvedValue(null)
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(404)
  })

  it('R-03: returns NO_BUSINESS when provider has no business', async () => {
    mockProvider.findUnique.mockResolvedValue(
      fullProvider({ businessId: null, business: null, voiceLineRecord: null })
    )
    mockDrivingProfile.findUnique.mockResolvedValue(null)
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    expect((await res.json()).receptionistStatus).toBe('NO_BUSINESS')
  })

  it('R-04: returns NO_CONFIG when business exists but aiConfig is null', async () => {
    mockProvider.findUnique.mockResolvedValue(
      fullProvider({
        business: {
          id: 'biz-1', name: 'Test', templateSlug: 'driving',
          isActive: true, paymentModel: 'marketplace',
          aiConfig: null,
          capabilities: { aiReceptionist: true, voiceLine: true },
        },
      })
    )
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'NONE', voiceLine: null })
    )
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect((await res.json()).receptionistStatus).toBe('NO_CONFIG')
  })

  it('R-05: returns ACTIVE when all conditions met', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.receptionistStatus).toBe('ACTIVE')
    expect(body.voiceLineStatus).toBe('ACTIVE')
    expect(body.eligibleForLine).toBe(true)
  })

  it('R-06: handles provider with no DrivingProviderProfile gracefully', async () => {
    mockProvider.findUnique.mockResolvedValue(
      fullProvider({ business: { ...fullProvider().business, aiConfig: null } })
    )
    mockDrivingProfile.findUnique.mockResolvedValue(null)
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    expect((await res.json()).voiceLineStatus).toBe('NONE')
  })

  it('R-07: returns BUSINESS_INACTIVE when business.isActive is false', async () => {
    mockProvider.findUnique.mockResolvedValue(
      fullProvider({ business: { ...fullProvider().business, isActive: false } })
    )
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect((await res.json()).receptionistStatus).toBe('BUSINESS_INACTIVE')
  })

  it('R-08: treats missing capabilities row as CONFIGURED_NO_LINE', async () => {
    mockProvider.findUnique.mockResolvedValue(
      fullProvider({ business: { ...fullProvider().business, capabilities: null } })
    )
    mockDrivingProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    const body = await res.json()
    expect(body.receptionistStatus).toBe('CONFIGURED_NO_LINE')
    expect(body.capabilities).toBeNull()
  })

  it('R-09: does not expose full greeting script — only 120-char preview', async () => {
    const longGreeting = 'A'.repeat(200)
    mockProvider.findUnique.mockResolvedValue(
      fullProvider({
        business: {
          ...fullProvider().business,
          aiConfig: { ...fullProvider().business!.aiConfig, greetingScript: longGreeting },
        },
      })
    )
    mockDrivingProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    const body = await res.json()
    expect(body.aiConfig.greetingScriptPreview.length).toBeLessThanOrEqual(124) // 120 + '…'
    expect(JSON.stringify(body)).not.toContain('A'.repeat(150))
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// POST suspend-line
// ═══════════════════════════════════════════════════════════════════════════════

describe('POST suspend-line', () => {
  it('S-01: returns 403 without AI_RECEPTIONIST_MANAGE permission', async () => {
    vi.mocked(requirePermission).mockResolvedValue(permDeny)
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(403)
    expect(vi.mocked(suspendVoiceLine)).not.toHaveBeenCalled()
  })

  it('S-02: returns 404 when provider not found', async () => {
    mockProvider.findUnique.mockResolvedValue(null)
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(404)
    expect(vi.mocked(suspendVoiceLine)).not.toHaveBeenCalled()
  })

  it('S-03: returns 400 when provider has no DrivingProviderProfile', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(null)
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(vi.mocked(suspendVoiceLine)).not.toHaveBeenCalled()
  })

  it('S-04: returns 400 when no voice line is assigned', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLine: null, voiceLineStatus: 'NONE' })
    )
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(vi.mocked(suspendVoiceLine)).not.toHaveBeenCalled()
  })

  it('S-05: returns 409 when line is already suspended', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(409)
    expect(vi.mocked(suspendVoiceLine)).not.toHaveBeenCalled()
  })

  it('S-06: suspends an ACTIVE line successfully', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    expect(vi.mocked(suspendVoiceLine)).toHaveBeenCalledWith('prov-1')
    expect((await res.json()).voiceLineStatus).toBe('SUSPENDED')
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// POST reactivate-line
// ═══════════════════════════════════════════════════════════════════════════════

describe('POST reactivate-line', () => {
  it('RA-01: returns 403 without AI_RECEPTIONIST_MANAGE permission', async () => {
    vi.mocked(requirePermission).mockResolvedValue(permDeny)
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(403)
    expect(vi.mocked(reactivateVoiceLine)).not.toHaveBeenCalled()
  })

  it('RA-02: returns 404 when provider not found', async () => {
    mockProvider.findUnique.mockResolvedValue(null)
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(404)
  })

  it('RA-03: returns 400 when provider has no Business', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider({ business: null }))
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(vi.mocked(reactivateVoiceLine)).not.toHaveBeenCalled()
  })

  it('RA-04: returns 400 when business is inactive', async () => {
    mockProvider.findUnique.mockResolvedValue(
      fullProvider({ business: { ...fullProvider().business, isActive: false } })
    )
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/business is inactive/i)
    expect(vi.mocked(reactivateVoiceLine)).not.toHaveBeenCalled()
  })

  it('RA-05: returns 400 when aiConfig is missing', async () => {
    mockProvider.findUnique.mockResolvedValue(
      fullProvider({ business: { ...fullProvider().business, aiConfig: null } })
    )
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/no ai configuration/i)
    expect(vi.mocked(reactivateVoiceLine)).not.toHaveBeenCalled()
  })

  it('RA-06: returns 400 when no voice line is assigned', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLine: null, voiceLineStatus: 'NONE' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(vi.mocked(reactivateVoiceLine)).not.toHaveBeenCalled()
  })

  it('RA-07: returns 409 when line is already ACTIVE', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(409)
    expect(vi.mocked(reactivateVoiceLine)).not.toHaveBeenCalled()
  })

  it('RA-08: reactivates a SUSPENDED line when all eligibility checks pass', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    expect(vi.mocked(reactivateVoiceLine)).toHaveBeenCalledWith('prov-1')
    expect((await res.json()).voiceLineStatus).toBe('ACTIVE')
  })

  it('RA-09: returns 400 when no DrivingProviderProfile exists', async () => {
    mockProvider.findUnique.mockResolvedValue(fullProvider())
    mockDrivingProfile.findUnique.mockResolvedValue(null)
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(vi.mocked(reactivateVoiceLine)).not.toHaveBeenCalled()
  })
})
