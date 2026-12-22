'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const proxyPath = path.resolve(__dirname, '../routes/main-app-proxy.js');
const originalLoad = Module._load;
const handlers = new Map();
let axiosCalls = 0;
let lastProxyRequest = null;
let proxyResponse = null;

const router = new Proxy({}, {
  get(_target, property) {
    if (typeof property !== 'string') return undefined;
    return (route, ...callbacks) => {
      handlers.set(`${property.toUpperCase()} ${route}`, callbacks.at(-1));
      return router;
    };
  },
});

const moduleStubs = {
  express: { Router: () => router },
  axios: async request => {
    axiosCalls += 1;
    lastProxyRequest = request;
    if (proxyResponse) return proxyResponse;
    throw new Error(`Unexpected upstream request: ${String(request?.url || '')}`);
  },
  '../utils/config': {
    DRIVEBOOK_BASE_URL: 'https://drivebook.test',
    DRIVEBOOK_API_KEY: 'test-voice-service-key',
    PROXY_TIMEOUT_MS: 1000,
  },
  '../utils/logger': {
    logInfo() {},
    logWarning() {},
    logError() {},
  },
  '../services/voice-session-service': {
    normalisePhone: value => value,
    saveSession: async () => {},
  },
  '../services/sms-service': {},
  '../utils/agents': { httpAgent: {}, httpsAgent: {} },
};

