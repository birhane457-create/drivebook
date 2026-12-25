/**
 * POST /api/voice/assistant-request
 *
 * Inbound assistant-resolution endpoint for Vapi.
 *
 * Vapi calls this URL (configured as assistantRequestUrl on every imported
 * DriveBook number) at the start of each inbound call. DriveBook resolves the
 * dialled DriveBook number, loads that provider's business context at runtime,
 * and returns the assistant configuration Vapi should answer the call with.
 *
 * Why runtime resolution instead of stored per-provider assistants in Vapi:
 *   - One Vapi account serves all providers (confirmed architecture).
 *   - Provider context (greeting, FAQ, hours, allowed actions) lives in
 *     BusinessAIConfig and can change between calls.
 *   - Suspension and ineligibility take effect on the very next call because
 *     this endpoint declines routing when the provider is not fully eligible.
 *
 * Auth: voice service authentication (X-API-Key or X-Vapi-Secret).
 *
 * Response contract:
 *   200 — { assistant: { ...provider-specific assistant config... } }
 *   401/403 — auth failures
 *   404 — number unknown or provider not eligible for live answering
 *         (suspended line, inactive business, missing config/capabilities)
 *
 * Latency: a single Prisma query resolves number → provider → voice line →
 * business → config → capabilities, keeping well inside Vapi's assistant-request
 * timeout window.
 */

import { NextRequest, NextResponse } from 'next/server'
import { authenticateVoiceService } from '@/lib/middleware/voiceServiceAuth'
import { prisma } from '@/lib/prisma'
import { filterPhoneToolManifest } from '@/lib/voice/phone-tool-policy.js'

export const dynamic = 'force-dynamic'

/**
 * Extracts the dialled DriveBook number from a Vapi assistant-request payload.
 *
 * Vapi's documented server-event body nests the call context inside a
 * `message` object — e.g. { message: { phoneNumber: { number: '+61…' } } } or
 * { message: { call: { to: '+61…' } } } — while some API surfaces also emit
 * top-level shorthand. Every candidate below accepts either a plain string or
 * an object carrying { number } / { phoneNumber }, matching the shapes the
 * hybrid voice service already reads (message.phoneNumber?.number,
 * message.call?.phoneNumber?.number).
 */
function normalizeNumberValue(v: any): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim()
  if (v && typeof v === 'object') {
    const nested = v.number ?? v.phoneNumber
    if (typeof nested === 'string' && nested.trim()) return nested.trim()
  }
  return null
}

function extractDialedNumber(body: any): string | null {
  // Destination fields only — `from` identifies the caller, never the line.
  const candidates: any[] = [
    body?.phoneNumber,
    body?.to,
    body?.message?.phoneNumber,
    body?.message?.to,
    body?.message?.call?.to,
    body?.message?.call?.phoneNumber,
  ]
  for (const c of candidates) {
    const n = normalizeNumberValue(c)
    if (n) return n
  }
  return null
}

/** Builds the assistant system prompt from the provider's business config. */
function buildSystemPrompt(cfg: {
  businessName: string
  description: string | null
  openingHours: string | null
  faq: { question: string; answer: string }[]
}): string {
  const lines: string[] = []
  lines.push(`You are the AI phone receptionist for ${cfg.businessName}.`)
  if (cfg.description) lines.push(`Business context: ${cfg.description}`)
  if (cfg.openingHours) lines.push(`Opening hours: ${cfg.openingHours}`)
  if (cfg.faq?.length) {
    lines.push('Frequently asked questions:')
    for (const f of cfg.faq) lines.push(`Q: ${f.question}\nA: ${f.answer}`)
  }
  lines.push('Answer concisely, stay factual, and never invent policies or prices not stated above.')
  return lines.join('\n')
}

// ── Executable receptionist tools ─────────────────────────────────────────────
//
// These schemas are filtered through a shared fail-closed phone policy before
// being exposed to Vapi. Booking mutations and customer/payment detail reads
// stay unavailable on the phone channel; the provider-scoped callback tool
// lodges a follow-up request the provider must answer.

interface VapiFunctionTool {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): VapiFunctionTool {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: { type: 'object', properties, required, additionalProperties: false },
    },
  }
}

