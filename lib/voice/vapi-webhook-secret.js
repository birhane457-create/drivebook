'use strict'

const { timingSafeEqual } = require('node:crypto')

/**
 * Validate the currently configured Vapi shared secret without leaking secret
 * material through logs or response bodies. Missing configuration always
 * fails closed, including in development.
 * @param {unknown} provided
 * @param {unknown} expected
 */
function isValidVapiWebhookSecret(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false
  if (!provided || !expected.trim()) return false

  const providedBytes = Buffer.from(provided, 'utf8')
  const expectedBytes = Buffer.from(expected, 'utf8')
  if (providedBytes.length !== expectedBytes.length) return false
  return timingSafeEqual(providedBytes, expectedBytes)
}

module.exports = { isValidVapiWebhookSecret }
