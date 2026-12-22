'use strict';

const express    = require('express');
const path       = require('path');
const helmet     = require('helmet');
const cors       = require('cors');
const morgan     = require('morgan');
const axios      = require('axios');
const { randomUUID } = require('crypto');
const config     = require('./utils/config');
const logger     = require('./utils/logger');
const prisma     = require('./utils/prisma');
const { httpAgent, httpsAgent } = require('./utils/agents'); // shared keep-alive agents

const bookingRouter      = require('./routes/booking-api');
const instructorRouter   = require('./routes/instructor-api');
const mainAppProxyRouter = require('./routes/main-app-proxy');
const { restrictAccess, hideApiDocs, verifyVapiSecret, ipRateLimit } = require('./middleware/auth');
const voiceSession = require('./services/voice-session-service');
const { getTrustedInboundNumber } = require('./utils/trusted-inbound-number');
const { processVapiToolCallBatch } = require('./utils/vapi-tool-batch');
const {
  getPhoneToolPolicy,
  sanitizePhoneToolArgs,
  buildPhoneAuthorizationPayload,
  scopeSearchResultsToProvider,
  createPhoneBookingIdempotencyKey,
} = require('./utils/phone-tool-policy');
const { createCorePhoneConfirmationClient } = require('./services/core-phone-confirmation-client');
const { createCorePhoneCallbackClient } = require('./services/core-phone-callback-client');
const { createPhoneCallbackOrchestrator } = require('./services/phone-callback-orchestrator');
const {
  DIRECT_MUTATION_TOOLS,
  createPhoneConfirmationOrchestrator,
} = require('./services/phone-confirmation-orchestrator');

// This client has no local or direct-mutation fallback. The corresponding core
// API is a separate dependency and must exist before telephone mutations work.
const phoneConfirmation = createPhoneConfirmationOrchestrator(
  createCorePhoneConfirmationClient({
    axios,
    baseUrl: config.DRIVEBOOK_BASE_URL,
    apiKey: config.DRIVEBOOK_API_KEY,
    timeoutMs: config.PROXY_TIMEOUT_MS || 15000,
  }),
);
const phoneCallback = createPhoneCallbackOrchestrator(
  createCorePhoneCallbackClient({
    axios,
    baseUrl: config.DRIVEBOOK_BASE_URL,
    apiKey: config.DRIVEBOOK_API_KEY,
    timeoutMs: config.PROXY_TIMEOUT_MS || 15000,
  }),
);

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

// ── CORS ──────────────────────────────────────────────────────────────────────
const corsOptions = {
  origin: config.ALLOWED_ORIGINS || ['http://localhost:3000', 'http://localhost:3001'],
  credentials: true,
  optionsSuccessStatus: 200,
};

// ── Global middleware ─────────────────────────────────────────────────────────
app.use(helmet());
app.use(cors(corsOptions));
// 10 MB: VAPI tool-call payloads include full transcripts (~95 KB per event).
// 1 MB was rejecting large calls mid-conversation.
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: false, limit: '10mb' }));
// tiny format in production to reduce log volume; combined in dev for debugging
app.use(morgan(config.NODE_ENV === 'production' ? 'tiny' : 'combined'));

// ── Request ID ────────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  req.requestId = req.headers['x-request-id'] || randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
});

// ── Request timeout ───────────────────────────────────────────────────────────
app.use((req, res, next) => {
  req.setTimeout(config.REQUEST_TIMEOUT, () => {
    logger.logWarning('Request timeout', {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
    });
    res.status(408).json({ error: 'Request timeout' });
  });
  next();
});