const REQUEST_CALLBACK_TOOL: VapiFunctionTool = tool(
  'requestCallback',
  'Lodge a callback or quote request. First confirm the caller\'s name, the number to call back, and the reason (including any quote details), and obtain their explicit agreement to be contacted. Report success only when the result contains saved: true. Never claim that a quote, booking, callback, or payment has been confirmed; the provider will follow up.',
  {
    callerName: { type: 'string', maxLength: 120 },
    callbackNumber: { type: 'string', description: 'The confirmed number to call back.' },
    reason: { type: 'string', maxLength: 600 },
    preferredTime: { type: 'string', maxLength: 120 },
  },
  ['callerName', 'callbackNumber', 'reason']
)

const LOOKUP_BOOKINGS_TOOL: VapiFunctionTool = tool(
  'lookupBookings',
  'Look up an existing booking for the caller using their phone number.',
  { studentPhone: { type: 'string' } },
  ['studentPhone']
)

const CREATE_BOOKING_TOOL: VapiFunctionTool = tool(
  'createBooking',
  'Create a new booking for the caller after confirming their name, contact number and the requested date and time.',
  {
    studentName: { type: 'string' },
    studentPhone: { type: 'string' },
    studentEmail: { type: 'string' },
    date: { type: 'string', description: 'YYYY-MM-DD' },
    time: { type: 'string', description: 'HH:mm (24-hour)' },
    durationMinutes: { type: 'number' },
    notes: { type: 'string' },
  },
  ['studentName', 'studentPhone', 'date', 'time']
)

const RESCHEDULE_BOOKING_TOOL: VapiFunctionTool = tool(
  'rescheduleBooking',
  'Reschedule an existing booking to a new date and time after confirming the booking identity with the caller.',
  {
    id: { type: 'string', description: 'Booking identifier from lookupBookings.' },
    newDate: { type: 'string', description: 'YYYY-MM-DD' },
    newTime: { type: 'string', description: 'HH:mm (24-hour)' },
  },
  ['id', 'newDate', 'newTime']
)

const CANCEL_BOOKING_TOOL: VapiFunctionTool = tool(
  'cancelBooking',
  'Cancel an existing booking after confirming the booking identity and the cancellation reason with the caller.',
  { id: { type: 'string', description: 'Booking identifier from lookupBookings.' }, reason: { type: 'string' } },
  ['id']
)

const GET_CANCELLATION_POLICY_TOOL: VapiFunctionTool = tool(
  'getCancellationPolicy',
  'Read the applicable cancellation policy before cancelling a booking.',
  { id: { type: 'string' } },
  ['id']
)

const GET_PAYMENT_STATUS_TOOL: VapiFunctionTool = tool(
  'getPaymentStatus',
  'Read the payment status of an existing booking.',
  { id: { type: 'string' } },
  ['id']
)

/** Maps a provider's allowed actions to the executable hybrid tools to expose. */
function buildExecutableTools(allowedActions: string[], trustedProviderId: string): VapiFunctionTool[] {
  const tools: VapiFunctionTool[] = [REQUEST_CALLBACK_TOOL]
  const has = (a: string) => allowedActions.includes(a)

  if (has('book')) tools.push(CREATE_BOOKING_TOOL, LOOKUP_BOOKINGS_TOOL)
  if (has('reschedule')) tools.push(RESCHEDULE_BOOKING_TOOL, LOOKUP_BOOKINGS_TOOL)
  if (has('cancel')) tools.push(CANCEL_BOOKING_TOOL, GET_CANCELLATION_POLICY_TOOL, LOOKUP_BOOKINGS_TOOL)
  if (has('payment')) tools.push(GET_PAYMENT_STATUS_TOOL)
  // 'quote' and 'message' surface through requestCallback: the callback record
  // captures quote details or a message; no separate quote tool exists in the
  // hybrid registry, and none is invented here.

  return filterPhoneToolManifest(tools, trustedProviderId)
}

