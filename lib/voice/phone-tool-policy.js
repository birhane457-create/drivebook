'use strict'

const policy = require('./phone-tool-policy.json')
const disabledTools = new Set(policy.disabledTools)
const providerScopedTools = new Set(policy.providerScopedTools)
const identityArgumentNames = ['providerId', 'instructorId', 'businessId', 'businessSlug']

/** @param {unknown} toolName @param {string | null | undefined} trustedProviderId */
function getPhoneToolDecision(toolName, trustedProviderId) {
  if (typeof toolName !== 'string' || !toolName.trim()) {
    return { allowed: false, code: 'INVALID_TOOL_NAME', message: policy.disabledMessage }
  }
  if (disabledTools.has(toolName)) {
    return { allowed: false, code: 'PHONE_TOOL_DISABLED', message: policy.disabledMessage }
  }
  if (!providerScopedTools.has(toolName)) {
    return { allowed: false, code: 'PHONE_TOOL_NOT_ALLOWLISTED', message: policy.disabledMessage }
  }
  if (providerScopedTools.has(toolName) && !trustedProviderId) {
    return { allowed: false, code: 'TRUSTED_PROVIDER_CONTEXT_REQUIRED', message: policy.providerContextMessage }
  }
  return { allowed: true, code: 'ALLOWED', message: null }
}

/**
 * Remove model-supplied scope and inject provider identity only from the
 * trusted line resolver. Denied calls return before any upstream request.
 * @param {unknown} toolName
 * @param {unknown} rawArgs
 * @param {string | null | undefined} trustedProviderId
 */
function preparePhoneToolCall(toolName, rawArgs, trustedProviderId) {
  const decision = getPhoneToolDecision(toolName, trustedProviderId)
  if (!decision.allowed) return { ...decision, args: null }
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { allowed: false, code: 'INVALID_ARGUMENTS', message: 'Tool arguments are invalid.', args: null }
  }

  const args = { ...rawArgs }
  for (const name of identityArgumentNames) delete args[name]
  if (providerScopedTools.has(/** @type {string} */ (toolName))) {
    args.providerId = trustedProviderId
    args.instructorId = trustedProviderId
  }
  return { ...decision, args }
}

/**
 * @template { { function?: { name?: unknown } } } T
 * @param {T[]} tools
 * @param {string | null | undefined} trustedProviderId
 * @returns {T[]}
 */
function filterPhoneToolManifest(tools, trustedProviderId) {
  return tools.filter(tool => getPhoneToolDecision(tool?.function?.name, trustedProviderId).allowed)
}

/** @param {string} method @param {string} targetPath */
function isDisabledPhoneProxyRequest(method, targetPath) {
  if (String(method).toUpperCase() !== 'POST' || typeof targetPath !== 'string') return false
  const path = targetPath.split('?', 1)[0]
  return path === '/api/bookings' ||
    path === '/api/bookings/' ||
    path === '/api/public/bookings/bulk' ||
    path === '/api/voice/callbacks' ||
    /^\/api\/public\/bookings\/[^/]+\/(?:cancel|reschedule)$/.test(path)
}

module.exports = {
  filterPhoneToolManifest,
  getPhoneToolDecision,
  isDisabledPhoneProxyRequest,
  preparePhoneToolCall,
}
