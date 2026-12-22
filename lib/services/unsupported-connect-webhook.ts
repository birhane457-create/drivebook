type UnsupportedConnectEvent = {
  id: string
  type: string
  account: string
  livemode: boolean
}

type WebhookEventModel = {
  create(input: { data: Record<string, unknown> }): Promise<unknown>
  findUnique(input: { where: { idempotencyKey: string } }): Promise<any>
}

type WebhookEventDatabase = { webhookEvent: WebhookEventModel }

const DISPOSITION = 'UNSUPPORTED_CONNECT_EVENT'

function sameDisposition(existing: any, event: UnsupportedConnectEvent) {
  const metadata = existing?.metadata as Record<string, unknown> | null | undefined
  return existing?.eventType === event.type &&
    existing?.stripeEventId === event.id &&
    metadata?.disposition === DISPOSITION &&
    metadata?.connectedAccountId === event.account &&
    metadata?.livemode === event.livemode
}

/** Persist a minimal, idempotent terminal record for unsupported Connect events. */
export async function recordUnsupportedConnectWebhookEvent(
  db: WebhookEventDatabase,
  event: UnsupportedConnectEvent,
): Promise<'RECORDED' | 'DUPLICATE'> {
  if (!event.id || !event.type || !event.account || typeof event.livemode !== 'boolean') {
    throw new Error('Unsupported Connect event is missing required audit identity')
  }

  const idempotencyKey = `unsupported-connect-${event.id}`
  const data = {
    idempotencyKey,
    eventType: event.type,
    stripeEventId: event.id,
    metadata: {
      disposition: DISPOSITION,
      connectedAccountId: event.account,
      livemode: event.livemode,
    },
  }

  try {
    await db.webhookEvent.create({ data })
    return 'RECORDED'
  } catch (error) {
    if ((error as { code?: unknown })?.code !== 'P2002') throw error

    // A unique conflict is an acknowledged duplicate only after a fresh read
    // proves the existing record is the exact terminal disposition requested.
    const existing = await db.webhookEvent.findUnique({ where: { idempotencyKey } })
    if (sameDisposition(existing, event)) return 'DUPLICATE'
    throw new Error('Unsupported Connect event audit identity conflicts with an existing webhook event')
  }
}