test('legacy generic Railway booking lookup returns 410 without forwarding upstream', async () => {
  Module._load = function(request, parent, isMain) {
    if (parent?.filename === proxyPath && Object.hasOwn(moduleStubs, request)) {
      return moduleStubs[request];
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    require(proxyPath);
  } finally {
    Module._load = originalLoad;
  }

  const handler = handlers.get('GET /bookings/lookup');
  assert.equal(typeof handler, 'function', 'lookup route is registered');

  const result = {};
  const response = {
    status(code) {
      result.status = code;
      return this;
    },
    json(body) {
      result.body = body;
      return this;
    },
  };

  await handler({ query: { phone: '0400123456' } }, response);

  assert.equal(result.status, 410);
  assert.equal(result.body.code, 'PROVIDER_SCOPE_REQUIRED');
  assert.equal(axiosCalls, 0, 'legacy phone-only input never reaches DriveBook');

  const policyHandler = handlers.get('GET /bookings/:id/cancellation-policy');
  assert.equal(typeof policyHandler, 'function', 'legacy cancellation-policy compatibility route is registered');
  const policyResult = {};
  const policyResponse = {
    status(code) { policyResult.status = code; return this; },
    json(body) { policyResult.body = body; return this; },
    send(body) { policyResult.body = body; return this; },
  };
  await policyHandler({ params: { id: 'booking-1' } }, policyResponse);
  assert.equal(policyResult.status, 410);
  assert.equal(policyResult.body.code, 'VERIFIED_RECEPTIONIST_ROUTE_REQUIRED');
  assert.equal(axiosCalls, 0, 'legacy policy path is retired without forwarding');

  const genericDetailHandler = handlers.get('GET /public/bookings/:id');
  assert.equal(typeof genericDetailHandler, 'function', 'generic detail proxy route is registered');
  proxyResponse = {
    status: 401,
    headers: { 'content-type': 'application/json' },
    data: { error: 'Trusted receptionist context is invalid.' },
  };
  const proxied = {};
  const detailResponse = {
    status(code) { proxied.status = code; return this; },
    json(body) { proxied.body = body; return this; },
    send(body) { proxied.body = body; return this; },
  };
  await genericDetailHandler({
    params: { id: 'booking-1' },
    headers: { 'x-receptionist-called-number': '+61412345678' },
    query: {},
    socket: { remoteAddress: '127.0.0.1' },
    requestId: 'generic-proxy-test',
  }, detailResponse);
  assert.equal(proxied.status, 401);
  assert.equal(lastProxyRequest.headers['x-api-key'], 'test-voice-service-key');
  assert.equal(lastProxyRequest.headers['x-receptionist-called-number'], undefined,
    'generic proxy strips spoofed called-line context; upstream authorization fails closed');
  proxyResponse = null;
});

test('legacy local booking writer returns 410 without persistence or SMS modules', async () => {
  const bookingRoutePath = path.resolve(__dirname, '../routes/booking-api.js');
  const bookingHandlers = new Map();
  const bookingRouter = {
    post(route, ...callbacks) {
      bookingHandlers.set(`POST ${route}`, callbacks.at(-1));
      return this;
    },
  };
  Module._load = function(request, parent, isMain) {
    if (parent?.filename === bookingRoutePath && request === 'express') {
      return { Router: () => bookingRouter };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    require(bookingRoutePath);
  } finally {
    Module._load = originalLoad;
  }

  const handler = bookingHandlers.get('POST /');
  assert.equal(typeof handler, 'function', 'retired POST handler is registered');
  const result = {};
  const response = {
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; },
  };
  await handler({ body: { instructorId: 'model-provider', clientPhone: '+61412345678' } }, response);
  assert.equal(result.status, 410);
  assert.equal(result.body.code, 'BOOKING_ROUTE_RETIRED');
  assert.equal(result.body.replacement, undefined);
});

test('Vapi lookup dispatch resolves provider from the called line and forwards OTP proof', async () => {
  const serverPath = path.resolve(__dirname, '../server.js');
  const serverHandlers = new Map();
  const upstreamCalls = [];
  const app = {
    disable() { return this; },
    set() { return this; },
    use() { return this; },
    get(route, ...callbacks) {
      serverHandlers.set('GET ' + route, callbacks.at(-1));
      return this;
    },
    post(route, ...callbacks) {
      serverHandlers.set('POST ' + route, callbacks.at(-1));
      return this;
    },
    listen() {
      throw new Error('Test server must not listen on a network port');
    },
  };
  const express = Object.assign(() => app, {
    json: () => () => {},
    urlencoded: () => () => {},
    static: () => () => {},
  });
  const config = {
    ALLOWED_ORIGINS: ['http://localhost:3000'],
    DRIVEBOOK_BASE_URL: 'https://drivebook.test',
    DRIVEBOOK_API_KEY: 'test-voice-service-key',
    PROXY_TIMEOUT_MS: 1000,
    VAPI_ASSISTANT_ID: '',
    NODE_ENV: 'test',
    PORT: 0,
  };
  const fakeAxios = async request => {
    upstreamCalls.push(request);
    if (request.url.includes('/api/voice/instructors/lookup')) {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: { providerId: 'trusted-provider' },
      };
    }
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      data: { bookings: [{ id: 'booking-1', provider: { id: 'trusted-provider' } }] },
    };
  };
  const noop = () => () => {};
  const serverStubs = {
    express,
    axios: fakeAxios,
    helmet: noop,
    cors: noop,
    morgan: noop,
    './utils/config': config,
    './utils/logger': { logInfo() {}, logWarning() {}, logError() {} },
    './utils/prisma': { $disconnect: async () => {} },
    './utils/agents': { httpAgent: {}, httpsAgent: {} },
    './routes/booking-api': {},
    './routes/instructor-api': {},
    './routes/main-app-proxy': {},
    './middleware/auth': {
      restrictAccess: noop(),
      hideApiDocs: noop(),
      verifyVapiSecret: noop(),
      ipRateLimit: noop(),
    },
    './services/voice-session-service': { getMetrics: () => ({}) },
  };
  const previousVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  Module._load = function(request, parent, isMain) {
    if (parent?.filename === serverPath && Object.hasOwn(serverStubs, request)) {
      return serverStubs[request];
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    require(serverPath);
  } finally {
    Module._load = originalLoad;
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
  }

  const webhook = serverHandlers.get('POST /');
  assert.equal(typeof webhook, 'function', 'Vapi webhook is registered');
  const token = 'cancel.' + 'a'.repeat(64);
  const result = {};
  const response = {
    status(code) {
      result.status = code;
      return this;
    },
    json(body) {
      result.body = body;
      return this;
    },
    send(body) {
      result.body = body;
      return this;
    },
  };
  await webhook({
    requestId: 'm2-test',
    socket: { remoteAddress: '127.0.0.1' },
    body: {
      message: {
        type: 'tool-calls',
        phoneNumber: { number: '+61412345678' },
        call: { id: 'call-m2' },
        toolCallList: [{
          id: 'tool-m2',
          type: 'function',
          function: {
            name: 'lookupBookings',
            arguments: {
              phone: '+61412345678',
              providerId: 'model-provider',
              purpose: 'cancel',
              verificationToken: token,
            },
          },
        }],
      },
    },
  }, response);

  assert.equal(result.status, 200);
  assert.equal(upstreamCalls.length, 2, 'provider authorization runs before booking lookup');
  assert.equal(upstreamCalls[0].data.calledNumber, '+61412345678');
  assert.equal(upstreamCalls[0].data.providerId, undefined);
  assert.match(upstreamCalls[1].url, /providerId=trusted-provider/);
  assert.match(upstreamCalls[1].url, /purpose=cancel/);
  assert.doesNotMatch(upstreamCalls[1].url, /model-provider|verificationToken/);
  assert.equal(upstreamCalls[1].headers['x-verification-token'], token);
  assert.equal(upstreamCalls[1].headers['x-api-key'], 'test-voice-service-key');
  assert.equal(upstreamCalls[1].headers['x-receptionist-called-number'], '+61412345678');
  assert.deepEqual(result.body, {
    bookings: [{ id: 'booking-1', provider: { id: 'trusted-provider' } }],
    summary: 'The request completed successfully.',
  });
});