export async function POST(req: NextRequest) {
  const auth = authenticateVoiceService(req)
  if (!auth.authenticated) return auth.response!

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const dialed = extractDialedNumber(body)
  if (!dialed) {
    return NextResponse.json({ error: 'Dialled number missing from request' }, { status: 400 })
  }

  // Single query resolving number → assignment → provider → line → business.
  const record = await prisma.twilioPhoneNumber.findFirst({
    where: { phoneNumber: dialed },
    select: {
      id: true,
      status: true,
      isQuarantined: true,
      provisioningStatus: true,
      provider: {
        select: {
          id: true,
          name: true,
          isActive: true,
          voiceLine: { select: { phoneNumber: true, voiceLineStatus: true } },
          business: {
            select: {
              id: true,
              name: true,
              isActive: true,
              aiConfig: {
                select: {
                  greetingScript: true,
                  businessDescription: true,
                  openingHours: true,
                  personality: true,
                  allowedActions: true,
                  faq: true,
                },
              },
              capabilities: { select: { aiReceptionist: true, voiceLine: true } },
            },
          },
        },
      },
    },
  })

  // Unknown number — decline routing without leaking inventory details.
  if (!record) {
    console.warn(`[assistant-request] No inventory number matches dialled value`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Pool-level gates: must be assigned, not quarantined, and Twilio/Vapi-ready.
  if (record.status !== 'ASSIGNED' || record.isQuarantined) {
    console.warn(`[assistant-request] Number not live (status=${record.status}, quarantined=${record.isQuarantined})`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (record.provisioningStatus !== 'VAPI_LINKED') {
    console.warn(`[assistant-request] Number not Vapi-linked (provisioningStatus=${record.provisioningStatus})`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const provider = record.provider
  if (!provider) {
    console.warn(`[assistant-request] Assigned number has no provider`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Suspended or missing line declines routing immediately.
  if (!provider.voiceLine?.phoneNumber || provider.voiceLine.voiceLineStatus !== 'ACTIVE') {
    console.warn(`[assistant-request] Provider voice line not ACTIVE (status=${provider.voiceLine?.voiceLineStatus ?? 'NONE'})`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Provider-level eligibility mirrors the assignment gates.
  if (!provider.isActive) {
    console.warn(`[assistant-request] Provider inactive`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const business = provider.business
  if (!business?.isActive) {
    console.warn(`[assistant-request] Business missing or inactive`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const aiConfig = business.aiConfig
  if (!aiConfig) {
    console.warn(`[assistant-request] No AI configuration for business`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const caps = business.capabilities
  if (!caps?.aiReceptionist || !caps?.voiceLine) {
    console.warn(`[assistant-request] Capabilities missing or disabled`)
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Build the assistant payload from the provider's live configuration.
  const faqEntries = Array.isArray(aiConfig.faq)
    ? (aiConfig.faq as { question: string; answer: string }[]).slice(0, 20)
    : []

  const allowedActions = Array.isArray(aiConfig.allowedActions)
    ? (aiConfig.allowedActions as string[])
    : []

  const personality = aiConfig.personality === 'concise' ? 'concise'
    : aiConfig.personality === 'professional' ? 'professional'
    : 'friendly'

  const systemPrompt = buildSystemPrompt({
    businessName: business.name || provider.name,
    description: aiConfig.businessDescription ?? null,
    openingHours: aiConfig.openingHours ?? null,
    faq: faqEntries,
  }) + '\n\nPhone action safety: You may answer general business questions from this supplied context, and you may lodge a callback or quote request by confirming the caller\'s name, contact number, reason, and their agreement to be contacted. Do not look up individual bookings or payment details, create or change bookings, or claim that any booking, payment, quote, or callback has been confirmed. Booking and payment requests must be directed to the provider’s approved customer channel.'

  const firstMessage =
    aiConfig.greetingScript?.trim() ||
    `Thank you for calling ${business.name || provider.name}. How can I help you today?`

  // Usage visibility — count only calls this endpoint actually resolves with an
  // assistant. A counter failure must never break call resolution, so it is
  // best-effort with server-side logging only.
  try {
    await prisma.twilioPhoneNumber.update({
      where: { id: record.id },
      data: { answeredCalls: { increment: 1 }, lastCallAt: new Date() },
    })
  } catch (counterErr) {
    console.error('[assistant-request] usage counter update failed:', counterErr)
  }

  return NextResponse.json({
    assistant: {
      firstMessage,
      maxDurationSeconds: 600,
      silenceTimeoutSeconds: 30,
      model: {
        provider: 'openai',
        model: 'gpt-4o-mini',
        messages: [{ role: 'system', content: systemPrompt }],
        temperature: personality === 'concise' ? 0.3 : 0.6,
        // Candidate schemas are filtered by the shared fail-closed phone policy.
        // Provider allowedActions cannot override the Core verification gates.
        tools: buildExecutableTools(allowedActions, provider.id),
      },
      voice: { provider: '11labs', voiceId: 'australian_female_warm' },
      // Secondary guardrail: restates permitted actions alongside the tools.
      analysisPlan: {
        summaryPlan: {
          messages: [
            { role: 'system', content: 'Answer general business questions from the supplied provider context. Callback and quote requests may be lodged after confirming the caller\'s details and consent. Individual booking and payment lookups, booking changes, and confirmation claims are unavailable by phone.' },
          ],
        },
      },
    },
  })
}
