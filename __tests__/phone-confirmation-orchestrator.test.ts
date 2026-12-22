import { describe, expect, it, vi } from 'vitest'
import {
  createPhoneConfirmationOrchestrator,
  parseVapiKeypadDecision,
} from '../drivebook-hybrid/services/phone-confirmation-orchestrator.js'
import { createCorePhoneConfirmationClient, CORE_CONFIRMATION_PATHS } from '../drivebook-hybrid/services/core-phone-confirmation-client.js'
import type {
  AuthoritativePhoneExecutionResult,
  DirectCallerDecisionEvent,
  DurablePhoneProposal,
  PreparePhoneProposalRequest,
  PhoneConfirmationAuthority,
  PhoneProposalAction,
  PhoneProposalDecisionReceipt,
} from '../drivebook-hybrid/services/phone-confirmation-contract'

const CALL_ID = 'call_9M2x-test'
const CALLED_NUMBER = '+61412345678'
const EVENT_AT = new Date(Date.now() - 1000).toISOString()

function vapiKeypad(digit: string, overrides: Record<string, unknown> = {}) {
  return {
    type: 'conversation-update',
    timestamp: EVENT_AT,
    phoneNumber: { number: CALLED_NUMBER },
    call: { id: CALL_ID },
    messages: [{
      role: 'user',
      message: `User's Keypad Entry: ${digit}`,
      metadata: { keypadEntry: true },
    }],
    ...overrides,
  }
}

function proposal(action: PhoneProposalAction = 'book', overrides: Partial<DurablePhoneProposal> = {}): DurablePhoneProposal {
  return {
    proposalId: 'proposal-opaque-123',
    providerId: 'provider-server-resolved',
    callId: CALL_ID,
    calledNumber: CALLED_NUMBER,
    action,
    proposalFingerprint: 'a'.repeat(64),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    summary: 'One 60-minute lesson on 22 December at 10:00 AWST for $123.00.',
    snapshot: {
      action,
      customerReference: 'customer-server-resolved',
      customerFingerprint: 'customer-contact-binding',
      servicePackageFingerprint: 'package-service-binding',
      priceMinorUnits: 12300,
      currency: 'AUD',
      slot: { startAt: '2026-12-22T02:00:00.000Z', endAt: '2026-12-22T03:00:00.000Z', timezone: 'Australia/Perth' },
      originalSlot: null,
      locationFingerprint: 'location-binding',
      bookingReference: null,
      cancellationTermsFingerprint: null,
    },
    ...overrides,
  }
}

function decisionReceipt(
  event: DirectCallerDecisionEvent,
  status: PhoneProposalDecisionReceipt['status'] = 'confirmed',
  overrides: Partial<PhoneProposalDecisionReceipt> = {},
): PhoneProposalDecisionReceipt {
  return {
    source: 'vapi-keypad',
    status,
    proposalId: 'proposal-opaque-123',
    providerId: 'provider-server-resolved',
    callId: event.callId,
    calledNumber: event.calledNumber,
    action: 'book',
    proposalFingerprint: 'a'.repeat(64),
    eventId: event.eventId,
    decision: event.decision,
    decidedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  }
}

function executionResult(overrides: Partial<AuthoritativePhoneExecutionResult> = {}): AuthoritativePhoneExecutionResult {
  const p = proposal()
  const eventId = 'b'.repeat(64)
  return {
    status: 'executed',
    proposal: p,
    confirmation: {
      source: 'vapi-keypad',
      status: 'confirmed',
      proposalId: p.proposalId,
      providerId: p.providerId,
      callId: p.callId,
      calledNumber: p.calledNumber,
      action: p.action,
      proposalFingerprint: p.proposalFingerprint,
      eventId,
      decision: 'confirm',
      decidedAt: new Date(Date.now() - 500).toISOString(),
      expiresAt: p.expiresAt,
    },
    executedAt: new Date().toISOString(),
    callerFacingResult: 'The booking was created. Reference booking-123.',
    ...overrides,
  }
}

function authority(overrides: Partial<PhoneConfirmationAuthority> = {}) {
  return Object.assign({
    prepareProposal: vi.fn(async (_request: PreparePhoneProposalRequest) => proposal()),
    recordCallerDecision: vi.fn(async (event: DirectCallerDecisionEvent) => decisionReceipt(event)),
    expireProposal: vi.fn(async () => ({ status: 'expired' })),
    executeConfirmedProposal: vi.fn(async () => executionResult()),
  }, overrides)
}

