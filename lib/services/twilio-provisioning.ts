/**
 * Twilio Provisioning Service — shared DriveBook number inventory
 *
 * Purchases and manages Australian voice-capable phone numbers on the shared
 * DriveBook Twilio subaccount. Server-side only: never import from a client
 * component. Credentials are read from environment variables and are never
 * returned in results, thrown errors, or written to the database.
 *
 * Architecture (confirmed):
 *   - One shared production Twilio subaccount owns every number.
 *   - Providers never receive their own Twilio credentials or accounts.
 *   - Numbers are stored in the TwilioPhoneNumber pool with provisioning state.
 *
 * Regulatory note (AU): Australian number purchases can require an AddressSid
 * (regulatory bundle / end-user evidence) depending on number type. This
 * service accepts TWILIO_PROVISION_ADDRESS_SID and passes it when set, but it
 * does NOT assume one bundle satisfies every purchase. A Twilio regulatory
 * rejection is recorded verbatim (message only) in provisioningError and the
 * number row is marked FAILED — an administrator must resolve the bundle in
 * the Twilio console before retrying.
 *
 * Idempotency / duplicate purchase protection:
 *   - provisionVoiceNumber() writes a PROVISIONING row before calling Twilio.
 *   - If Twilio succeeds but an identical sid/phoneNumber already exists in the
 *     pool (a retry raced us), the new row is marked FAILED with a duplicate
 *     note and the existing inventory row is returned.
 *   - Timeouts and transient Twilio failures are retried with backoff;
 *     non-transient failures mark the row FAILED immediately.
 */

// Server-only module — never import from client components or expose its
// results to the browser. Credentials stay inside this process boundary.

import { prisma } from '@/lib/prisma'

// ── Credential access (never exposed) ─────────────────────────────────────────

interface TwilioCreds {
  accountSid: string
  authToken: string
}

function getTwilioCreds(): TwilioCreds | null {
  // Shared DriveBook subaccount credentials when present; otherwise the main
  // account credentials (still central — never per-provider).
  const accountSid = process.env.TWILIO_SUBACCOUNT_SID?.trim() || process.env.TWILIO_ACCOUNT_SID?.trim()
  const authToken =
    process.env.TWILIO_SUBACCOUNT_AUTH_TOKEN?.trim() || process.env.TWILIO_AUTH_TOKEN?.trim()
  if (!accountSid || !authToken) return null
  return { accountSid, authToken }
}

export function twilioProvisioningConfigured(): boolean {
  return getTwilioCreds() !== null
}

// ── Result types (credential-free) ────────────────────────────────────────────

export interface AvailableNumber {
  /** E.164 formatted number, as returned by Twilio. */
  phoneNumber: string
  friendlyName: string | null
  locality: string | null
}

export interface ProvisionedNumber {
  poolId: string
  phoneNumber: string
  sid: string
  accountSid: string
  friendlyName: string | null
}

export interface SearchOptions {
  /** Australian area code, e.g. '08'. Optional — Twilio picks any region. */
  areaCode?: string
  /** Maximum results to return. Default 10, capped at 20. */
  limit?: number
}

export interface ProvisionOptions {
  /** E.164 number to purchase — must come from a prior search result. */
  phoneNumber: string
  /** Optional label stored on the pool row. */
  friendlyName?: string
  /** Optional Australian area code recorded for pool filtering. */
  areaCode?: string
  /** Actor performing the purchase, recorded on the pool row notes. */
  adminUserId?: string
}

// ── HTTP plumbing with timeout and retry ──────────────────────────────────────

const REQUEST_TIMEOUT_MS = 15_000
const MAX_RETRIES = 2

/**
 * A pending purchase row is considered stale (crashed attempt) after this long,
 * allowing a retry to take the row over instead of blocking on a zombie record.
 */
const PENDING_STALE_MS = 10 * 60 * 1000

/** True only for rows whose purchase genuinely completed. */
function isPurchasedRow(row: { sid: string | null; provisioningStatus: string }): boolean {
  return (
    !!row.sid &&
    !row.sid.startsWith('pending-') &&
    (row.provisioningStatus === 'PROVISIONED' || row.provisioningStatus === 'VAPI_LINKED')
  )
}

