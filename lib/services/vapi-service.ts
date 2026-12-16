/**
 * Vapi Integration Service — one Vapi account serving all providers
 *
 * Imports shared-subaccount Twilio numbers into Vapi and configures inbound
 * assistant resolution so that a call to any DriveBook number is answered with
 * the correct provider's assistant, resolved at call time from the dialled
 * number. Server-side only; the VAPI_API_KEY never leaves this boundary and
 * never appears in persisted errors.
 *
 * Architecture (confirmed):
 *   - One Vapi account. No per-provider Vapi accounts.
 *   - Numbers are imported into Vapi as BYO Twilio numbers using the shared
 *     subaccount credentials.
 *   - Each imported number is configured with an assistantRequest webhook URL
 *     pointing at DriveBook. On each inbound call Vapi POSTs call context to
 *     that URL; DriveBook resolves the provider from the dialled number and
 *     returns that provider's assistant configuration. This keeps provider
 *     business context out of Vapi's stored assistants and makes suspension
 *     effective immediately (returning an error makes Vapi decline routing).
 */

import { prisma } from '@/lib/prisma'

// ── Credential access (never exposed) ─────────────────────────────────────────

function getVapiConfig(): { apiKey: string; baseUrl: string } | null {
  const apiKey = process.env.VAPI_API_KEY?.trim()
  if (!apiKey) return null
  const baseUrl = (process.env.VAPI_BASE_URL?.trim() || 'https://api.vapi.ai').replace(/\/$/, '')
  return { apiKey, baseUrl }
}

export function vapiConfigured(): boolean {
  return getVapiConfig() !== null
}

/** URL Vapi calls on every inbound call to resolve the answering assistant. */
export function assistantRequestUrl(): string | null {
  return process.env.VOICE_ASSISTANT_REQUEST_URL?.trim() || null
}

// ── Result types ──────────────────────────────────────────────────────────────

export interface ImportedVapiNumber {
  vapiPhoneNumberId: string
  poolId: string
}

// ── HTTP plumbing with timeout and retry ──────────────────────────────────────

const REQUEST_TIMEOUT_MS = 10_000
const MAX_RETRIES = 2

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function sanitizeError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err)
  return new Error(message.replace(/[A-Za-z0-9+/=_-]{24,}/g, '[redacted]'))
}

async function vapiRequest(
  path: string,
  init: RequestInit,
): Promise<any> {
  const cfg = getVapiConfig()
  if (!cfg) throw new Error('Vapi integration is not configured (missing VAPI_API_KEY).')

  let lastError: Error | null = null

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      let res: Response
      try {
        res = await fetch(cfg.baseUrl + path, {
          ...init,
          signal: controller.signal,
          headers: {
            authorization: `Bearer ${cfg.apiKey}`,
            'content-type': 'application/json',
            ...(init.headers ?? {}),
          },
        })
      } finally {
        clearTimeout(timer)
      }

      if (res.ok) {
        if (res.status === 204) return null
        const text = await res.text()
        return text ? JSON.parse(text) : null
      }

      const bodyText = await res.text()
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
        await sleep(200 * Math.pow(3, attempt))
        continue
      }

      let vapiMessage = `Vapi HTTP ${res.status}`
      try {
        const parsed = JSON.parse(bodyText)
        const m = parsed?.message ?? parsed?.error?.message ?? parsed?.msg
        if (m) vapiMessage = String(m)
      } catch {
        /* keep status message */
      }
      throw new Error(vapiMessage)
    } catch (err: any) {
      lastError = err?.name === 'AbortError' ? new Error('Vapi request timed out') : sanitizeError(err)
      if (attempt < MAX_RETRIES) {
        await sleep(200 * Math.pow(3, attempt))
        continue
      }
      throw lastError
    }
  }
  throw lastError ?? new Error('Vapi request failed')
}

// ── Number import and configuration ───────────────────────────────────────────

/**
 * Import a Twilio number (owned by the shared DriveBook subaccount) into the
 * single Vapi account and point it at DriveBook's assistant-request endpoint.
 * Persists the returned Vapi phone-number ID on the pool row and advances the
 * provisioning status to VAPI_LINKED.
 *
 * Failure handling: any import or configuration error marks the pool row FAILED
 * with provisioningError and rethrows (message only — never the API key).
 */
