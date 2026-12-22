import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const root = process.cwd()
const manifest = JSON.parse(readFileSync(path.join(root, 'drivebook-hybrid/config/vapi-assistant-runtime.json'), 'utf8'))
const serverSource = readFileSync(path.join(root, 'drivebook-hybrid/server.js'), 'utf8')
const bookingLookupSource = readFileSync(path.join(root, 'app/api/bookings/lookup/route.ts'), 'utf8')
const authSource = readFileSync(path.join(root, 'drivebook-hybrid/middleware/auth.js'), 'utf8')
const webhookAuthSource = readFileSync(path.join(root, 'drivebook-hybrid/utils/vapi-webhook-auth.js'), 'utf8')
const promptSource = readFileSync(path.join(root, 'drivebook-hybrid/VAPI_SYSTEM_PROMPT.md'), 'utf8')
const promptBuilderSource = readFileSync(path.join(root, 'drivebook-hybrid/scripts/build-vapi-prompt.js'), 'utf8')
const aiInstructions = readFileSync(path.join(root, 'drivebook-hybrid/ai-instructions.md'), 'utf8')
const guide = readFileSync(path.join(root, 'drivebook-hybrid/docs/AI_VOICE_RECEPTIONIST_GUIDE.md'), 'utf8')
const { PHONE_TOOL_POLICIES } = require('../drivebook-hybrid/utils/phone-tool-policy') as {
  PHONE_TOOL_POLICIES: Record<string, Record<string, unknown>>
}
const { DIRECT_MUTATION_TOOLS, PREPARE_TOOL_ACTIONS } = require('../drivebook-hybrid/services/phone-confirmation-orchestrator') as {
  DIRECT_MUTATION_TOOLS: Set<string>
  PREPARE_TOOL_ACTIONS: Record<string, string>
}

