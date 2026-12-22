'use strict';

const { createHash } = require('node:crypto');
const { getTrustedInboundNumber } = require('../utils/trusted-inbound-number');

const PREPARE_TOOL_ACTIONS = Object.freeze({
  prepareBookingProposal: 'book',
  prepareCancellationProposal: 'cancel',
  prepareRescheduleProposal: 'reschedule',
});

const DIRECT_MUTATION_TOOLS = new Set(['createBooking', 'cancelBooking', 'rescheduleBooking']);
const PROPOSAL_ACTIONS = new Set(['book', 'cancel', 'reschedule']);
const UNTRUSTED_DETAIL_KEYS = new Set([
  'provider', 'providerid', 'provideruserid', 'provideruid', 'trustedproviderid',
  'instructor', 'instructorid', 'business', 'businessid', 'school', 'schoolid',
  'organization', 'organizationid', 'org', 'orgid', 'tenant', 'tenantid',
  'account', 'accountid', 'ownerid', 'owneruserid', 'assignedto', 'assignedline',
  'assignedlineid', 'trustedline', 'voicelineid', 'phonesid', 'phonenumberid',
  'twiliophonesid', 'vapiassistantid', 'assistantid', 'callednumber',
  'callernumber', 'phonenumber', 'callid', 'proposalid', 'proposalfingerprint',
  'confirmation', 'confirmationtoken', 'confirmed', 'callerconfirmed',
  'isconfirmed', 'keypadentry', 'decision', 'eventid',
]);
const MAX_PROPOSAL_TTL_MS = 120_000;
const KEYPAD_ENTRY = /^User's Keypad Entry: ([12])$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanDetails(value) {
  if (Array.isArray(value)) return value.map(cleanDetails);
  if (!isRecord(value)) return value;
  const clean = {};
  for (const [key, item] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (UNTRUSTED_DETAIL_KEYS.has(normalized)) continue;
    const cleaned = cleanDetails(item);
    if (isRecord(cleaned) && Object.keys(cleaned).length === 0) continue;
    clean[key] = cleaned;
  }
  return clean;
}

function validOpaqueId(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 200;
}

function validFingerprint(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
}

