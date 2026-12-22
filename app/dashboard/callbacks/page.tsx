import React from 'react'
import Link from 'next/link'
import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { resolveBusinessId } from '@/lib/branding/resolution'
import { requireActiveSubscription } from '@/lib/middleware/subscriptionValidation'

function getAuthenticatedProviderIdentity(user: unknown): { userId: string; providerId: string } | null {
  if (!user || typeof user !== 'object' || !('id' in user) || !('providerId' in user)) return null
  const userId = user.id
  const providerId = user.providerId
  if (
    typeof userId !== 'string' || !userId.trim() ||
    typeof providerId !== 'string' || !providerId.trim()
  ) return null

  return { userId, providerId }
}

async function currentProvider() {
  const session = await getServerSession(authOptions)
  const identity = getAuthenticatedProviderIdentity(session?.user)
  if (!identity) redirect('/login')
  const { userId, providerId } = identity

  const [provider, access] = await Promise.all([
    prisma.provider.findUnique({
      where: { id: providerId },
      select: {
        id: true,
        userId: true,
        approvalStatus: true,
        isActive: true,
        subscriptionTier: true,
      },
    }),
    requireActiveSubscription(userId),
  ])

  if (
    !provider ||
    provider.userId !== userId ||
    provider.approvalStatus !== 'APPROVED' ||
    provider.isActive === false ||
    !access.valid ||
    !['PRO', 'STUDIO', 'PREMIUM'].includes(provider.subscriptionTier ?? '')
  ) {
    redirect('/dashboard')
  }

  const businessId = await resolveBusinessId(providerId)
  const business = businessId
    ? await prisma.business.findUnique({
        where: { id: businessId },
        select: {
          templateSlug: true,
          isActive: true,
          aiConfig: { select: { allowedActions: true } },
        },
      })
    : null

  if (
    !business?.isActive ||
    business.templateSlug !== 'driving' ||
    !Array.isArray(business.aiConfig?.allowedActions) ||
    !business.aiConfig.allowedActions.includes('message')
  ) {
    redirect('/dashboard')
  }

  return providerId
}

async function markHandled(form: FormData) {
  'use server'

  const providerId = await currentProvider()
  const callId = form.get('callId')
  if (typeof callId !== 'string' || !callId || callId.length > 128) return

  await prisma.voiceCallback.updateMany({
    where: { providerId, callId, handledAt: null },
    data: { handledAt: new Date() },
  })
  revalidatePath('/dashboard/callbacks')
}

export default async function CallbacksPage() {
  const providerId = await currentProvider()
  const callbacks = await prisma.voiceCallback.findMany({
    where: { providerId, handledAt: null },
    orderBy: { createdAt: 'desc' },
  })

  return (
    <section className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">Callback requests</h1>
      <Link href="/dashboard/callbacks/receptionist" className="inline-block text-primary underline">Test receptionist</Link>
      {callbacks.length === 0 && <p className="text-muted-foreground">No callback requests to handle.</p>}
      <ul className="space-y-3">
        {callbacks.map(callback => (
          <li key={callback.callId} className="space-y-2 rounded-lg border border-border bg-card p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-semibold">{callback.callerName}</h2>
              <time dateTime={callback.createdAt.toISOString()} className="text-sm text-muted-foreground">
                {new Intl.DateTimeFormat('en-AU', {
                  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Australia/Perth',
                }).format(callback.createdAt)} AWST
              </time>
            </div>
            <p>{callback.reason}</p>
            <a className="text-primary underline" href={'tel:' + callback.callbackNumber.replace(/[^+\d]/g, '')}>
              {callback.callbackNumber}
            </a>
            {callback.preferredTime && <p className="text-sm">Preferred time: {callback.preferredTime}</p>}
            <form action={markHandled}>
              <input type="hidden" name="callId" value={callback.callId} />
              <button className="rounded border border-border px-3 py-1.5 text-sm hover:bg-muted">Mark handled</button>
            </form>
          </li>
        ))}
      </ul>
    </section>
  )
}