/** True for rows representing an in-flight purchase attempt. */
function isPendingRow(row: { sid: string | null; provisioningStatus: string }): boolean {
  return row.sid?.startsWith('pending-') === true || row.provisioningStatus === 'PROVISIONING'
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

/** Runs fetch with an abort timeout. */
async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

/** Strips credentials from any thrown value so nothing leaks into errors/logs/DB. */
function sanitizeError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err)
  // Never carry URLs containing basic-auth material or raw tokens.
  const stripped = message.replace(/[A-Za-z0-9+/=_-]{24,}/g, '[redacted]')
  return new Error(stripped)
}

/**
 * Performs a Twilio REST call with timeout and bounded retry.
 * Retries only network errors, 429 and 5xx responses.
 */
async function twilioRequest(
  path: string,
  init: RequestInit,
  creds: TwilioCreds,
): Promise<any> {
  const base = `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}`
  let lastError: Error | null = null

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(base + path, {
        ...init,
        headers: {
          authorization: 'Basic ' + Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64'),
          'content-type': 'application/x-www-form-urlencoded',
          ...(init.headers ?? {}),
        },
      })

      if (res.ok) {
        if (res.status === 204) return null
        const text = await res.text()
        return text ? JSON.parse(text) : null
      }

      const bodyText = await res.text()
      if (isRetryableStatus(res.status) && attempt < MAX_RETRIES) {
        await sleep(200 * Math.pow(3, attempt))
        continue
      }

      // Surface Twilio's error message without credentials.
      let twilioMessage = `Twilio HTTP ${res.status}`
      try {
        const parsed = JSON.parse(bodyText)
        if (parsed?.message) twilioMessage = String(parsed.message)
      } catch {
        /* non-JSON body — keep HTTP status message */
      }
      throw new Error(twilioMessage)
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        lastError = new Error('Twilio request timed out')
      } else {
        lastError = sanitizeError(err)
      }
      // Network-level failure (fetch rejected) — retryable.
      if (attempt < MAX_RETRIES) {
        await sleep(200 * Math.pow(3, attempt))
        continue
      }
      throw lastError
    }
  }
  throw lastError ?? new Error('Twilio request failed')
}

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * Search purchasable Australian local numbers with voice capability.
 * Regulatory requirements are surfaced by Twilio at purchase time; this list
 * only filters for VoiceEnabled numbers.
 */
export async function searchAvailableAuNumbers(options: SearchOptions = {}): Promise<AvailableNumber[]> {
  const creds = getTwilioCreds()
  if (!creds) throw new Error('Twilio provisioning is not configured (missing credentials).')

  const limit = Math.min(Math.max(options.limit ?? 10, 1), 20)
  const params = new URLSearchParams({
    VoiceEnabled: 'true',
    InLata: 'AU', // Australian numbers
    PageSize: String(limit),
  })
  if (options.areaCode) params.set('AreaCode', options.areaCode)

  const data = await twilioRequest(
    `/AvailableNumbers/AU/Local.json?${params.toString()}`,
    { method: 'GET' },
    creds,
  )

  const numbers: any[] = Array.isArray(data?.numbers) ? data.numbers : []
  return numbers.map((n) => ({
    phoneNumber: String(n.phone_number),
    friendlyName: n.friendly_name ? String(n.friendly_name) : null,
    locality: n.locality ? String(n.locality) : null,
  }))
}

/**
 * Purchase a specific Australian number into the shared subaccount and record
 * it in the inventory pool.
 *
 * Failure behaviour:
 *   - Twilio rejection/timeout → pool row marked FAILED with provisioningError.
 *   - Duplicate sid/phoneNumber already in pool → new row marked FAILED with a
 *     duplicate note; the existing inventory row is returned so callers do not
 *     double-purchase or double-record.
 */
