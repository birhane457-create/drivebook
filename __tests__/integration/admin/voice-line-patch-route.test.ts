/**
 * Voice Line PATCH Route — Actual HTTP Handler Tests
 *
 * Tests the real PATCH /api/admin/voice-lines/:id route handler
 * including authentication, validation, and HTTP responses.
 *
 * Uses NextRequest to simulate real HTTP requests.
 */

import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { vi } from 'vitest'

// Mock next-auth session
vi.mock('next-auth', () => ({
  getServerSession: vi.fn(),
}))

// Import after mock
const { getServerSession } = await import('next-auth')
const { PATCH } = await import('@/app/api/admin/voice-lines/[id]/route')

const mockAdminSession = {
  user: { id: 'admin-test', role: 'ADMIN', email: 'admin@test.com' },
}

const testSuffix = () => `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`

describe('PATCH /api/admin/voice-lines/:id — actual route handler', () => {
  
  beforeEach(() => {
    vi.clearAllMocks()
  })
  
  it('VLR-01: returns 401 when not authenticated', async () => {
    vi.mocked(getServerSession).mockResolvedValue(null)
    
    const req = new NextRequest('http://localhost/api/admin/voice-lines/test-id', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'assign', providerId: 'prov-1' }),
    })
    
    const response = await PATCH(req, { params: { id: 'test-id' } })
    expect(response.status).toBe(401)
    
    const body = await response.json()
    expect(body.error).toBe('Unauthorized')
  })
  
  it('VLR-02: returns 401 when user is not ADMIN or SUPER_ADMIN', async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: 'user-1', role: 'CLIENT', email: 'client@test.com' },
    } as any)
    
    const req = new NextRequest('http://localhost/api/admin/voice-lines/test-id', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'assign', providerId: 'prov-1' }),
    })
    
    const response = await PATCH(req, { params: { id: 'test-id' } })
    expect(response.status).toBe(401)
  })
  
  it('VLR-03: returns 400 when request body is invalid', async () => {
    ;vi.mocked(getServerSession).mockResolvedValue(mockAdminSession)
    
    const req = new NextRequest('http://localhost/api/admin/voice-lines/test-id', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'invalid-action' }),
    })
    
    const response = await PATCH(req, { params: { id: 'test-id' } })
    expect(response.status).toBe(400)
    
    const body = await response.json()
    expect(body.error).toBeDefined()
  })
  
  it('VLR-04: returns 404 when number not found', async () => {
    ;vi.mocked(getServerSession).mockResolvedValue(mockAdminSession)
    
    const req = new NextRequest('http://localhost/api/admin/voice-lines/non-existent-id', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'assign', providerId: 'prov-1' }),
    })
    
    const response = await PATCH(req, { params: { id: 'non-existent-id' } })
    expect(response.status).toBe(404)
    
    const body = await response.json()
    expect(body.error).toBe('Number not found')
  })
  
  it('VLR-05: returns 400 when assign action missing providerId', async () => {
    ;vi.mocked(getServerSession).mockResolvedValue(mockAdminSession)
    
    const suffix = testSuffix()
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+6140033${suffix.slice(-4)}`,
        sid: `PN-vlr05-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    const req = new NextRequest(`http://localhost/api/admin/voice-lines/${number.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'assign' }), // no providerId
    })
    
    const response = await PATCH(req, { params: { id: number.id } })
    expect(response.status).toBe(400)
    
    const body = await response.json()
    expect(body.error).toMatch(/providerId is required/i)
  })
  
  it('VLR-06: successfully assigns number to provider', async () => {
    ;vi.mocked(getServerSession).mockResolvedValue(mockAdminSession)
    
    const suffix = testSuffix()
    
    const provider = await prisma.provider.create({
      data: {
        name: `VLR06 Provider ${suffix}`,
        phone: `04001${suffix.slice(-5)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+6140033${suffix.slice(-4)}`,
        sid: `PN-vlr06-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    const req = new NextRequest(`http://localhost/api/admin/voice-lines/${number.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'assign', providerId: provider.id }),
    })
    
    const response = await PATCH(req, { params: { id: number.id } })
    expect(response.status).toBe(200)
    
    const body = await response.json()
    expect(body.number).toBeDefined()
    expect(body.number.status).toBe('ASSIGNED')
    expect(body.number.assignedTo).toBe(provider.id)
    
    // Verify database state
    const updatedNumber = await prisma.twilioPhoneNumber.findUnique({
      where: { id: number.id },
    })
    expect(updatedNumber?.status).toBe('ASSIGNED')
    expect(updatedNumber?.assignedTo).toBe(provider.id)
    
    const profile = await prisma.drivingProviderProfile.findUnique({
      where: { providerId: provider.id },
    })
    expect(profile?.voiceLine).toBe(number.phoneNumber)
    expect(profile?.voiceLineStatus).toBe('ACTIVE')
  })
  
  it('VLR-07: returns 400 when service throws error (provider not found)', async () => {
    ;vi.mocked(getServerSession).mockResolvedValue(mockAdminSession)
    
    const suffix = testSuffix()
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+6140033${suffix.slice(-4)}`,
        sid: `PN-vlr07-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    const req = new NextRequest(`http://localhost/api/admin/voice-lines/${number.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'assign', providerId: 'non-existent-provider' }),
    })
    
    const response = await PATCH(req, { params: { id: number.id } })
    expect(response.status).toBe(400)
    
    const body = await response.json()
    expect(body.error).toMatch(/Provider not found/i)
  })
  
  it('VLR-08: returns 400 when provider already has a line', async () => {
    ;vi.mocked(getServerSession).mockResolvedValue(mockAdminSession)
    
    const suffix = testSuffix()
    
    const provider = await prisma.provider.create({
      data: {
        name: `VLR08 Provider ${suffix}`,
        phone: `04001${suffix.slice(-5)}`,
        hourlyRate: 60,
        subscriptionTier: 'PRO',
        industry: 'driving',
      },
    })
    
    // Provider already has a line
    await prisma.drivingProviderProfile.create({
      data: {
        providerId: provider.id,
        voiceLine: `+6140099${suffix.slice(-4)}`,
        voiceLineSid: `PN-existing-${suffix}`,
        voiceLineStatus: 'ACTIVE',
      },
    })
    
    const number = await prisma.twilioPhoneNumber.create({
      data: {
        phoneNumber: `+6140033${suffix.slice(-4)}`,
        sid: `PN-vlr08-${suffix}`,
        areaCode: '04',
        status: 'AVAILABLE',
      },
    })
    
    const req = new NextRequest(`http://localhost/api/admin/voice-lines/${number.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'assign', providerId: provider.id }),
    })
    
    const response = await PATCH(req, { params: { id: number.id } })
    expect(response.status).toBe(400)
    
    const body = await response.json()
    expect(body.error).toMatch(/already has a voice line/i)
  })
})