// ═════════════════════════════════════════════════════════════════════════════
// HEALTH CHECK — registered BEFORE security middleware so monitoring tools
// (Railway, UptimeRobot, etc.) are never blocked by verifyVapiSecret.
// ═════════════════════════════════════════════════════════════════════════════
app.get('/api/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const metrics = typeof voiceSession.getMetrics === 'function' ? voiceSession.getMetrics() : {};
    res.json({
      status: 'ok',
      uptime: process.uptime(),
      database: 'connected',
      timestamp: new Date().toISOString(),
      sessions: metrics.count || 0,
    });
  } catch (error) {
    logger.logError(error, { context: 'health-check' });
    res.status(503).json({
      status: 'error',
      uptime: process.uptime(),
      database: 'disconnected',
      timestamp: new Date().toISOString(),
    });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// SECURITY PERIMETER — applied AFTER health check
// ═════════════════════════════════════════════════════════════════════════════
app.use(hideApiDocs);
app.use(verifyVapiSecret);
app.use(ipRateLimit);
app.use(restrictAccess);

// ═════════════════════════════════════════════════════════════════════════════
// ROUTES
// ═════════════════════════════════════════════════════════════════════════════
app.use('/api/bookings',   bookingRouter);
app.use('/api/instructor', instructorRouter);
app.use('/api',            mainAppProxyRouter);

// ── Static docs ───────────────────────────────────────────────────────────────
app.use('/docs', express.static(path.join(__dirname, 'docs')));
app.get('/HOMEPAGE.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'docs', 'HOMEPAGE.html'));
});

// ═════════════════════════════════════════════════════════════════════════════
// VAPI WEBHOOK WITH TOOL DISPATCH
//
// VAPI sends ALL call events as POST / to serverUrl.
// Event types handled here:
//   assistant-request  → return { assistantId } or {} to use linked assistant
//   tool-calls         → dispatch to main DriveBook app via axios
//   everything else    → acknowledge with { received: true }
// ═════════════════════════════════════════════════════════════════════════════

const TOOL_DISPATCH = {
  // ── Instructor search ──
  getInstructorRecommendations: { method: 'GET',  targetPath: '/api/instructors/recommendations' },
  findInstructors:              { method: 'GET',  targetPath: '/api/instructors/recommendations' },
  searchInstructorsByLocation:  { method: 'GET',  targetPath: '/api/instructors/search' },
  // ── Packages & availability ──
  getPackages:                  { method: 'GET',  targetPath: '/api/packages' },
  getAvailableSlots:            { method: 'GET',  targetPath: '/api/availability/slots' },
  checkAvailability:            { method: 'POST', targetPath: '/api/availability' },
  // ── Location ──
  validateLocation:             { method: 'POST', targetPath: '/api/locations/validate' },
  checkServiceArea:             { method: 'GET',  targetPath: '/api/public/check-service-area' },
  // ── Booking lifecycle ──
  createBooking:                { method: 'POST', targetPath: '/api/public/bookings/bulk' },
  lookupBookings:               { method: 'GET',  targetPath: '/api/bookings/lookup' },
  getPublicBooking:             { method: 'GET',  targetPath: '/api/public/bookings/:id' },
  getBookingTimeline:           { method: 'GET',  targetPath: '/api/public/bookings/:id/timeline' },
  getPaymentStatus:             { method: 'GET',  targetPath: '/api/public/bookings/:id/payment-status' },
  getPaymentSummary:            { method: 'GET',  targetPath: '/api/public/bookings/:id/payment-summary', queryTokenField: 'paymentToken', queryTokenName: 'token' },
  getCancellationPolicy:        { method: 'GET',  targetPath: '/api/public/bookings/:id/cancellation-policy' },
  cancelBooking:                { method: 'POST', targetPath: '/api/public/bookings/:id/cancel' },
  rescheduleBooking:            { method: 'POST', targetPath: '/api/public/bookings/:id/reschedule' },
  // ── Identity verification (OTP) ──
  sendOtp:                      { method: 'POST', targetPath: '/api/verifications/otp' },
  confirmOtp:                   { method: 'POST', targetPath: '/api/verifications/otp/confirm' },
  // ── Instructor lookup ──
  lookupInstructor:             { method: 'GET',  targetPath: '/api/voice/instructors/lookup' },
  // ── Core-owned confirmed proposal contract (not implemented by this service) ──
  prepareBookingProposal:       { method: 'POST', targetPath: '/api/voice/receptionist/proposals/prepare' },
  prepareCancellationProposal:  { method: 'POST', targetPath: '/api/voice/receptionist/proposals/prepare' },
  prepareRescheduleProposal:    { method: 'POST', targetPath: '/api/voice/receptionist/proposals/prepare' },
  executeConfirmedProposal:     { method: 'POST', targetPath: '/api/voice/receptionist/proposals/execute-confirmed' },
  // ── Core-owned durable callback contract (not implemented by this service) ──
  submitPhoneCallback:          { method: 'POST', targetPath: '/api/voice/receptionist/callbacks' },
  // ── Internal ──
  healthCheck:                  { method: 'GET',  targetPath: '/api/health' },
};

