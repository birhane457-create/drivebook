'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const authPath = path.resolve(__dirname, '../middleware/auth.js');
const originalLoad = Module._load;
const previousRedisUrl = process.env.REDIS_URL;
process.env.REDIS_URL = 'redis://unit-test.invalid';
Module._load = function(request, parent, isMain) {
  if (parent?.filename === authPath && request === '../utils/config') {
    return { NODE_ENV: 'production', VAPI_WEBHOOK_SECRET: 'r6-test-secret' };
  }
  if (parent?.filename === authPath && request === 'ioredis') {
    return function RedisDisabledForTest() {
      throw new Error('Redis is disabled in this middleware test');
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

let verifyVapiSecret;
let restrictAccess;
try {
  ({ verifyVapiSecret, restrictAccess } = require(authPath));
} finally {
  Module._load = originalLoad;
  if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = previousRedisUrl;
}

function runPerimeter(method, pathname, headers = {}) {
  const req = { method, path: pathname, headers, socket: {} };
  const result = { status: null, body: null, passed: false };
  const res = {
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; },
  };
  verifyVapiSecret(req, res, () => {
    restrictAccess(req, res, () => { result.passed = true; });
  });
  return result;
}

test('requires Vapi secret for the retired local booking writer', () => {
  assert.deepEqual(runPerimeter('POST', '/api/bookings'), {
    status: 401,
    body: { error: 'Unauthorized', message: 'Invalid or missing x-vapi-secret header' },
    passed: false,
  });
});

test('only exact POST /api/bookings reaches its controlled 410 handler', () => {
  assert.equal(runPerimeter('POST', '/api/bookings', { 'x-vapi-secret': 'r6-test-secret' }).passed, true);
  assert.equal(runPerimeter('POST', '/api/bookings/other', { 'x-vapi-secret': 'r6-test-secret' }).status, 403);
  assert.equal(runPerimeter('POST', '/api/bookings-extra', { 'x-vapi-secret': 'r6-test-secret' }).status, 403);
  assert.equal(runPerimeter('GET', '/api/bookings', { 'x-vapi-secret': 'r6-test-secret' }).status, 403);
});

test('requires the Vapi secret and exact method for phone-only lookup retirement', () => {
  assert.equal(runPerimeter('GET', '/api/bookings/lookup').status, 401);
  assert.equal(runPerimeter('GET', '/api/bookings/lookup', { 'x-vapi-secret': 'r6-test-secret' }).passed, true);
  assert.equal(runPerimeter('POST', '/api/bookings/lookup', { 'x-vapi-secret': 'r6-test-secret' }).status, 403);
});

test('only the retired policy route is passed to a local 410 handler', () => {
  const secret = { 'x-vapi-secret': 'r6-test-secret' };
  assert.equal(runPerimeter('GET', '/api/bookings/bkg-1/cancellation-policy', secret).passed, true);
  assert.equal(runPerimeter('GET', '/api/bookings/bkg-1', secret).status, 403);
});

test('only the exact retired instructor lookup is exempted from the route allowlist', () => {
  const secret = { 'x-vapi-secret': 'r6-test-secret' };
  assert.equal(runPerimeter('GET', '/api/instructor/lookup', secret).passed, true);
  assert.equal(runPerimeter('GET', '/api/instructor/other', secret).status, 403);
});

test('Vapi public dispatcher namespace still requires the Vapi secret', () => {
  assert.equal(runPerimeter('POST', '/api/public/bookings/bulk', { 'x-vapi-secret': 'r6-test-secret' }).passed, true);
  assert.equal(runPerimeter('POST', '/api/public/bookings/bulk').status, 401);
});
