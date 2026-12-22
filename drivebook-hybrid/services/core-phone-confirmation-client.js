'use strict';

const CORE_CONFIRMATION_PATHS = Object.freeze({
  prepare: '/api/voice/receptionist/proposals/prepare',
  decision: '/api/voice/receptionist/proposals/keypad-decision',
  expire: '/api/voice/receptionist/proposals/expire',
  execute: '/api/voice/receptionist/proposals/execute-confirmed',
});

/**
 * Build an AI-side client for the core confirmation authority.
 *
 * There is intentionally no local, Redis, memory-map, or direct-mutation
 * fallback. These endpoints are a proposed core contract and currently may
 * return 404; that leaves telephone mutations unavailable until core support
 * is separately implemented and reviewed.
 */
function createCorePhoneConfirmationClient({ axios, baseUrl, apiKey, timeoutMs = 15000 } = {}) {
  if (!axios || typeof axios !== 'function') {
    throw new TypeError('An HTTP client is required for the core confirmation authority.');
  }

  async function post(path, body) {
    if (typeof baseUrl !== 'string' || !baseUrl.trim() || typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new Error('Core phone confirmation service is not configured.');
    }

    let response;
    try {
      response = await axios({
        method: 'POST',
        url: `${baseUrl.replace(/\/$/, '')}${path}`,
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
        },
        data: body,
        timeout: timeoutMs,
        validateStatus: () => true,
      });
    } catch {
      throw new Error('Core phone confirmation service is unavailable.');
    }

    if (!response || response.status < 200 || response.status >= 300 || !response.data || typeof response.data !== 'object') {
      throw new Error('Core phone confirmation service rejected the request.');
    }
    return response.data;
  }

  return Object.freeze({
    prepareProposal: request => post(CORE_CONFIRMATION_PATHS.prepare, request),
    recordCallerDecision: event => post(CORE_CONFIRMATION_PATHS.decision, event),
    expireProposal: request => post(CORE_CONFIRMATION_PATHS.expire, request),
    executeConfirmedProposal: request => post(CORE_CONFIRMATION_PATHS.execute, request),
  });
}

module.exports = { CORE_CONFIRMATION_PATHS, createCorePhoneConfirmationClient };