describe('phone confirmation event parser', () => {
  it.each([
    ['1', 'confirm'],
    ['2', 'decline'],
  ])('accepts direct keypad %s as %s only with Vapi metadata', (digit, decision) => {
    const parsed = parseVapiKeypadDecision(vapiKeypad(digit))
    expect(parsed.status).toBe('accepted')
    if (parsed.status === 'accepted') {
      expect(parsed.event.decision).toBe(decision)
      expect(parsed.event.callId).toBe(CALL_ID)
      expect(parsed.event.calledNumber).toBe(CALLED_NUMBER)
      expect(parsed.event.eventId).toMatch(/^[a-f0-9]{64}$/)
    }
  })

  it.each([
    ['missing event timestamp', vapiKeypad('1', { timestamp: undefined })],
    ['missing call ID', vapiKeypad('1', { call: {} })],
    ['missing trusted destination', vapiKeypad('1', { phoneNumber: undefined })],
    ['model text without keypad metadata', vapiKeypad('1', { messages: [{ role: 'user', message: "User's Keypad Entry: 1" }] })],
    ['unsupported digit', vapiKeypad('3')],
    ['keypad item is not latest', vapiKeypad('1', { messages: [
      { role: 'user', message: "User's Keypad Entry: 1", metadata: { keypadEntry: true } },
      { role: 'assistant', message: 'Anything after the entry is ambiguous.' },
    ] })],
  ])('rejects %s without producing caller evidence', (_name, event) => {
    expect(parseVapiKeypadDecision(event).status).toBe('rejected')
  })

  it('uses the newest direct keypad entry while ignoring older entries in Vapi conversation history', () => {
    const parsed = parseVapiKeypadDecision(vapiKeypad('1', { messages: [
      { role: 'user', message: "User's Keypad Entry: 2", metadata: { keypadEntry: true } },
      { role: 'assistant', message: 'A previous proposal was declined.' },
      { role: 'user', message: "User's Keypad Entry: 1", metadata: { keypadEntry: true } },
    ] }))

    expect(parsed.status).toBe('accepted')
    if (parsed.status === 'accepted') expect(parsed.event).toMatchObject({ digit: '1', decision: 'confirm' })
  })
})