async function dispatchToolCall(req, toolName, args, toolCallId) {
  const dispatch = TOOL_DISPATCH[toolName];
  if (!dispatch) {
    logger.logWarning('[VAPI tool-call] Unknown tool', { toolName, requestId: req.requestId });
    return { error: `Unsupported tool: ${toolName}` };
  }

  const message = req.body?.message;
  const policy = getPhoneToolPolicy(toolName, args);
  if (!policy) {
    return { error: 'The phone tool arguments do not meet the authorization requirements.' };
  }

  if (policy.confirmationWorkflow || DIRECT_MUTATION_TOOLS.has(toolName)) {
    return phoneConfirmation.dispatchToolCall(toolName, args, message, toolCallId);
  }
  if (policy.phoneCallback) {
    return phoneCallback.dispatchToolCall(args, message, toolCallId);
  }

  const baseUrl = config.DRIVEBOOK_BASE_URL.replace(/\/$/, '');
  const calledNumber = getTrustedInboundNumber(message);
  let trustedProviderId = null;
  let internalContext = null;

  // The health endpoint carries no provider/customer operation. Every other
  // phone tool re-resolves the assigned inbound line on each invocation.
  if (!policy.publicHealth) {
    if (!calledNumber) {
      return { error: 'Trusted inbound phone number is unavailable.' };
    }

    if (policy.lookup) {
      args = { calledNumber };
    } else {
      const bookingId = args.id || args.bookingId || null;
      if (policy.bookingId && (typeof bookingId !== 'string' || bookingId.length === 0 || bookingId.length > 128)) {
        return { error: 'A valid booking ID is required.' };
      }

      const verificationToken = typeof args.verificationToken === 'string' ? args.verificationToken : undefined;
      const paymentToken = typeof args.paymentToken === 'string'
        ? args.paymentToken
        : (typeof args.token === 'string' ? args.token : undefined);
      const authorizationPayload = buildPhoneAuthorizationPayload(
        toolName,
        policy,
        args,
        calledNumber,
      );
      try {
        const authorization = await axios({
          method: 'POST',
          url: `${baseUrl}/api/voice/instructors/lookup`,
          headers: {
            'content-type': 'application/json',
            ...(config.DRIVEBOOK_API_KEY ? { 'x-api-key': config.DRIVEBOOK_API_KEY } : {}),
            'x-request-id': req.requestId,
          },
          data: authorizationPayload,
          validateStatus: () => true,
          timeout: config.PROXY_TIMEOUT_MS || 15000,
          httpAgent,
          httpsAgent,
        });
        if (authorization.status < 200 || authorization.status >= 300 || !authorization.data?.providerId) {
          return {
            error: typeof authorization.data?.error === 'string'
              ? authorization.data.error
              : 'Unable to authorize this receptionist action.',
          };
        }
        internalContext = authorization.data;
        trustedProviderId = authorization.data.providerId;
        if (toolName === 'getBookingTimeline' && !paymentToken && internalContext.paymentToken) {
          args.token = internalContext.paymentToken;
        }
      } catch (error) {
        logger.logError(error, { requestId: req.requestId, toolName, phase: 'phone-tool-authorization' });
        return { error: 'Unable to verify the receptionist line.' };
      }

      args = sanitizePhoneToolArgs(toolName, args, trustedProviderId);
      if (!args) return { error: 'Unable to bind this tool to the assigned provider.' };
    }
  }

  // Resolve :id placeholder — never leak route params into query/body
  const id = args.id || args.bookingId || null;
  const resolvedPath = id ? dispatch.targetPath.replace(':id', encodeURIComponent(id)) : dispatch.targetPath;
  let targetUrl = `${baseUrl}${resolvedPath}`;

  // GET: append args as query params, excluding route-level id fields
  if (dispatch.method === 'GET' && Object.keys(args).length > 0) {
    const qs = Object.entries(args)
      .filter(([k, v]) => v !== undefined && v !== null && !['id', 'bookingId', 'verificationToken', 'paymentToken', 'token'].includes(k))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    if (qs) targetUrl += `?${qs}`;
  }

  // The existing payment-summary endpoint accepts its per-booking bearer
  // token as `token` in the query string. Keep the tool argument name stable
  // and translate it only for this declared dispatch contract.
  if (dispatch.queryTokenField) {
    const queryToken = args[dispatch.queryTokenField];
    if (typeof queryToken !== 'string' || queryToken.length === 0) {
      return { error: 'A payment token is required for this summary.' };
    }
    const separator = targetUrl.includes('?') ? '&' : '?';
    targetUrl += `${separator}${encodeURIComponent(dispatch.queryTokenName || 'token')}=${encodeURIComponent(queryToken)}`;
  }

  // POST: send args as JSON body, stripping route-level id fields
  let bodyData;
  if (dispatch.method !== 'GET') {
    const { id: _id, bookingId: _bookingId, ...cleanArgs } = args; // eslint-disable-line no-unused-vars
    bodyData = cleanArgs;
  }

  logger.logInfo('[VAPI tool-call] Dispatching', {
    toolName,
    method: dispatch.method,
    targetUrl: targetUrl.replace(/\?.*/, '?[params]'), // mask query values from logs
    requestId: req.requestId,
  });

  const headers = {
    'content-type': 'application/json',
    'x-forwarded-for': req.socket?.remoteAddress || req.ip || 'unknown',
    'x-request-id': req.requestId,
  };
  if (config.DRIVEBOOK_API_KEY) headers['x-api-key'] = config.DRIVEBOOK_API_KEY;
  if (typeof args.verificationToken === 'string') headers['x-verification-token'] = args.verificationToken;
  // Only the trusted Vapi metadata path, after provider preflight, can set this.
  if (!policy.publicHealth && !policy.lookup && calledNumber && trustedProviderId) {
    headers['x-receptionist-called-number'] = calledNumber;
  }
  const paymentToken = typeof args.paymentToken === 'string'
    ? args.paymentToken
    : (typeof args.token === 'string' ? args.token : null);
  if (paymentToken) headers['x-payment-token'] = paymentToken;
  if (toolName === 'createBooking' && typeof toolCallId === 'string' && trustedProviderId) {
    headers['Idempotency-Key'] = createPhoneBookingIdempotencyKey(trustedProviderId, toolCallId);
  }

  try {
    const response = await axios({
      method: dispatch.method,
      url: targetUrl,
      headers,
      data: bodyData,
      validateStatus: () => true,
      timeout: config.PROXY_TIMEOUT_MS || 15000,
      httpAgent,
      httpsAgent,
    });

    if (policy.searchResults && response.status >= 200 && response.status < 300) {
      const scopedData = scopeSearchResultsToProvider(response.data, trustedProviderId);
      if (!scopedData) {
        return { error: 'The instructor search response could not be safely scoped.' };
      }
      response.data = scopedData;
    }

    const contentType = response.headers?.['content-type'] || '';
    if (response.status < 200 || response.status >= 300) {
      return {
        error: typeof response.data?.error === 'string'
          ? response.data.error
          : `The requested tool failed with status ${response.status}.`,
      };
    }
    if (contentType.includes('application/json') && typeof response.data === 'object' && response.data !== null) {
      // Only inject summary if upstream hasn't already included one
      const outputData = { ...response.data, summary: response.data.summary || 'The request completed successfully.' };
      return { result: JSON.stringify(outputData) };
    }
    return { result: typeof response.data === 'string' ? response.data : JSON.stringify(response.data) };
  } catch (error) {
    logger.logError(error, { requestId: req.requestId, toolName, targetUrl: targetUrl.replace(/\?.*/, '?[params]') });
    return { error: 'Tool call failed — upstream error.' };
  }
}

