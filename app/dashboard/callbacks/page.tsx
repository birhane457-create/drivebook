import Link from 'next/link'
import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'

async function currentProvider() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.providerId) redirect('/login')
  return session.user.providerId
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
            <a className="text-primary underline" href={`tel:${callback.callbackNumber.replace(/[^+\d]/g, '')}`}>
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