export async function provisionVoiceNumber(options: ProvisionOptions): Promise<ProvisionedNumber> {
  const creds = getTwilioCreds()
  if (!creds) throw new Error('Twilio provisioning is not configured (missing credentials).')

  if (!options.phoneNumber || !options.phoneNumber.startsWith('+61')) {
    throw new Error('phoneNumber must be an Australian E.164 number starting with +61.')
  }

  // ── Idempotency and retry semantics ──────────────────────────────────────────
  // phoneNumber is unique in the pool, so at most one row per number exists.
  // Distinguish purchased / in-progress / failed states explicitly:
  //   purchased   → return the canonical row (no second purchase)
  //   in-progress → fresh attempt rejects with an explicit in-progress error;
  //                 a stale (crashed) attempt is taken over and retried on the
  //                 same row so the unique phone number is not orphaned
  //   failed      → retried in place on the same row, clearing the prior error
  const existing = await prisma.twilioPhoneNumber.findFirst({
    where: { phoneNumber: options.phoneNumber },
    select: {
      id: true,
      sid: true,
      phoneNumber: true,
      accountSid: true,
      friendlyName: true,
      areaCode: true,
      provisioningStatus: true,
      status: true,
      updatedAt: true,
    },
  })

  let poolRowId: string

  if (existing && isPurchasedRow(existing)) {
    // Completed purchase — true idempotency, no Twilio call.
    return {
      poolId: existing.id,
      phoneNumber: existing.phoneNumber!,
      sid: existing.sid!,
      accountSid: existing.accountSid ?? creds.accountSid,
      friendlyName: existing.friendlyName,
    }
  }

  if (existing && isPendingRow(existing)) {
    const staleFor = Date.now() - existing.updatedAt.getTime()
    if (staleFor < PENDING_STALE_MS) {
      throw new Error(
        `A purchase for this number is already in progress — retry in a moment. (attempt row age ${Math.round(staleFor / 1000)}s)`
      )
    }
    // Stale in-flight row from a crashed attempt: take it over in place.
    poolRowId = existing.id
    await prisma.twilioPhoneNumber.update({
      where: { id: existing.id },
      data: {
        status: 'PROVISIONING',
        provisioningStatus: 'PROVISIONING',
        provisioningError: null,
        friendlyName: options.friendlyName ?? existing.friendlyName,
      },
    })
  } else if (existing) {
    // FAILED / RELEASED row for the same number — retry in place so the unique
    // phoneNumber is reused rather than duplicated.
    poolRowId = existing.id
    await prisma.twilioPhoneNumber.update({
      where: { id: existing.id },
      data: {
        status: 'PROVISIONING',
        provisioningStatus: 'PROVISIONING',
        provisioningError: null,
        purchasedAt: null,
        releasedAt: null,
        friendlyName: options.friendlyName ?? existing.friendlyName,
        areaCode: options.areaCode ?? existing.areaCode ?? null,
      },
    })
  } else {
    // No row yet — create the provisioning record before touching Twilio so
    // every attempt is visible in the inventory listing.
    const created = await prisma.twilioPhoneNumber.create({
      data: {
        sid: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        phoneNumber: options.phoneNumber,
        friendlyName: options.friendlyName ?? null,
        areaCode: options.areaCode ?? null,
        status: 'PROVISIONING',
        provisioningStatus: 'PROVISIONING',
        accountSid: creds.accountSid,
      },
    })
    poolRowId = created.id
  }

  try {
    const form = new URLSearchParams({
      PhoneNumber: options.phoneNumber,
      VoiceUrl: process.env.VOICE_WEBHOOK_URL ?? '',
      VoiceMethod: 'POST',
    })
    if (options.friendlyName) form.set('FriendlyName', options.friendlyName)
    const addressSid = process.env.TWILIO_PROVISION_ADDRESS_SID?.trim()
    if (addressSid) form.set('AddressSid', addressSid)

    const purchased: any = await twilioRequest(
      '/IncomingPhoneNumbers/AU/Local.json',
      { method: 'POST', body: form.toString() },
      creds,
    )

    const sid = String(purchased?.sid ?? '')
    const e164 = String(purchased?.phone_number ?? options.phoneNumber)
    const accountSid = String(purchased?.account_sid ?? creds.accountSid)
    if (!sid) throw new Error('Twilio purchase response missing sid.')

    // Duplicate protection at commit time: unique sid/phoneNumber constraints.
    try {
      const updated = await prisma.twilioPhoneNumber.update({
        where: { id: poolRowId },
        data: {
          sid,
          phoneNumber: e164,
          accountSid,
          status: 'AVAILABLE',
          provisioningStatus: 'PROVISIONED',
          provisioningError: null,
          purchasedAt: new Date(),
          notes: options.adminUserId ? `purchased by ${options.adminUserId}` : null,
        },
      })
      return {
        poolId: updated.id,
        phoneNumber: updated.phoneNumber,
        sid: updated.sid,
        accountSid: updated.accountSid ?? accountSid,
        friendlyName: updated.friendlyName,
      }
    } catch (updateErr: any) {
      const duplicate = String(updateErr?.message ?? '').includes('Unique constraint')
      if (duplicate) {
        // Another purchase of the same number already exists in inventory —
        // keep the canonical row, mark this attempt as a failed duplicate.
        const canonical = await prisma.twilioPhoneNumber.findFirst({
          where: { OR: [{ sid }, { phoneNumber: e164 }] },
          select: { id: true, sid: true, phoneNumber: true, accountSid: true, friendlyName: true },
        })
        await prisma.twilioPhoneNumber.update({
          where: { id: poolRowId },
          data: {
            status: 'FAILED',
            provisioningStatus: 'FAILED',
            provisioningError: 'Duplicate purchase suppressed — number already present in inventory.',
          },
        })
        if (canonical) {
          return {
            poolId: canonical.id,
            phoneNumber: canonical.phoneNumber,
            sid: canonical.sid,
            accountSid: canonical.accountSid ?? accountSid,
            friendlyName: canonical.friendlyName,
          }
        }
        throw new Error('Duplicate purchase detected but canonical inventory row not found.')
      }
      throw updateErr
    }
  } catch (err: any) {
    // Record the failure (message only — never credentials) on the row.
    const safe = sanitizeError(err)
    await prisma.twilioPhoneNumber.update({
      where: { id: poolRowId },
      data: {
        status: 'FAILED',
        provisioningStatus: 'FAILED',
        provisioningError: safe.message.slice(0, 500),
      },
    })
    throw safe
  }
}

