'use strict';

const CORE_PHONE_CALLBACK_PATH = '/api/voice/receptionist/callbacks';

/**
 * AI-side HTTP client for the Core-owned durable phone callback endpoint.
 * There is deliberately no local persistence or success fallback. The Core
 * endpoint is a required integration and must be implemented separately.
 */
function createCorePhoneCallbackClient({ axios, baseUrl, apiKey, timeoutMs = 15000 } = {}) {
  if (!axios || typeof axios !== 'function') {
    throw new TypeError('An HTTP client is required for the Core callback service.');
  }

  return Object.freeze({
    async submitCallback(request) {
      if (typeof baseUrl !== 'string' || !baseUrl.trim() || typeof apiKey !== 'string' || !apiKey.trim()) {
        throw new Error('Core callback service is not configured.');
      }

      let response;
      try {
        response = await axios({
          method: 'POST',
          url: `${baseUrl.replace(/\/$/, '')}${CORE_PHONE_CALLBACK_PATH}`,
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
          },
          data: request,
          timeout: timeoutMs,
          validateStatus: () => true,
        });
      } catch {
        throw new Error('Core callback service is unavailable.');
      }

      if (response?.status === 401 || response?.status === 403) return { status: 'unauthorized' };
      if (response?.status === 409) return { status: 'conflict' };
      if (!response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300 ||
          !response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
        throw new Error('Core callback service rejected the request.');
      }
      return response.data;
    },
  });
}

module.exports = { CORE_PHONE_CALLBACK_PATH, createCorePhoneCallbackClient };