describe('phone confirmation orchestration', () => {
  it('prepares a core-bound proposal and strips model provider, call, and confirmation claims', async () => {
    const core = authority()
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    const result = await orchestrator.dispatchToolCall('prepareBookingProposal', {
      providerId: 'model-provider',
      providerID: 'also-model-provider',
      business_id: 'model-business',
      nested: { assignedLineId: 'model-line', tenantId: 'model-tenant' },
      calledNumber: '+61499999999',
      confirmed: true,
      proposalId: 'model-proposal',
      packageId: 'package-7',
      accountHolderEmail: 'customer@example.test',
    }, vapiKeypad('1'), 'tool_prepare_1')

    expect(core.prepareProposal).toHaveBeenCalledWith({
      action: 'book',
      callId: CALL_ID,
      calledNumber: CALLED_NUMBER,
      details: { packageId: 'package-7', accountHolderEmail: 'customer@example.test' },
    })
    expect(result).toMatchObject({ result: expect.stringContaining('proposalReady') })
    expect(JSON.stringify(result)).not.toContain('provider-server-resolved')
  })

  it('validates service, price, customer and slot details as core proposal input', async () => {
    const core = authority()
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    const first = { packageId: 'pkg-basic', priceMinorUnits: 12300, customerEmail: 'a@example.test', slot: '2026-12-22T02:00:00Z' }
    const changed = { packageId: 'pkg-premium', priceMinorUnits: 22000, customerEmail: 'b@example.test', slot: '2026-12-23T02:00:00Z' }

    await orchestrator.dispatchToolCall('prepareBookingProposal', first, vapiKeypad('1'), 'tool_prepare_1')
    await orchestrator.dispatchToolCall('prepareBookingProposal', changed, vapiKeypad('1'), 'tool_prepare_2')

    expect(core.prepareProposal).toHaveBeenNthCalledWith(1, expect.objectContaining({ details: first }))
    expect(core.prepareProposal).toHaveBeenNthCalledWith(2, expect.objectContaining({ details: changed }))
    expect(core.executeConfirmedProposal).not.toHaveBeenCalled()
  })

  it('does not prepare or execute when the core authority denies a suspended provider or disabled action', async () => {
    const core = authority({
      prepareProposal: vi.fn(async (_request: PreparePhoneProposalRequest) => { throw new Error('provider/action denied') }),
    })
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    const response = await orchestrator.dispatchToolCall('prepareBookingProposal', { packageId: 'pkg' }, vapiKeypad('1'), 'tool_prepare_1')
    expect(response).toMatchObject({ error: expect.stringContaining('No action was performed') })
    expect(core.executeConfirmedProposal).not.toHaveBeenCalled()
  })

  it.each(['createBooking', 'cancelBooking', 'rescheduleBooking'])(
    'blocks direct %s even when model arguments claim confirmed=true', async toolName => {
      const core = authority()
      const orchestrator = createPhoneConfirmationOrchestrator(core as any)
      const result = await orchestrator.dispatchToolCall(toolName, { confirmed: true }, vapiKeypad('1'), 'tool_direct_1')
      expect(result).toMatchObject({ error: expect.stringContaining('Direct booking changes are disabled') })
      expect(core.prepareProposal).not.toHaveBeenCalled()
      expect(core.recordCallerDecision).not.toHaveBeenCalled()
      expect(core.executeConfirmedProposal).not.toHaveBeenCalled()
    },
  )

  it('sends direct keypad 1 to core and requires a matching receipt', async () => {
    const core = authority()
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    const event = vapiKeypad('1') as any
    const parsed = parseVapiKeypadDecision(event)
    expect(parsed.status).toBe('accepted')
    const outcome = await orchestrator.handleConversationUpdate(event)

    expect(core.recordCallerDecision).toHaveBeenCalledWith(expect.objectContaining({
      source: 'vapi-keypad', callId: CALL_ID, calledNumber: CALLED_NUMBER, digit: '1', decision: 'confirm',
    }))
    expect(outcome.status).toBe('confirmed')
  })

  it('records keypad 2 as a decline and never executes a proposal', async () => {
    const core = authority({ recordCallerDecision: vi.fn(async (event: DirectCallerDecisionEvent) => decisionReceipt(event, 'declined')) })
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    expect((await orchestrator.handleConversationUpdate(vapiKeypad('2') as any)).status).toBe('declined')
    expect(core.executeConfirmedProposal).not.toHaveBeenCalled()
  })

  it('rejects confirmation receipts for another call, line, proposal event, or malformed status', async () => {
    const mismatches: Array<Partial<PhoneProposalDecisionReceipt>> = [
      { callId: 'another-call' },
      { calledNumber: '+61499999999' },
      { eventId: 'c'.repeat(64) },
      { status: 'declined' },
      { source: 'model-claim' as 'vapi-keypad' },
    ]
    for (const mismatch of mismatches) {
      const core = authority({ recordCallerDecision: vi.fn(async (event: DirectCallerDecisionEvent) => decisionReceipt(event, 'confirmed', mismatch)) })
      const orchestrator = createPhoneConfirmationOrchestrator(core)
      expect((await orchestrator.handleConversationUpdate(vapiKeypad('1') as any)).status).toBe('rejected')
    }
  })

  it('deduplicates repeated Vapi deliveries by stable event ID and accepts only one core transition', async () => {
    const seen = new Set<string>()
    const core = authority({
      recordCallerDecision: vi.fn(async (event: DirectCallerDecisionEvent) => {
        if (seen.has(event.eventId)) return decisionReceipt(event, 'duplicate')
        seen.add(event.eventId)
        return decisionReceipt(event, 'confirmed')
      }),
    })
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    const event = vapiKeypad('1') as any
    const first = await orchestrator.handleConversationUpdate(event)
    const duplicate = await orchestrator.handleConversationUpdate(event)
    expect(first.status).toBe('confirmed')
    expect(duplicate.status).toBe('duplicate')
    expect(core.recordCallerDecision).toHaveBeenCalledTimes(2)
  })

  it('handles concurrent confirmation deliveries through the core one-time transition', async () => {
    const seen = new Set<string>()
    const core = authority({
      recordCallerDecision: vi.fn(async (event: DirectCallerDecisionEvent) => {
        if (seen.has(event.eventId)) return decisionReceipt(event, 'duplicate')
        seen.add(event.eventId)
        await Promise.resolve()
        return decisionReceipt(event, 'confirmed')
      }),
    })
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    const outcomes = await Promise.all([
      orchestrator.handleConversationUpdate(vapiKeypad('1') as any),
      orchestrator.handleConversationUpdate(vapiKeypad('1') as any),
    ])
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['confirmed', 'duplicate'])
  })

  it('blocks stale, expired, reused, disabled, or suspended core outcomes', async () => {
    const rejectedStatuses: AuthoritativePhoneExecutionResult['status'][] = ['expired', 'declined', 'unconfirmed', 'duplicate', 'mismatch']
    for (const status of rejectedStatuses) {
      const core = authority({ executeConfirmedProposal: vi.fn(async () => executionResult({ status })) })
      const orchestrator = createPhoneConfirmationOrchestrator(core as any)
      const result = await orchestrator.dispatchToolCall('executeConfirmedProposal', { confirmed: true }, vapiKeypad('1'), 'tool_execute_1')
      expect(result).toMatchObject({ error: expect.stringContaining('No matching') })
    }
  })

  it('rejects execution receipts with mismatched proposal, provider line, action, fingerprint, or confirmation', async () => {
    const mismatches: Array<Partial<AuthoritativePhoneExecutionResult>> = [
      { proposal: { ...proposal(), callId: 'another-call' } },
      { proposal: { ...proposal(), calledNumber: '+61499999999' } },
      { confirmation: { ...executionResult().confirmation, providerId: 'another-provider' } },
      { confirmation: { ...executionResult().confirmation, action: 'cancel' } },
      { confirmation: { ...executionResult().confirmation, proposalFingerprint: 'c'.repeat(64) } },
      { confirmation: { ...executionResult().confirmation, decision: 'decline' } },
    ]
    for (const mismatch of mismatches) {
      const core = authority({ executeConfirmedProposal: vi.fn(async () => executionResult(mismatch)) })
      const orchestrator = createPhoneConfirmationOrchestrator(core as any)
      expect(await orchestrator.dispatchToolCall('executeConfirmedProposal', {}, vapiKeypad('1'), 'tool_execute_1')).toMatchObject({ error: expect.stringContaining('No matching') })
    }
  })

  it.each([
    ['service/package', { serviceId: 'changed-service', packageId: 'changed-package' }],
    ['price', { priceMinorUnits: 1, currency: 'USD' }],
    ['customer', { customerId: 'another-customer', customerEmail: 'other@example.test' }],
    ['slot', { slot: { startAt: '2099-01-01T00:00:00Z', timezone: 'UTC' } }],
  ])('ignores model-supplied changed %s and executes only the core active proposal', async (_name, changedDetails) => {
    const core = authority()
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    const result = await orchestrator.dispatchToolCall('executeConfirmedProposal', {
      confirmed: true,
      proposalId: 'other-proposal',
      providerId: 'other-provider',
      ...changedDetails,
    }, vapiKeypad('1'), 'tool_execute_1')

    expect(core.executeConfirmedProposal).toHaveBeenCalledWith({
      callId: CALL_ID,
      calledNumber: CALLED_NUMBER,
      executionToolCallId: 'tool_execute_1',
    })
    expect(result).toMatchObject({ result: expect.stringContaining('booking-123') })
  })

  it('fails closed when proposal preparation or confirmation authority is unavailable', async () => {
    const core = authority({
      prepareProposal: vi.fn(async (_request: PreparePhoneProposalRequest) => { throw new Error('unavailable') }),
      recordCallerDecision: vi.fn(async (_event: DirectCallerDecisionEvent) => { throw new Error('unavailable') }),
      executeConfirmedProposal: vi.fn(async () => { throw new Error('unavailable') }),
    })
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    expect(await orchestrator.dispatchToolCall('prepareBookingProposal', {}, vapiKeypad('1'), 'tool_prepare_1')).toMatchObject({ error: expect.stringContaining('No action was performed') })
    expect((await orchestrator.handleConversationUpdate(vapiKeypad('1') as any)).status).toBe('unavailable')
    expect(await orchestrator.dispatchToolCall('executeConfirmedProposal', {}, vapiKeypad('1'), 'tool_execute_1')).toMatchObject({ error: expect.stringContaining('No action was performed') })
  })

  it('expires a proposal on an authenticated call-ended event; missing metadata relies on core TTL', async () => {
    const core = authority()
    const orchestrator = createPhoneConfirmationOrchestrator(core as any)
    const ended = {
      type: 'status-update', status: 'ended', timestamp: new Date().toISOString(),
      call: { id: CALL_ID }, phoneNumber: { number: CALLED_NUMBER },
    }
    expect((await orchestrator.expireCallProposal(ended)).status).toBe('expired')
    expect(core.expireProposal).toHaveBeenCalledWith(expect.objectContaining({
      callId: CALL_ID, calledNumber: CALLED_NUMBER, reason: 'call-ended',
    }))
    expect((await orchestrator.expireCallProposal({ ...ended, phoneNumber: undefined })).status).toBe('ignored')
  })

  it('uses the explicit core interface paths and refuses to make a request without service configuration', async () => {
    expect(CORE_CONFIRMATION_PATHS).toEqual({
      prepare: '/api/voice/receptionist/proposals/prepare',
      decision: '/api/voice/receptionist/proposals/keypad-decision',
      expire: '/api/voice/receptionist/proposals/expire',
      execute: '/api/voice/receptionist/proposals/execute-confirmed',
    })
    const transport = vi.fn()
    const client = createCorePhoneConfirmationClient({ axios: transport, baseUrl: 'https://core.example.test', apiKey: '' })
    await expect(client.prepareProposal({ action: 'book', callId: CALL_ID, calledNumber: CALLED_NUMBER, details: {} }))
      .rejects.toThrow('not configured')
    expect(transport).not.toHaveBeenCalled()
  })
})
