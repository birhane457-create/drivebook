export type SessionBookingActorMode = 'provider' | 'customer' | 'administrator'

export interface SessionBookingActorContext {
  userId: string
  mode: SessionBookingActorMode
  expectedProviderId?: string | null
}

/** Revalidate the authenticated dashboard actor against current DB ownership. */
export async function assertSessionBookingMutationAccess(
  tx: any,
  booking: any,
  actor: SessionBookingActorContext,
): Promise<void> {
  const currentUser = await tx.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, role: true, providerId: true },
  })

  let allowed = false
  if (currentUser && actor.mode === 'administrator') {
    allowed = currentUser.role === 'ADMIN' || currentUser.role === 'SUPER_ADMIN'
  } else if (currentUser && actor.mode === 'provider') {
    allowed = currentUser.role === 'provider' &&
      currentUser.providerId === booking.providerId &&
      booking.provider?.userId === currentUser.id &&
      (!actor.expectedProviderId || actor.expectedProviderId === booking.providerId)
  } else if (currentUser && actor.mode === 'customer') {
    allowed = currentUser.role === 'CLIENT' && booking.customer?.userId === currentUser.id
  }

  if (!allowed) {
    throw Object.assign(new Error('Booking authorization changed. Please reload and try again.'), {
      code: 'UNAUTHORIZED',
    })
  }
}
