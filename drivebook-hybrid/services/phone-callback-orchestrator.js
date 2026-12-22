'use strict';

const { createHash } = require('node:crypto');
const { getTrustedInboundNumber } = require('../utils/trusted-inbound-number');

const IDENTITY_ARGUMENTS = new Set([
  'provider', 'providerid', 'provideruserid', 'trustedproviderid', 'business', 'businessid',
  'instructor', 'instructorid', 'call', 'callid', 'callednumber', 'callernumber',
  'phonenumber', 'assignedto', 'assignedline', 'assignedlineid', 'voicelineid',
]);
const ALLOWED_ARGUMENTS = new Set(['callerName', 'callbackNumber', 'reason', 'preferredTime', 'callerAgreed']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validOpaqueId(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 200 &&
    value === value.trim() && !/[\u0000-\u0020\u007f]/.test(value);
}

function hasIdentityOverride(value) {
  if (!isRecord(value)) return false;
  return Object.keys(value).some(key => {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    return IDENTITY_ARGUMENTS.has(normalized);
  });
}

function normalizeDetails(args) {
  if (!isRecord(args)) return { error: 'Callback details are missing or invalid.' };
  if (hasIdentityOverride(args)) return { error: 'Provider and call identity must come from the authenticated phone event.' };
  if (Object.keys(args).some(key => !ALLOWED_ARGUMENTS.has(key))) {
    return { error: 'Callback details contain unsupported fields.' };
  }
  if (args.callerAgreed === false) return { declined: true };
  if (args.callerAgreed !== true) return { error: 'Clear caller agreement is required. No callback was submitted.' };

  const callerName = typeof args.callerName === 'string' ? args.callerName.trim() : '';
  const rawNumber = typeof args.callbackNumber === 'string' ? args.callbackNumber.trim() : '';
  const callbackNumber = rawNumber.replace(/[\s()-]/g, '');
  const digits = callbackNumber.replace(/\D/g, '');
  const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
  const preferredTime = typeof args.preferredTime === 'string' ? args.preferredTime.trim() : '';

  if (!callerName || callerName.length > 120 || /[\u0000-\u001f\u007f]/.test(callerName)) {
    return { error: 'A valid caller name is required.' };
  }
  if (!/^\+?\d+$/.test(callbackNumber) || digits.length < 8 || digits.length > 15) {
    return { error: 'A valid callback phone number is required.' };
  }
  if (!reason || reason.length > 600 || /[\u0000-\u001f\u007f]/.test(reason)) {
    return { error: 'A valid callback reason is required.' };
  }
  if (preferredTime.length > 120 || /[\u0000-\u001f\u007f]/.test(preferredTime)) {
    return { error: 'The preferred callback time is invalid.' };
  }

  return {
    details: {
      callerName,
      callbackNumber,
      reason,
      preferredTime: preferredTime || null,
    },
  };
}

function createPhoneCallbackFingerprint(details) {
  const canonical = {
    callerName: details.callerName,
    callbackNumber: details.callbackNumber,
    reason: details.reason,
    preferredTime: details.preferredTime || null,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function validTimestamp(value) {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function validatePersistenceReceipt(receipt, expected) {
  return isRecord(receipt) &&
    ['persisted', 'replayed'].includes(receipt.status) &&
    validOpaqueId(receipt.receiptId) &&
    typeof receipt.providerId === 'string' && receipt.providerId.trim().length > 0 &&
    receipt.callId === expected.callId &&
    receipt.calledNumber === expected.calledNumber &&
    receipt.requestFingerprint === expected.requestFingerprint &&
    validTimestamp(receipt.savedAt);
}

function jsonResult(value) {
  return { result: JSON.stringify(value) };
}

function errorResult(message) {
  return { error: message };
}

function createPhoneCallbackOrchestrator(authority) {
  if (!authority || typeof authority.submitCallback !== 'function') {
    throw new TypeError('A Core durable phone callback authority is required.');
  }

  return Object.freeze({
    async dispatchToolCall(args, message, toolCallId) {
      if (!isRecord(message) || !validOpaqueId(toolCallId)) {
        return errorResult('This callback request could not be correlated to the authenticated phone call.');
      }
      const callId = message.call?.id;
      const calledNumber = getTrustedInboundNumber(message);
      if (!validOpaqueId(callId) || !calledNumber) {
        return errorResult('Trusted phone call identity is unavailable. No callback was submitted.');
      }

      const normalized = normalizeDetails(args);
      if (normalized.declined) {
        return jsonResult({ saved: false, message: 'The caller did not agree to the callback request. Nothing was submitted.' });
      }
      if (normalized.error) return errorResult(normalized.error);

      const requestFingerprint = createPhoneCallbackFingerprint(normalized.details);
      const request = {
        callId,
        calledNumber,
        callbackDetails: normalized.details,
        callerAgreement: {
          status: 'affirmative',
          source: 'assistant-reported-spoken-affirmative-after-readback',
        },
        requestFingerprint,
      };

      try {
        const receipt = await authority.submitCallback(request);
        if (receipt?.status === 'conflict') {
          return errorResult('A callback for this call already exists with different details. The existing request was not changed.');
        }
        if (receipt?.status === 'unauthorized') {
          return errorResult('This phone line is not authorized to submit a callback. No callback was recorded.');
        }
        if (!validatePersistenceReceipt(receipt, { callId, calledNumber, requestFingerprint })) {
          return errorResult('Callback storage could not be verified. The callback was not recorded.');
        }
        return jsonResult({
          saved: true,
          message: receipt.status === 'replayed'
            ? 'This callback request was already saved.'
            : 'Your callback request was saved.',
        });
      } catch {
        return errorResult('The callback service is unavailable. The callback was not recorded.');
      }
    },
  });
}

module.exports = {
  createPhoneCallbackOrchestrator,
  createPhoneCallbackFingerprint,
  normalizePhoneCallbackDetails: normalizeDetails,
  validatePhoneCallbackPersistenceReceipt: validatePersistenceReceipt,
};