app.post('/', async (req, res) => {
  const eventType = req.body?.message?.type || req.body?.type || 'unknown';
  const callId    = req.body?.message?.call?.id || req.body?.call?.id || 'unknown';
  logger.logInfo('[VAPI Event]', { eventType, callId, requestId: req.requestId });

  // VAPI asks which assistant should handle this call.
  // Return assistantId if configured, otherwise {} to use the phone number's linked assistant.
  if (eventType === 'assistant-request') {
    return res.json(config.VAPI_ASSISTANT_ID ? { assistantId: config.VAPI_ASSISTANT_ID } : {});
  }

  // VAPI is invoking a tool. Validate the tool name then dispatch.
  if (eventType === 'tool-calls') {
    const message = req.body?.message;
    const batch = await processVapiToolCallBatch(message, ({ toolCallId, name, args }) =>
      dispatchToolCall(req, name, args, toolCallId));
    if (batch.status === 400) {
      logger.logWarning('[VAPI tool-call] Rejected malformed batch', {
        requestId: req.requestId,
        error: batch.body.error,
      });
    } else if (
      batch.diagnostics && (
        batch.diagnostics.uncorrelatedCalls > 0 ||
        batch.diagnostics.duplicateIdCalls > 0 ||
        batch.diagnostics.invalidIdCalls > 0 ||
        batch.diagnostics.batchLimitExceeded
      )
    ) {
      // Do not log supplied IDs or arguments. Missing/duplicate IDs cannot be
      // safely correlated, but other calls in the event still receive results.
      logger.logWarning('[VAPI tool-call] Some calls were not safely correlated or dispatched', {
        requestId: req.requestId,
        ...batch.diagnostics,
      });
    }
    return res.status(batch.status).json(batch.body);
  }

  if (eventType === 'conversation-update') {
    const outcome = await phoneConfirmation.handleConversationUpdate(req.body?.message);
    if (outcome.status === 'unavailable' || outcome.status === 'rejected') {
      logger.logWarning('[VAPI confirmation] Caller decision was not accepted', {
        requestId: req.requestId,
        reason: outcome.reason,
      });
    }
    // Vapi treats conversation-update as informational. A failed or ambiguous
    // confirmation is never promoted locally; core must confirm before execute.
    return res.json({ received: true });
  }

  if (eventType === 'status-update' && req.body?.message?.status === 'ended') {
    const outcome = await phoneConfirmation.expireCallProposal(req.body?.message);
    if (outcome.status === 'unavailable') {
      logger.logWarning('[VAPI confirmation] Call-end proposal expiry was unavailable', {
        requestId: req.requestId,
      });
    }
    return res.json({ received: true });
  }

  // All other lifecycle events (call-start, call-end, speech-update, transcript, status-update, hang)
  res.json({ received: true });
});

