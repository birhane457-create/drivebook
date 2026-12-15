/**
 * Phase 1 — AI Receptionist Admin: Route-level RBAC and behaviour tests
 *
 * Tests the GET, suspend, and reactivate routes using mocked Prisma and session.
 * Covers:
 *  - Authorised vs unauthorised access (RBAC)
 *  - Provider not found
 *  - Provider without DrivingProviderProfile (no driving extension)
 *  - Provider without Business (NO_BUSINESS status)
 *  - Provider without aiConfig (NO_CONFIG status)
 *  - Suspend: happy path, already suspended, no line
 *  - Reactivate: happy path, eligibility checks (business inactive, no config, not suspended)
 */

import { NextRequest } from 'next/server'

// ── Shared mock infrastructure ────────────────────────────────────────────────

const mockSession = { user: { id: 'admin-1', role: 'ADMIN', email: 'admin@test.com' } }
const mockPermissionDeny = null  // null = allowed
const mockPermissionForbid = { status: 403 } as any  // non-null = denied

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }))
jest.mock('@/lib/auth', () => ({ authOptions: {} }))
jest.mock('@/lib/auth/requireRole', () => ({
  requirePermission: jest.fn(),
}))
jest.mock('@/lib/services/audit', () => ({
  writeAuditLogSafe: jest.fn().mockResolvedValue(undefined),
}))
jest.mock('@/lib/services/voice-line-service', () => ({
  suspendVoiceLine: jest.fn().mockResolvedValue(undefined),
  reactivateVoiceLine: jest.fn().mockResolvedValue(undefined),
  isDedicatedLineTier: jest.fn((tier: string) => ['PRO', 'STUDIO', 'PREMIUM'].includes(tier)),
  DEDICATED_LINE_TIERS: ['PRO', 'STUDIO', 'PREMIUM'],
}))

const mockPrisma = {
  provider: {
    findUnique: jest.fn(),
  },
  drivingProviderProfile: {
    findUnique: jest.fn(),
  },
}

jest.mock('@/lib/prisma', () => ({
  prisma: new Proxy({}, {
    get(_, prop) {
      if (prop === 'drivingProviderProfile') return mockPrisma.drivingProviderProfile
      if (prop === 'provider') return mockPrisma.provider
      return jest.fn()
    },
  }),
}))

// ── Import after mocks ────────────────────────────────────────────────────────

import { getServerSession } from 'next-auth'
import { requirePermission } from '@/lib/auth/requireRole'
import { suspendVoiceLine, reactivateVoiceLine } from '@/lib/services/voice-line-service'
import { GET } from '@/app/api/admin/instructors/[id]/ai-receptionist/route'
import { POST as suspendPOST } from '@/app/api/admin/instructors/[id]/ai-receptionist/suspend-line/route'
import { POST as reactivatePOST } from '@/app/api/admin/instructors/[id]/ai-receptionist/reactivate-line/route'

// ── Helpers ───────────────────────────────────────────────────────────────────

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

function fullProvider(overrides = {}) {
  return {
    id: 'prov-1',
    name: 'Test Provider',
    subscriptionTier: 'PRO',
    approvalStatus: 'APPROVED',
    isActive: true,
    industry: 'driving',
    businessId: 'biz-1',
    voiceLineRecord: {
      id: 'num-1',
      phoneNumber: '+61894001234',
      friendlyName: 'Perth Line',
      status: 'ASSIGNED',
      assignedAt: new Date('2026-01-01'),
      assignedBy: 'admin-1',
    },
    business: {
      id: 'biz-1',
      name: 'Test Business',
      templateSlug: 'driving',
      isActive: true,
      paymentModel: 'marketplace',
      aiConfig: {
        greetingScript: 'Thanks for calling.',
        faq: [{ q: 'Hours?', a: '9-5' }],
        allowedActions: ['book', 'callback'],
        openingHours: 'Mon-Fri 9am-5pm',
        personality: 'friendly',
        updatedAt: new Date('2026-06-01'),
      },
      capabilities: {
        aiReceptionist: true,
        voiceLine: true,
      },
    },
    ...overrides,
  }
}

function fullDrivingProfile(overrides = {}) {
  return {
    voiceLine: '+61894001234',
    voiceLineStatus: 'ACTIVE',
    voiceLineSid: 'PN123',
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(getServerSession as jest.Mock).mockResolvedValue(mockSession)
  ;(requirePermission as jest.Mock).mockResolvedValue(mockPermissionDeny)
})

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/admin/instructors/[id]/ai-receptionist
// ═══════════════════════════════════════════════════════════════════════════════

