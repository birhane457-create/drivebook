import { NextRequest } from 'next/server'
import { GET as getPackages } from '@/app/api/packages/route'
import { resolveBusinessId } from '@/lib/branding/resolution'
import { prisma } from '@/lib/prisma'
import {
  resolveReceptionistBusinessContextForProvider,
  type ResolvedReceptionistBusinessContext,
} from '@/lib/voice/receptionist-business-context-data'

async function loadProviderPackages(providerId: string): Promise<unknown> {
  const url = new URL('/api/packages', 'http://localhost')
  url.searchParams.set('providerId', providerId)
  const response = await getPackages(new NextRequest(url))
  if (!response.ok) return null
  return response.json().catch(() => null)
}

/**
 * Database-backed entry point used only after the caller has established a
 * trusted provider identity. It reads existing BusinessAIConfig and service
 * fields and reuses the current package-pricing route without duplicating its
 * price calculation.
 */
export async function resolveReceptionistBusinessContext(
  providerId: string,
  db: any = prisma,
): Promise<ResolvedReceptionistBusinessContext | null> {
  return resolveReceptionistBusinessContextForProvider(providerId, {
    resolveBusinessId: id => resolveBusinessId(id, db),
    findBusiness: businessId => db.business.findUnique({
      where: { id: businessId },
      select: {
        id: true,
        name: true,
        timezone: true,
        templateSlug: true,
        isActive: true,
        capabilities: { select: { aiReceptionist: true, voiceLine: true } },
        aiConfig: {
          select: {
            businessDescription: true,
            openingHours: true,
            greetingScript: true,
            faq: true,
            allowedActions: true,
          },
        },
        services: {
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          select: {
            name: true,
            description: true,
            duration: true,
            price: true,
            aiCanBook: true,
            aiCanQuote: true,
          },
        },
      },
    }),
    loadPackages: loadProviderPackages,
  })
}