function parseTimestamp(value) {
  if (typeof value !== 'string' || value.length > 64) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function makeEventId({ callId, calledNumber, occurredAt, digit }) {
  return createHash('sha256')
    .update(JSON.stringify({ version: 1, callId, calledNumber, occurredAt, digit }))
    .digest('hex');
}

/**
 * Parse only the documented Vapi keypad metadata shape. Vapi's conversation
 * update has no documented per-message ID, so the authenticated event timestamp
 * is required and included in the stable delivery fingerprint. The core service
 * must enforce proposal-level one-time compare-and-consume as the final replay
 * barrier.
 */
function parseVapiKeypadDecision(message) {
  if (!isRecord(message) || message.type !== 'conversation-update') {
    return { status: 'ignored', reason: 'not-a-conversation-update' };
  }

  const callId = message.call?.id;
  const calledNumber = getTrustedInboundNumber(message);
  const occurredAt = parseTimestamp(message.timestamp);
  if (!validOpaqueId(callId) || !calledNumber || !occurredAt || !Array.isArray(message.messages) || message.messages.length === 0) {
    return { status: 'rejected', reason: 'missing-correlation-metadata' };
  }

  const latestMessage = message.messages[message.messages.length - 1];
  if (
    !isRecord(latestMessage) ||
    latestMessage.metadata?.keypadEntry !== true ||
    latestMessage.role !== 'user' ||
    typeof latestMessage.message !== 'string'
  ) {
    return { status: 'rejected', reason: 'ambiguous-keypad-event' };
  }

  const match = KEYPAD_ENTRY.exec(latestMessage.message.trim());
  if (!match) return { status: 'rejected', reason: 'unsupported-keypad-value' };

  const digit = match[1];
  return {
    status: 'accepted',
    event: {
      source: 'vapi-keypad',
      eventId: makeEventId({ callId, calledNumber, occurredAt, digit }),
      occurredAt,
      callId,
      calledNumber,
      digit,
      decision: digit === '1' ? 'confirm' : 'decline',
    },
  };
}

function validateProposal(proposal, expected) {
  if (!isRecord(proposal)) return false;
  const expiresAtMs = typeof proposal.expiresAt === 'string' ? Date.parse(proposal.expiresAt) : NaN;
  const now = Date.now();
  const snapshot = proposal.snapshot;
  if (!isRecord(snapshot) || snapshot.action !== expected.action ||
      typeof snapshot.customerFingerprint !== 'string' || snapshot.customerFingerprint.length === 0) return false;

  const validSlot = slot => isRecord(slot) &&
    typeof slot.startAt === 'string' && Number.isFinite(Date.parse(slot.startAt)) &&
    typeof slot.endAt === 'string' && Number.isFinite(Date.parse(slot.endAt)) &&
    typeof slot.timezone === 'string' && slot.timezone.length > 0;
  const snapshotValid = expected.action === 'book'
    ? typeof snapshot.servicePackageFingerprint === 'string' && snapshot.servicePackageFingerprint.length > 0 &&
      Number.isSafeInteger(snapshot.priceMinorUnits) && snapshot.priceMinorUnits >= 0 &&
      typeof snapshot.currency === 'string' && /^[A-Z]{3}$/.test(snapshot.currency) && validSlot(snapshot.slot) &&
      (snapshot.locationFingerprint === null || typeof snapshot.locationFingerprint === 'string')
    : expected.action === 'cancel'
      ? typeof snapshot.bookingReference === 'string' && snapshot.bookingReference.length > 0 &&
        typeof snapshot.customerReference === 'string' && snapshot.customerReference.length > 0 &&
        typeof snapshot.cancellationTermsFingerprint === 'string' && snapshot.cancellationTermsFingerprint.length > 0
      : typeof snapshot.bookingReference === 'string' && snapshot.bookingReference.length > 0 &&
        typeof snapshot.customerReference === 'string' && snapshot.customerReference.length > 0 &&
        validSlot(snapshot.originalSlot) && validSlot(snapshot.slot);

  return snapshotValid &&
    validOpaqueId(proposal.proposalId) &&
    typeof proposal.providerId === 'string' && proposal.providerId.length > 0 &&
    proposal.callId === expected.callId &&
    proposal.calledNumber === expected.calledNumber &&
    proposal.action === expected.action &&
    validFingerprint(proposal.proposalFingerprint) &&
    Number.isFinite(expiresAtMs) && expiresAtMs > now && expiresAtMs <= now + MAX_PROPOSAL_TTL_MS &&
    typeof proposal.summary === 'string' && proposal.summary.trim().length > 0 &&
    isRecord(proposal.snapshot) && proposal.snapshot.action === expected.action &&
    typeof proposal.snapshot.customerFingerprint === 'string' &&
    proposal.snapshot.customerFingerprint.length > 0;
}

function validateDecisionReceipt(receipt, event) {
  if (!isRecord(receipt)) return false;
  const decisionStatusMatches =
    (receipt.status === 'confirmed' && event.decision === 'confirm') ||
    (receipt.status === 'declined' && event.decision === 'decline') ||
    ['expired', 'duplicate', 'mismatch'].includes(receipt.status);
  return decisionStatusMatches &&
    receipt.source === 'vapi-keypad' &&
    ['confirmed', 'declined', 'expired', 'duplicate', 'mismatch'].includes(receipt.status) &&
    validOpaqueId(receipt.proposalId) &&
    typeof receipt.providerId === 'string' && receipt.providerId.length > 0 &&
    receipt.callId === event.callId &&
    receipt.calledNumber === event.calledNumber &&
    PROPOSAL_ACTIONS.has(receipt.action) &&
    validFingerprint(receipt.proposalFingerprint) &&
    receipt.eventId === event.eventId &&
    receipt.decision === event.decision &&
    parseTimestamp(receipt.decidedAt) !== null &&
    parseTimestamp(receipt.expiresAt) !== null;
}

function validateExecutionResult(result, expected) {
  if (!isRecord(result) || result.status !== 'executed' || !isRecord(result.proposal) || !isRecord(result.confirmation)) return false;
  const proposal = result.proposal;
  const confirmation = result.confirmation;
  const executedAt = parseTimestamp(result.executedAt);
  const expiresAt = parseTimestamp(proposal.expiresAt);
  const decidedAt = parseTimestamp(confirmation.decidedAt);
  return validateProposal(proposal, {
    action: proposal.action,
    callId: expected.callId,
    calledNumber: expected.calledNumber,
  }) &&
    validOpaqueId(proposal.proposalId) &&
    proposal.callId === expected.callId &&
    proposal.calledNumber === expected.calledNumber &&
    PROPOSAL_ACTIONS.has(proposal.action) &&
    validFingerprint(proposal.proposalFingerprint) &&
    confirmation.status === 'confirmed' &&
    confirmation.proposalId === proposal.proposalId &&
    confirmation.providerId === proposal.providerId &&
    confirmation.callId === proposal.callId &&
    confirmation.calledNumber === proposal.calledNumber &&
    confirmation.action === proposal.action &&
    confirmation.proposalFingerprint === proposal.proposalFingerprint &&
    confirmation.decision === 'confirm' &&
    confirmation.source === 'vapi-keypad' &&
    validFingerprint(confirmation.eventId) &&
    decidedAt !== null && expiresAt !== null && executedAt !== null &&
    decidedAt <= expiresAt && executedAt >= decidedAt && executedAt <= expiresAt &&
    typeof result.callerFacingResult === 'string' && result.callerFacingResult.trim().length > 0;
}

function errorResult(message) {
  return { error: message };
}

function createPhoneConfirmationOrchestrator(authority) {
  if (!authority || typeof authority.prepareProposal !== 'function' ||
      typeof authority.recordCallerDecision !== 'function' ||
      typeof authority.expireProposal !== 'function' ||
      typeof authority.executeConfirmedProposal !== 'function') {
    throw new TypeError('A complete core phone confirmation authority is required.');
  }

  async function prepareToolCall(toolName, args, message) {
    const action = PREPARE_TOOL_ACTIONS[toolName];
    const callId = message?.call?.id;
    const calledNumber = getTrustedInboundNumber(message);
    if (!action || !validOpaqueId(callId) || !calledNumber) {
      return errorResult('Unable to bind this proposal to the authenticated call and assigned line.');
    }

    try {
      const proposal = await authority.prepareProposal({
        action,
        callId,
        calledNumber,
        details: cleanDetails(isRecord(args) ? args : {}),
      });
      if (!validateProposal(proposal, { action, callId, calledNumber })) {
        return errorResult('The core confirmation service returned an invalid or mismatched proposal. No action was performed.');
      }
      return {
        result: JSON.stringify({
          proposalReady: true,
          summary: proposal.summary,
          expiresAt: proposal.expiresAt,
          confirmationInstructions: 'Read the exact summary, then ask the caller to press 1 to confirm or 2 to decline. No keypress means no action.',
        }),
      };
    } catch {
      return errorResult('The secure confirmation service is unavailable. No action was performed.');
    }
  }

  async function handleConversationUpdate(message) {
    const parsed = parseVapiKeypadDecision(message);
    if (parsed.status !== 'accepted') return parsed;
    try {
      const receipt = await authority.recordCallerDecision(parsed.event);
      if (!validateDecisionReceipt(receipt, parsed.event)) {
        return { status: 'rejected', reason: 'confirmation-receipt-mismatch' };
      }
      return { status: receipt.status, eventId: parsed.event.eventId };
    } catch {
      return { status: 'unavailable', reason: 'confirmation-service-unavailable' };
    }
  }

  async function expireCallProposal(message) {
    const callId = message?.call?.id;
    const calledNumber = getTrustedInboundNumber(message);
    const occurredAt = parseTimestamp(message?.timestamp);
    if (message?.type !== 'status-update' || message.status !== 'ended' || !validOpaqueId(callId) || !calledNumber || !occurredAt) {
      return { status: 'ignored' };
    }
    const eventId = createHash('sha256').update(`call-ended|${callId}|${calledNumber}|${occurredAt}`).digest('hex');
    try {
      await authority.expireProposal({ callId, calledNumber, eventId, occurredAt, reason: 'call-ended' });
      return { status: 'expired' };
    } catch {
      // Core TTL is the durable expiry fallback; this best-effort signal never
      // authorizes an action and is not stored in process memory.
      return { status: 'unavailable' };
    }
  }

  async function dispatchToolCall(toolName, args, message, toolCallId) {
    if (DIRECT_MUTATION_TOOLS.has(toolName)) {
      return errorResult('Direct booking changes are disabled. Use a proposal, direct keypad confirmation, and confirmed execution.');
    }
    if (Object.prototype.hasOwnProperty.call(PREPARE_TOOL_ACTIONS, toolName)) {
      return prepareToolCall(toolName, args, message);
    }
    if (toolName !== 'executeConfirmedProposal') return null;

    const callId = message?.call?.id;
    const calledNumber = getTrustedInboundNumber(message);
    if (!validOpaqueId(callId) || !calledNumber || !validOpaqueId(toolCallId)) {
      return errorResult('A correlated authenticated call is required for confirmed execution.');
    }

    try {
      // Model arguments, including confirmed=true, proposal IDs, and action
      // details, are deliberately ignored. Core must atomically find and
      // consume the active, directly confirmed proposal for this call/line.
      const execution = await authority.executeConfirmedProposal({ callId, calledNumber, executionToolCallId: toolCallId });
      if (!validateExecutionResult(execution, { callId, calledNumber })) {
        return errorResult('No matching, unexpired caller-confirmed proposal is available. No action was performed.');
      }
      return { result: execution.callerFacingResult };
    } catch {
      return errorResult('The core confirmation service is unavailable. No action was performed.');
    }
  }

  return Object.freeze({ dispatchToolCall, handleConversationUpdate, expireCallProposal });
}

module.exports = {
  PREPARE_TOOL_ACTIONS,
  DIRECT_MUTATION_TOOLS,
  cleanDetails,
  parseVapiKeypadDecision,
  validateProposal,
  validateDecisionReceipt,
  validateExecutionResult,
  createPhoneConfirmationOrchestrator,
};