describe('GET /api/admin/instructors/[id]/ai-receptionist', () => {
  it('R-01: returns 403 without AI_RECEPTIONIST_VIEW permission', async () => {
    ;(requirePermission as jest.Mock).mockResolvedValue(mockPermissionForbid)
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(403)
  })

  it('R-02: returns 404 when provider not found', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(null)
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(404)
  })

  it('R-03: returns NO_BUSINESS status when provider has no business', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({ businessId: null, business: null, voiceLineRecord: null })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(null)
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.receptionistStatus).toBe('NO_BUSINESS')
  })

  it('R-04: returns NO_CONFIG when business exists but aiConfig is null', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({
        business: {
          id: 'biz-1', name: 'Test', templateSlug: 'driving',
          isActive: true, paymentModel: 'marketplace',
          aiConfig: null,
          capabilities: { aiReceptionist: true, voiceLine: true },
        },
      })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'NONE', voiceLine: null })
    )
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    const body = await res.json()
    expect(body.receptionistStatus).toBe('NO_CONFIG')
  })

  it('R-05: returns ACTIVE status when all conditions met', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.receptionistStatus).toBe('ACTIVE')
    expect(body.voiceLineStatus).toBe('ACTIVE')
    expect(body.eligibleForLine).toBe(true)
  })

  it('R-06: handles provider with no DrivingProviderProfile gracefully', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({ business: { ...fullProvider().business, aiConfig: null } })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(null)
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    const body = await res.json()
    // No driving profile → voiceLineStatus null → treated as NONE
    expect(body.voiceLineStatus).toBe('NONE')
  })

  it('R-07: returns BUSINESS_INACTIVE when business.isActive is false', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({
        business: { ...fullProvider().business, isActive: false },
      })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    const body = await res.json()
    // BUSINESS_INACTIVE takes precedence over SUSPENDED
    expect(body.receptionistStatus).toBe('BUSINESS_INACTIVE')
  })

  it('R-08: treats missing capabilities row as CONFIGURED_NO_LINE', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({
        business: { ...fullProvider().business, capabilities: null },
      })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    const body = await res.json()
    expect(body.receptionistStatus).toBe('CONFIGURED_NO_LINE')
    expect(body.capabilities).toBeNull()
  })

  it('R-09: does not expose full greeting script — only preview', async () => {
    const longGreeting = 'A'.repeat(200)
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({
        business: {
          ...fullProvider().business,
          aiConfig: { ...fullProvider().business!.aiConfig, greetingScript: longGreeting },
        },
      })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await GET(makeReq('prov-1'), { params: { id: 'prov-1' } })
    const body = await res.json()
    // Preview must be truncated at 120 chars
    expect(body.aiConfig.greetingScriptPreview.length).toBeLessThanOrEqual(124) // 120 + '…'
    // Full greeting must not appear in response
    expect(JSON.stringify(body)).not.toContain('A'.repeat(150))
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// POST suspend-line
// ═══════════════════════════════════════════════════════════════════════════════

describe('POST /api/admin/instructors/[id]/ai-receptionist/suspend-line', () => {
  it('S-01: returns 403 without AI_RECEPTIONIST_MANAGE permission', async () => {
    ;(requirePermission as jest.Mock).mockResolvedValue(mockPermissionForbid)
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(403)
    expect(suspendVoiceLine).not.toHaveBeenCalled()
  })

  it('S-02: returns 404 when provider not found', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(null)
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(404)
    expect(suspendVoiceLine).not.toHaveBeenCalled()
  })

  it('S-03: returns 400 when provider has no DrivingProviderProfile', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(null)
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(suspendVoiceLine).not.toHaveBeenCalled()
  })

  it('S-04: returns 400 when no voice line is assigned', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLine: null, voiceLineStatus: 'NONE' })
    )
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(suspendVoiceLine).not.toHaveBeenCalled()
  })

  it('S-05: returns 409 when line is already suspended', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(409)
    expect(suspendVoiceLine).not.toHaveBeenCalled()
  })

  it('S-06: suspends an ACTIVE line successfully', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await suspendPOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    expect(suspendVoiceLine).toHaveBeenCalledWith('prov-1')
    const body = await res.json()
    expect(body.voiceLineStatus).toBe('SUSPENDED')
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
// POST reactivate-line
// ═══════════════════════════════════════════════════════════════════════════════

describe('POST /api/admin/instructors/[id]/ai-receptionist/reactivate-line', () => {
  it('RA-01: returns 403 without AI_RECEPTIONIST_MANAGE permission', async () => {
    ;(requirePermission as jest.Mock).mockResolvedValue(mockPermissionForbid)
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(403)
    expect(reactivateVoiceLine).not.toHaveBeenCalled()
  })

  it('RA-02: returns 404 when provider not found', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(null)
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(404)
  })

  it('RA-03: returns 400 when provider has no Business', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({ business: null })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(reactivateVoiceLine).not.toHaveBeenCalled()
  })

  it('RA-04: returns 400 when business is inactive', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({
        business: { ...fullProvider().business, isActive: false },
      })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/business is inactive/i)
    expect(reactivateVoiceLine).not.toHaveBeenCalled()
  })

  it('RA-05: returns 400 when aiConfig is missing', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(
      fullProvider({
        business: { ...fullProvider().business, aiConfig: null },
      })
    )
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/no ai configuration/i)
    expect(reactivateVoiceLine).not.toHaveBeenCalled()
  })

  it('RA-06: returns 400 when no voice line is assigned', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLine: null, voiceLineStatus: 'NONE' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(reactivateVoiceLine).not.toHaveBeenCalled()
  })

  it('RA-07: returns 409 when line is already ACTIVE', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(fullDrivingProfile())
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(409)
    expect(reactivateVoiceLine).not.toHaveBeenCalled()
  })

  it('RA-08: reactivates a SUSPENDED line when all eligibility checks pass', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(
      fullDrivingProfile({ voiceLineStatus: 'SUSPENDED' })
    )
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(200)
    expect(reactivateVoiceLine).toHaveBeenCalledWith('prov-1')
    const body = await res.json()
    expect(body.voiceLineStatus).toBe('ACTIVE')
  })

  it('RA-09: handles provider with no DrivingProviderProfile safely', async () => {
    mockPrisma.provider.findUnique.mockResolvedValue(fullProvider())
    mockPrisma.drivingProviderProfile.findUnique.mockResolvedValue(null)
    const res = await reactivatePOST(makeReq('prov-1'), { params: { id: 'prov-1' } })
    expect(res.status).toBe(400)
    expect(reactivateVoiceLine).not.toHaveBeenCalled()
  })
})