function dispatchNames() {
  const block = serverSource.match(/const TOOL_DISPATCH = \{([\s\S]*?)\n\};/)
  if (!block) throw new Error('TOOL_DISPATCH declaration is missing.')
  return [...block[1].matchAll(/^\s*([A-Za-z][A-Za-z0-9]*):\s*\{/gm)].map(match => match[1]).sort()
}

function schemaPropertyNames(value: unknown): string[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(schemaPropertyNames)
  const record = value as Record<string, unknown>
  const ownProperties = record.properties && typeof record.properties === 'object'
    ? Object.keys(record.properties as Record<string, unknown>)
    : []
  return [...ownProperties, ...Object.values(record).flatMap(schemaPropertyNames)]
}

describe('canonical Vapi runtime manifest', () => {
  it('uses one authoritative prompt source and keeps the legacy guide clearly non-authoritative', () => {
    expect(manifest.sourceFiles.systemPrompt).toBe('drivebook-hybrid/VAPI_SYSTEM_PROMPT.md')
    expect(promptBuilderSource).toContain("'VAPI_SYSTEM_PROMPT.md'")
    expect(promptSource).toContain('press 1 to confirm or 2 to decline')
    expect(aiInstructions).toContain('NON-AUTHORITATIVE')
    expect(guide).toContain('NON-AUTHORITATIVE')
    expect(guide).not.toContain('Use `ai-instructions.md` for the endpoint workflow')
  })

  it('subscribes to every event handled by the webhook and uses the static shared-assistant contract', () => {
    expect(manifest.server.assistantServerMessages).toEqual(expect.arrayContaining([
      'tool-calls', 'conversation-update', 'status-update',
    ]))
    expect(manifest.server.routeHandledEvents).toEqual(expect.arrayContaining([
      'assistant-request', 'tool-calls', 'conversation-update', 'status-update',
    ]))
    expect(manifest.server.assistantServerMessages).not.toContain('assistant-request')
    expect(manifest.server.assistantRequest.requiredForStaticPhoneNumberAssistant).toBe(false)
    expect(manifest.server.timeoutSeconds).toBe(20)
    expect(serverSource).toContain("eventType === 'assistant-request'")
    expect(serverSource).toContain("eventType === 'tool-calls'")
    expect(serverSource).toContain("eventType === 'conversation-update'")
    expect(serverSource).toContain("eventType === 'status-update'")
    expect(manifest.assistantSelection.mode).toBe('static-shared-assistant')
    expect(manifest.assistantSelection.assistantIdEnvironmentVariable).toBe('VAPI_ASSISTANT_ID')
    expect(manifest.assistantSelection.providerSpecificAssistantSelection).toBe(false)
    expect(manifest.server.vapiAssistantFieldPaths).toEqual({
      url: 'assistant.server.url',
      credentialId: 'assistant.server.credentialId',
      messages: 'assistant.serverMessages',
      tools: 'assistant.model.tools',
      keypad: 'assistant.keypadInputPlan',
    })
    expect(manifest.server.toolDefinitionProjection).toContain('type=function')
  })

  it('requires direct keypad metadata and the local webhook-auth header', () => {
    expect(manifest.keypadInputPlan).toEqual({
      enabled: true,
      timeoutSeconds: 2,
      delimiters: ['#'],
      triggerResponseEnabled: false,
    })
    expect(authSource).toContain('createVerifyVapiSecret(config)')
    expect(webhookAuthSource).toContain("req.headers['x-vapi-secret']")
    expect(serverSource.indexOf('app.use(verifyVapiSecret)')).toBeLessThan(serverSource.indexOf("app.post('/', async"))
  })

  it('matches assistant tools, blocked tools, and internal tools exactly to the local server and policy allowlists', () => {
    const assistantNames = manifest.tools.map((tool: { name: string }) => tool.name)
    const blockedNames = manifest.blockedLegacyMutationTools as string[]
    const internalNames = manifest.internalOnlyTools as string[]
    const allManifestNames = [...assistantNames, ...blockedNames, ...internalNames].sort()

    expect(new Set(allManifestNames).size).toBe(allManifestNames.length)
    expect(allManifestNames).toEqual(dispatchNames())
    expect(allManifestNames).toEqual(Object.keys(PHONE_TOOL_POLICIES).sort())
    expect(assistantNames).not.toContain('healthCheck')
    expect(internalNames).toEqual(['healthCheck'])
    expect([...blockedNames].sort()).toEqual([...DIRECT_MUTATION_TOOLS].sort())
    for (const name of DIRECT_MUTATION_TOOLS) expect(assistantNames).not.toContain(name)

    const identityAndAuthorityPropertyNames = new Set([
      'providerId', 'provider_id', 'instructorId', 'instructor_id', 'businessId', 'business_id',
      'assignedTo', 'calledNumber', 'phoneNumber', 'trustedProviderId', 'trustedLineId',
      'price', 'priceMinorUnits', 'currency', 'pickupValidated', 'confirmed',
      'proposalId', 'proposalFingerprint',
    ])
    for (const name of schemaPropertyNames(manifest.tools.map((tool: { parameters: unknown }) => tool.parameters))) {
      expect(identityAndAuthorityPropertyNames.has(name)).toBe(false)
    }

    const bookingTool = manifest.tools.find((tool: { name: string }) => tool.name === 'prepareBookingProposal')
    expect(bookingTool?.parameters.required).toEqual(expect.arrayContaining([
      'timezone', 'scheduledBookings', 'packageType', 'registrationType',
    ]))
    expect(bookingTool?.parameters.properties.scheduledBookings.minItems).toBeGreaterThan(0)
    const executeTool = manifest.tools.find((tool: { name: string }) => tool.name === 'executeConfirmedProposal')
    expect(executeTool?.parameters.properties).toEqual({})
    expect(executeTool?.parameters.additionalProperties).toBe(false)
    expect(manifest.deploymentGates.join(' ')).toContain('core proposal and confirmation APIs')
    const callback = manifest.tools.find((tool: { name: string }) => tool.name === 'submitPhoneCallback')
    expect(callback?.parameters.required).toEqual(['callerName', 'callbackNumber', 'reason', 'callerAgreed'])
    expect(callback?.parameters.properties.callerAgreed).toEqual({ type: 'boolean', const: true })
    expect(callback?.description).toContain('clear affirmative agreement')
    expect(manifest.deploymentGates.join(' ')).toContain('phone callback tool')
    expect(serverSource).toContain("submitPhoneCallback:          { method: 'POST', targetPath: '/api/voice/receptionist/callbacks' }")
    expect(PHONE_TOOL_POLICIES.submitPhoneCallback).toEqual({ phoneCallback: true, action: 'message' })

    for (const tool of manifest.tools) {
      expect(tool.parameters.type).toBe('object')
      expect(tool.parameters.additionalProperties).toBe(false)
      expect(tool).not.toHaveProperty('server')
    }
  })

  it('routes every proposal and execution tool through the confirmation orchestrator', () => {
    expect(Object.keys(PREPARE_TOOL_ACTIONS).sort()).toEqual([
      'prepareBookingProposal', 'prepareCancellationProposal', 'prepareRescheduleProposal',
    ])
    for (const name of [...Object.keys(PREPARE_TOOL_ACTIONS), 'executeConfirmedProposal', ...DIRECT_MUTATION_TOOLS]) {
      expect(serverSource).toContain(`if (policy.confirmationWorkflow || DIRECT_MUTATION_TOOLS.has(toolName))`)
      expect(serverSource).toContain('return phoneConfirmation.dispatchToolCall(toolName, args, message, toolCallId)')
      expect(PHONE_TOOL_POLICIES[name]).toBeDefined()
    }
    expect(serverSource).toContain("app.use(verifyVapiSecret)")
    expect(serverSource).toContain('if (policy.phoneCallback)')
    expect(serverSource).toContain('return phoneCallback.dispatchToolCall(args, message, toolCallId)')
  })

  it('matches availability and booking lookup schemas to the dispatcher contracts', () => {
    const slots = manifest.tools.find((tool: { name: string }) => tool.name === 'getAvailableSlots')
    expect(slots?.parameters.properties.purpose.enum).toEqual(['book', 'cancel', 'reschedule'])
    expect(slots?.description).toContain('booking, cancellation, or rescheduling')

    const lookup = manifest.tools.find((tool: { name: string }) => tool.name === 'lookupBookings')
    expect(lookup?.parameters.required).toEqual(['phone', 'purpose', 'verificationToken'])
    expect(lookup?.parameters.properties.phone.minLength).toBe(1)
    expect(bookingLookupSource).toContain("Phone number is required")
  })

  it('maps payment summary to the existing summary endpoint and translates its token argument', () => {
    const summary = manifest.tools.find((tool: { name: string }) => tool.name === 'getPaymentSummary')
    expect(summary?.description).toContain('payment summary')
    expect(serverSource).toContain("getPaymentSummary:            { method: 'GET',  targetPath: '/api/public/bookings/:id/payment-summary'")
    expect(serverSource).toContain("queryTokenField: 'paymentToken', queryTokenName: 'token'")
    expect(serverSource).toContain("encodeURIComponent(dispatch.queryTokenName || 'token')")
  })

  it('retains old provider-search names as compatibility tools without allowing provider switching', () => {
    const compatibilityNames = manifest.tools
      .filter((tool: { compatibility?: string }) => tool.compatibility === 'legacy-provider-scoped-search')
      .map((tool: { name: string }) => tool.name)
      .sort()
    expect(compatibilityNames).toEqual([
      'findInstructors', 'getInstructorRecommendations', 'searchInstructorsByLocation',
    ])
    expect(promptSource).toContain('Do not search for, compare, select, or switch to another provider')
  })
})
