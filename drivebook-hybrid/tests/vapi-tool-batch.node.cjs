'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { processVapiToolCallBatch } = require('../utils/vapi-tool-batch');
const { createVerifyVapiSecret } = require('../utils/vapi-webhook-auth');

function call(id, name, args = {}) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

test('processes one tool call and matches the result to its Vapi toolCallId', async () => {
  const executed = [];
  const batch = await processVapiToolCallBatch({ toolCallList: [call('call_one-1', 'getPackages')] }, async input => {
    executed.push(input);
    return { result: JSON.stringify({ packages: [] }) };
  });

  assert.equal(batch.status, 200);
  assert.deepEqual(batch.body.results, [{ toolCallId: 'call_one-1', result: JSON.stringify({ packages: [] }) }]);
  assert.equal(executed[0].name, 'getPackages');
});

test('processes every call sequentially and retains successful results around a per-call failure', async () => {
  const order = [];
  const batch = await processVapiToolCallBatch({ toolCallList: [
    call('call_a', 'getPackages'),
    call('call_b', 'unsupportedFunction'),
    call('call_c', 'getAvailableSlots', { date: '2026-12-22' }),
  ] }, async input => {
    order.push(input.toolCallId);
    if (input.name === 'unsupportedFunction') return { error: 'Unsupported tool.' };
    return { result: input.name };
  });

  assert.deepEqual(order, ['call_a', 'call_b', 'call_c']);
  assert.deepEqual(batch.body.results, [
    { toolCallId: 'call_a', result: 'getPackages' },
    { toolCallId: 'call_b', error: 'Unsupported tool.' },
    { toolCallId: 'call_c', result: 'getAvailableSlots' },
  ]);
});

test('processes a normal multi-call batch with one result for every unique call ID', async () => {
  const batch = await processVapiToolCallBatch({ toolCallList: [
    call('call_first', 'getPackages'),
    call('call_second', 'getAvailableSlots', { date: '2026-12-22' }),
  ] }, async input => ({ result: input.name }));

  assert.equal(batch.status, 200);
  assert.deepEqual(batch.body.results, [
    { toolCallId: 'call_first', result: 'getPackages' },
    { toolCallId: 'call_second', result: 'getAvailableSlots' },
  ]);
});

test('returns a per-call error for malformed arguments without dropping a valid sibling', async () => {
  let executions = 0;
  const batch = await processVapiToolCallBatch({ toolCallList: [
    { id: 'call_bad', function: { name: 'getPackages', arguments: '{not json}' } },
    call('call_good', 'getPackages'),
  ] }, async () => {
    executions += 1;
    return { result: 'ok' };
  });

  assert.equal(executions, 1);
  assert.deepEqual(batch.body.results, [
    { toolCallId: 'call_bad', error: 'Tool arguments are not valid JSON.' },
    { toolCallId: 'call_good', result: 'ok' },
  ]);
});

test('duplicate toolCallIds are rejected without executing either duplicate but preserve other calls', async () => {
  const executed = [];
  const batch = await processVapiToolCallBatch({ toolCallList: [
    call('call_dup', 'createBooking'),
    call('call_dup', 'cancelBooking'),
    call('call_unique', 'getPackages'),
  ] }, async input => {
    executed.push(input.toolCallId);
    return { result: 'ok' };
  });

  assert.deepEqual(executed, ['call_unique']);
  assert.deepEqual(batch.body.results, [
    { toolCallId: 'call_unique', result: 'ok' },
  ]);
  assert.equal(batch.body.results.some(result => result.toolCallId === 'call_dup'), false);
  assert.equal(batch.body.results.some(result => result.toolCallId === 'call_dup' && result.result), false);
  assert.equal(batch.diagnostics.duplicateIdCalls, 2);
});