export async function importTwilioNumberIntoVapi(poolId: string): Promise<ImportedVapiNumber> {
  const requestUrl = assistantRequestUrl()
  if (!requestUrl) {
    throw new Error('VOICE_ASSISTANT_REQUEST_URL is not configured — cannot set assistant resolution.')
  }

  const creds = {
    sid: process.env.TWILIO_SUBACCOUNT_SID?.trim() || process.env.TWILIO_ACCOUNT_SID?.trim(),
    token: process.env.TWILIO_SUBACCOUNT_AUTH_TOKEN?.trim() || process.env.TWILIO_AUTH_TOKEN?.trim(),
  }
  if (!creds.sid || !creds.token) {
    throw new Error('Twilio shared subaccount credentials are required to import a number into Vapi.')
  }

  const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: poolId } })
  if (!row) throw new Error('Number not found in inventory.')
  if (!row.phoneNumber) throw new Error('Pool row has no phone number to import.')
  if (!row.sid || row.sid.startsWith('pending-')) {
    throw new Error('Pool row has no Twilio SID — import only purchased numbers.')
  }

  try {
    const created: any = await vapiRequest('/phone-number', {
      method: 'POST',
      body: JSON.stringify({
        provider: 'twilio-number',
        number: row.phoneNumber,
        twilioAccountSid: creds.sid,
        twilioAuthToken: creds.token,
        // Property compatibility: current Vapi surfaces configure the inbound
        // assistant-resolution server either as `assistantRequestUrl` (legacy
        // phone-number property) or via a `server: { url }` object. Both are
        // sent so whichever surface accepts the import wires the webhook; the
        // verify path accepts either representation. Live-API confirmation
        // with a real imported number remains a deployment prerequisite.
        assistantRequestUrl: requestUrl,
        server: { url: requestUrl },
      }),
    })

    const vapiId = String(created?.id ?? '')
    if (!vapiId) throw new Error('Vapi import response missing phone-number id.')

    await prisma.twilioPhoneNumber.update({
      where: { id: poolId },
      data: {
        vapiPhoneNumberId: vapiId,
        provisioningStatus: 'VAPI_LINKED',
        provisioningError: null,
      },
    })

    return { vapiPhoneNumberId: vapiId, poolId }
  } catch (err: any) {
    const safe = sanitizeError(err)
    await prisma.twilioPhoneNumber.update({
      where: { id: poolId },
      data: {
        // Record the failure in provisioning metadata only. Pool status is
        // deliberately untouched: a best-effort link failure must not demote an
        // already-assigned number out of the ASSIGNED state.
        provisioningStatus: 'FAILED',
        provisioningError: safe.message.slice(0, 500),
      },
    })
    throw safe
  }
}

/**
 * Verify a number's routing configuration inside Vapi — confirms the Vapi
 * phone-number record exists and still points at DriveBook's assistant-request
 * URL. Returns { ok, assistantRequestUrl } without exposing credentials.
 */
export async function verifyVapiRouting(poolId: string): Promise<{
  ok: boolean
  vapiPhoneNumberId: string
  assistantRequestUrl: string | null
}> {
  const row = await prisma.twilioPhoneNumber.findUnique({ where: { id: poolId } })
  if (!row?.vapiPhoneNumberId) {
    throw new Error('Number has no Vapi phone-number ID — import it into Vapi first.')
  }

  const data: any = await vapiRequest(`/phone-number/${row.vapiPhoneNumberId}`, { method: 'GET' })
  // Accept either representation of the assistant-resolution server URL:
  // legacy `assistantRequestUrl` or the current `server: { url }` object.
  const configured =
    (data?.assistantRequestUrl ? String(data.assistantRequestUrl) : null) ??
    (data?.server?.url ? String(data.server.url) : null)
  const expected = assistantRequestUrl()

  const ok = !!configured && !!expected && configured === expected

  await prisma.twilioPhoneNumber.update({
    where: { id: poolId },
    data: {
      lastVerifiedAt: ok ? new Date() : row.lastVerifiedAt,
      provisioningError: ok
        ? null
        : `Vapi routing mismatch: configured=${configured ?? 'none'} expected=${expected ?? 'unset'}`,
    },
  })

  return { ok, vapiPhoneNumberId: row.vapiPhoneNumberId, assistantRequestUrl: configured }
}
