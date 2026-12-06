import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

/**
 * GET /api/test-centres
 *
 * Returns active test centres. Optional query params for filtering:
 *   ?state=WA        — exact match on TestCentre.state
 *   ?region=Metro    — exact match on TestCentre.region (case-insensitive)
 *   ?configId=xxx    — return only centres linked to this PDA config
 *
 * No authentication required — read-only public endpoint.
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const state = searchParams.get('state')?.trim() || null
    const region = searchParams.get('region')?.trim() || null
    const configId = searchParams.get('configId')?.trim() || null

    // Build the where clause incrementally
    const where: Record<string, unknown> = { isActive: true }
    if (state) where.state = state
    if (region) where.region = { equals: region, mode: 'insensitive' }
    if (configId) {
      // Return only centres linked to this config via PDAConfigTestCentre
      where.pdaConfigs = {
        some: { pdaConfigId: configId }
      }
    }

    const testCentres = await prisma.testCentre.findMany({
      where,
      select: {
        id: true,
        name: true,
        address: true,
        suburb: true,
        state: true,
        region: true,
      },
      orderBy: [
        { state: 'asc' },
        { name: 'asc' },
      ],
    })

    return NextResponse.json({ testCentres })
  } catch (error) {
    console.error('Error fetching test centres:', error)
    return NextResponse.json(
      { error: 'Failed to fetch test centres' },
      { status: 500 }
    )
  }
}
