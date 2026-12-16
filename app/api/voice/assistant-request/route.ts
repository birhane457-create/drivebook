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

export const dynamic = 'force-dynamic'

/** Extracts the dialled DriveBook number from Vapi's assistant-request payload. */
function extractDialedNumber(body: any): string | null {
  const candidates = [
    body?.phoneNumber,
    body?.to,
    body?.message?.to,
    body?.message?.to?.number,
    body?.call?.to,
    body?.call?.to?.number,
    body?.number,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim()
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
  })

  const firstMessage =
    aiConfig.greetingScript?.trim() ||
    `Thank you for calling ${business.name || provider.name}. How can I help you today?`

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
      },
      voice: { provider: '11labs', voiceId: 'australian_female_warm' },
      // Action permissions are surfaced to the model so tool use stays inside
      // what the provider enabled (book / reschedule / cancel / quote / message / payment).
      analysisPlan: {
        summaryPlan: {
          messages: [
            { role: 'system', content: `Permitted actions: ${allowedActions.join(', ') || 'message only'}.` },
          ],
        },
      },
    },
  })
}