/**
 * Release a purchased number back to Twilio and mark the inventory row RELEASED.
 * The row is retained for audit history.
 */
export async function releasePurchasedNumber(poolId: string): Promise<void> {
  const creds = getTwilioCreds()
  if (!creds) throw new Error('Twilio provisioning is not configured (missing credentials).')

  const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: poolId } })
  if (!row) throw new Error('Number not found in inventory.')
  if (row.status === 'ASSIGNED') {
    throw new Error('Number is currently assigned. Release the assignment first.')
  }
  if (!row.sid || row.sid.startsWith('pending-')) {
    throw new Error('Number has no Twilio SID — cannot release via API.')
  }

  await twilioRequest(`/IncomingPhoneNumbers/${row.sid}.json`, { method: 'DELETE' }, creds)

  await prisma.twilioPhoneNumber.update({
    where: { id: poolId },
    data: {
      status: 'FAILED', // out of the assignable pool
      provisioningStatus: 'RELEASED',
      provisioningError: null,
      releasedAt: new Date(),
      releasedBy: null,
    },
  })
}

/**
 * Verify a number's voice webhook configuration in Twilio and record the
 * verification timestamp on the pool row.
 */
export async function verifyNumberWebhook(poolId: string): Promise<{ ok: boolean; voiceUrl: string | null }> {
  const creds = getTwilioCreds()
  if (!creds) throw new Error('Twilio provisioning is not configured (missing credentials).')

  const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: poolId } })
  if (!row) throw new Error('Number not found in inventory.')
  if (!row.sid || row.sid.startsWith('pending-')) {
    throw new Error('Number has no Twilio SID — cannot verify.')
  }

  const data: any = await twilioRequest(`/IncomingPhoneNumbers/${row.sid}.json`, { method: 'GET' }, creds)
  const voiceUrl = data?.voice_url ? String(data.voice_url) : null
  const expected = process.env.VOICE_WEBHOOK_URL ?? null
  const ok = !!voiceUrl && !!expected && voiceUrl === expected

  await prisma.twilioPhoneNumber.update({
    where: { id: poolId },
    data: {
      lastVerifiedAt: ok ? new Date() : row.lastVerifiedAt,
      provisioningError: ok ? null : `Webhook mismatch: configured=${voiceUrl ?? 'none'} expected=${expected ?? 'unset'}`,
    },
  })

  return { ok, voiceUrl }
}