test('a missing-ID call does not discard or execute alongside a valid sibling', async () => {
  const executed = [];
  const batch = await processVapiToolCallBatch({ toolCallList: [
    { function: { name: 'createBooking', arguments: '{}' } },
    call('call_valid', 'getPackages'),
  ] }, async input => {
    executed.push(input.toolCallId);
    return { result: 'ok' };
  });

  assert.equal(batch.status, 200);
  assert.deepEqual(executed, ['call_valid']);
  assert.deepEqual(batch.body.results, [{ toolCallId: 'call_valid', result: 'ok' }]);
  assert.equal(batch.diagnostics.uncorrelatedCalls, 1);
});

test('preserves a unique invalid ID exactly in an error result without dispatching it', async () => {
  const executed = [];
  const batch = await processVapiToolCallBatch({ toolCallList: [
    call('invalid/id', 'createBooking'),
    call('call_valid', 'getPackages'),
  ] }, async input => {
    executed.push(input.toolCallId);
    return { result: input.name };
  });

  assert.equal(batch.status, 200);
  assert.deepEqual(executed, ['call_valid']);
  assert.deepEqual(batch.body.results, [
    { toolCallId: 'invalid/id', error: 'Tool call ID is invalid; this call was not executed.' },
    { toolCallId: 'call_valid', result: 'getPackages' },
  ]);
});

test('keeps malformed envelopes from executing any calls', async () => {
  let executed = 0;
  const execute = async () => {
    executed += 1;
    return { result: 'ok' };
  };

  const missingList = await processVapiToolCallBatch({}, execute);
  const wrongListType = await processVapiToolCallBatch({ toolCallList: call('call_a', 'getPackages') }, execute);
  const conflictingAliases = await processVapiToolCallBatch({
    toolCallList: [call('call_a', 'getPackages')],
    toolCalls: [call('call_b', 'getPackages')],
  }, execute);

  assert.equal(missingList.status, 400);
  assert.equal(wrongListType.status, 400);
  assert.equal(conflictingAliases.status, 400);
  assert.equal(executed, 0);
});

test('over-limit batches return correlated errors without executing any call', async () => {
  let executed = false;
  const calls = Array.from({ length: 26 }, (_, index) => call(`call_${index}`, 'getPackages'));
  const batch = await processVapiToolCallBatch({ toolCallList: calls }, async () => {
    executed = true;
    return { result: 'must not run' };
  });

  assert.equal(batch.status, 200);
  assert.equal(executed, false);
  assert.equal(batch.body.results.length, 26);
  assert.deepEqual(batch.body.results[0], {
    toolCallId: 'call_0',
    error: 'Batch exceeds the supported limit; no calls were executed.',
  });
  assert.equal(batch.diagnostics.batchLimitExceeded, true);
});

test('accepts the legacy toolCalls alias and rejects conflicting aliases at the envelope boundary', async () => {
  const execute = async () => ({ result: 'ok' });
  const legacy = await processVapiToolCallBatch({ toolCalls: [call('call_legacy', 'getPackages')] }, execute);
  assert.equal(legacy.body.results[0].toolCallId, 'call_legacy');
  assert.equal(legacy.status, 200);
});

test('existing Vapi authentication middleware remains before the webhook route', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const authRegistration = source.indexOf('app.use(verifyVapiSecret)');
  const webhookRegistration = source.indexOf("app.post('/', async (req, res) =>");
  assert.ok(authRegistration >= 0 && webhookRegistration > authRegistration);
});

test('invalid or missing production Vapi credentials fail with 401 before webhook dispatch', () => {
  const guard = createVerifyVapiSecret({ NODE_ENV: 'production', VAPI_WEBHOOK_SECRET: 'expected-secret' });
  let nextCalls = 0;
  let statusCode;
  const res = {
    status(code) { statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  guard({ path: '/', headers: { 'x-vapi-secret': 'wrong-secret' } }, res, () => { nextCalls += 1; });
  assert.equal(statusCode, 401);
  assert.equal(nextCalls, 0);

  statusCode = undefined;
  guard({ path: '/', headers: {} }, res, () => { nextCalls += 1; });
  assert.equal(statusCode, 401);
  assert.equal(nextCalls, 0);

  guard({ path: '/', headers: { 'x-vapi-secret': 'expected-secret' } }, res, () => { nextCalls += 1; });
  assert.equal(nextCalls, 1);
});