// ═════════════════════════════════════════════════════════════════════════════
// ROOT & 404
// ═════════════════════════════════════════════════════════════════════════════
app.get('/', (req, res) => {
  res.json({
    name: 'drivebook-hybrid',
    version: '1.0.0',
    description: 'AI voice receptionist microservice for DriveBook',
    endpoints: {
      health:        'GET  /api/health',
      vapi_webhook:  'POST /',
      proxy:         'GET/POST /api/* → proxied to main DriveBook app',
    },
  });
});

app.use((_req, res) => {
  res.status(404).json({ error: 'Not Found' });
});

// ── Error handler ─────────────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  logger.logError(err, {
    requestId: req.requestId,
    method: req.method,
    path: req.path,
  });
  const status  = err.status || 500;
  const message = config.NODE_ENV === 'production' ? 'Internal Server Error' : err.message;
  res.status(status).json({ error: message, requestId: req.requestId });
});

// ═════════════════════════════════════════════════════════════════════════════
// SERVER (Railway / Docker / local — skipped on Vercel)
// ═════════════════════════════════════════════════════════════════════════════
if (process.env.VERCEL !== '1') {
  const server = app.listen(config.PORT, () => {
    logger.logInfo(`Server running on port ${config.PORT}`);
    logger.logInfo('Routes: /api/health (unguarded), /api/bookings, /api/instructor, /api (proxy), POST /');
  });

  const shutdown = async () => {
    logger.logInfo('Shutting down...');
    server.close(async () => {
      try {
        await prisma.$disconnect();
        logger.logInfo('Database disconnected');
        process.exit(0);
      } catch (error) {
        logger.logError(error, { context: 'shutdown' });
        process.exit(1);
      }
    });
    setTimeout(() => {
      logger.logError(new Error('Forced shutdown after timeout'));
      process.exit(1);
    }, 10000);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT',  shutdown);
  process.on('uncaughtException',  (error)  => { logger.logError(error, { context: 'uncaughtException' });  shutdown(); });
  process.on('unhandledRejection', (reason) => { logger.logError(new Error('Unhandled Rejection'), { reason }); shutdown(); });
}

module.exports = app;
