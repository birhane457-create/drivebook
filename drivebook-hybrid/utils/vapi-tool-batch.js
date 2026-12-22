'use strict';

const TOOL_CALL_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const MAX_TOOL_CALLS = 25;
const MAX_ARGUMENT_TEXT = 16 * 1024;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractToolCalls(message) {
  if (!isRecord(message)) return { error: 'Malformed tool-call message.' };

  const hasCanonical = Object.prototype.hasOwnProperty.call(message, 'toolCallList');
  const hasCompatibilityAlias = Object.prototype.hasOwnProperty.call(message, 'toolCalls');
  if (!hasCanonical && !hasCompatibilityAlias) {
    return { error: 'Tool-call list is missing.' };
  }

  const canonical = message.toolCallList;
  const alias = message.toolCalls;
  if (hasCanonical && !Array.isArray(canonical)) return { error: 'Malformed tool-call list.' };
  if (hasCompatibilityAlias && !Array.isArray(alias)) return { error: 'Malformed tool-call list.' };
  if (hasCanonical && hasCompatibilityAlias && JSON.stringify(canonical) !== JSON.stringify(alias)) {
    return { error: 'Ambiguous tool-call list.' };
  }

  const calls = hasCanonical ? canonical : alias;
  return { calls, overLimit: calls.length > MAX_TOOL_CALLS };
}

function parseToolCall(call) {
  const fn = call.function;
  if (!isRecord(fn) || typeof fn.name !== 'string' || !TOOL_NAME.test(fn.name)) {
    return { error: 'Tool name is missing or invalid.' };
  }

  let args = fn.arguments;
  if (typeof args === 'string') {
    if (args.length > MAX_ARGUMENT_TEXT) return { error: 'Tool arguments are too large.' };
    try {
      args = JSON.parse(args);
    } catch {
      return { error: 'Tool arguments are not valid JSON.' };
    }
  }
  if (!isRecord(args)) return { error: 'Tool arguments must be a JSON object.' };
  return { name: fn.name, args };
}

/**
 * Process a Vapi tool-call batch sequentially. A malformed envelope cannot be
 * correlated and is rejected before dispatch. Malformed individual entries do
 * not discard valid siblings. Entries with absent IDs or duplicated IDs are
 * never dispatched and receive no invented/ambiguous result identifier.
 */
async function processVapiToolCallBatch(message, execute) {
  const extracted = extractToolCalls(message);
  if (extracted.error) return { status: 400, body: { error: extracted.error } };

  const counts = new Map();
  for (const call of extracted.calls) {
    if (!isRecord(call) || typeof call.id !== 'string' || call.id.trim().length === 0) continue;
    counts.set(call.id, (counts.get(call.id) || 0) + 1);
  }

  const results = [];
  const diagnostics = {
    uncorrelatedCalls: 0,
    duplicateIdCalls: 0,
    invalidIdCalls: 0,
    batchLimitExceeded: extracted.overLimit,
  };

  for (const call of extracted.calls) {
    if (!isRecord(call) || typeof call.id !== 'string' || call.id.trim().length === 0) {
      diagnostics.uncorrelatedCalls += 1;
      continue;
    }

    const toolCallId = call.id;
    if (counts.get(toolCallId) > 1) {
      // Neither occurrence can be uniquely associated with a result. Do not
      // dispatch either call and do not return duplicate result identifiers.
      diagnostics.duplicateIdCalls += 1;
      continue;
    }

    if (!TOOL_CALL_ID.test(toolCallId)) {
      diagnostics.invalidIdCalls += 1;
      results.push({ toolCallId, error: 'Tool call ID is invalid; this call was not executed.' });
      continue;
    }

    if (extracted.overLimit) {
      results.push({ toolCallId, error: 'Batch exceeds the supported limit; no calls were executed.' });
      continue;
    }

    const parsed = parseToolCall(call);
    if (parsed.error) {
      results.push({ toolCallId, error: parsed.error });
      continue;
    }

    try {
      const outcome = await execute({ toolCallId, name: parsed.name, args: parsed.args });
      if (outcome && typeof outcome.result === 'string') {
        results.push({ toolCallId, result: outcome.result });
      } else {
        results.push({
          toolCallId,
          error: typeof outcome?.error === 'string' ? outcome.error : 'Tool call failed.',
        });
      }
    } catch {
      results.push({ toolCallId, error: 'Tool call failed due to an upstream error.' });
    }
  }

  return { status: 200, body: { results }, diagnostics };
}

module.exports = {
  TOOL_CALL_ID,
  extractToolCalls,
  parseToolCall,
  processVapiToolCallBatch,
};
