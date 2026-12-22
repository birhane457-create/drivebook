'use strict';

const { createHash } = require('node:crypto');

const UNTRUSTED_IDENTITY_FIELDS = new Set([
  'providerid', 'provider_id', 'instructorid', 'instructor_id',
  'provideruserid', 'provider_user_id', 'businessid', 'business_id',
  'assignedto', 'assigned_to', 'schoolid', 'ownerid', 'owneruserid', 'userid', 'trustedproviderid',
  'callednumber', 'called_number', 'phonenumber', 'phone_number',
  'instructorquery', 'provider', 'instructor',
]);

const PHONE_TOOL_POLICIES = Object.freeze({
  getInstructorRecommendations: { action: 'book', searchResults: true },
  findInstructors: { action: 'book', searchResults: true },
  searchInstructorsByLocation: { action: 'book', searchResults: true },
  getPackages: { action: 'book', providerField: 'providerId' },
  getAvailableSlots: { actionForPurpose: true, defaultAction: 'book', providerField: 'providerId' },
  checkAvailability: { action: 'book', providerField: 'providerId' },
  validateLocation: { action: 'book' },
  checkServiceArea: { action: 'book', providerField: 'providerId' },
  createBooking: { action: 'book', providerField: 'providerId', idempotent: true },
  lookupBookings: { purposeAction: true, providerField: 'providerId', requireVerification: true },
  getPublicBooking: { purposeAction: true, requireVerification: true, bookingId: true },
  getBookingTimeline: { purposeOrMessage: true, bookingId: true, requireCustomerProof: true },
  getPaymentStatus: { action: 'message', bookingId: true, requirePaymentToken: true },
  getPaymentSummary: { action: 'message', bookingId: true, requirePaymentToken: true },
  getCancellationPolicy: { action: 'cancel', bookingId: true, requireVerification: true },
  cancelBooking: { action: 'cancel', bookingId: true, requireVerification: true },
  rescheduleBooking: { action: 'reschedule', bookingId: true, requireVerification: true },
  sendOtp: { purposeAction: true, requirePurpose: true },
  confirmOtp: { purposeAction: true, requirePurpose: true },
  lookupInstructor: { lookup: true },
  prepareBookingProposal: { confirmationWorkflow: 'prepare-booking' },
  prepareCancellationProposal: { confirmationWorkflow: 'prepare-cancellation' },
  prepareRescheduleProposal: { confirmationWorkflow: 'prepare-reschedule' },
  executeConfirmedProposal: { confirmationWorkflow: 'execute-confirmed' },
  submitPhoneCallback: { phoneCallback: true, action: 'message' },
  healthCheck: { publicHealth: true },
});

function purposeFromToken(token) {
  if (typeof token !== 'string') return null;
  const match = /^(cancel|reschedule)\.[a-f0-9]{64}$/i.exec(token);
  return match ? match[1].toLowerCase() : null;
}

function getPhoneToolPolicy(toolName, args = {}) {
  const policy = PHONE_TOOL_POLICIES[toolName];
  if (!policy) return null;
  if (policy.publicHealth || policy.lookup || policy.confirmationWorkflow || policy.phoneCallback) return { ...policy };

  const tokenPurpose = purposeFromToken(args.verificationToken);
  const requestedPurpose = args.purpose;
  const allowedPurposes = policy.actionForPurpose
    ? ['book', 'cancel', 'reschedule']
    : ['cancel', 'reschedule'];
  if (requestedPurpose && !allowedPurposes.includes(requestedPurpose)) return null;
  if (tokenPurpose && requestedPurpose && tokenPurpose !== requestedPurpose) return null;
  const action = policy.purposeOrMessage
    ? (tokenPurpose || ((args.paymentToken || args.token) ? 'message' : null))
    : policy.actionForPurpose
      ? (requestedPurpose || policy.defaultAction)
      : (policy.action || tokenPurpose || requestedPurpose);
  if (!action) return null;
  if (policy.requirePurpose && !['cancel', 'reschedule'].includes(action)) return null;
  if (policy.requireVerification && (!tokenPurpose || tokenPurpose !== action)) return null;
  if (policy.requireCustomerProof && !tokenPurpose && !args.paymentToken && !args.token) return null;
  if (policy.requirePaymentToken && !args.paymentToken && !args.token) return null;
  return { ...policy, action };
}

function sanitizePhoneToolArgs(toolName, args, trustedProviderId) {
  const policy = PHONE_TOOL_POLICIES[toolName];
  if (!policy) return null;
  const clean = { ...(args && typeof args === 'object' && !Array.isArray(args) ? args : {}) };
  for (const key of Object.keys(clean)) {
    const normalized = key.replace(/[A-Z]/g, value => `_${value.toLowerCase()}`).toLowerCase();
    if (UNTRUSTED_IDENTITY_FIELDS.has(normalized) || UNTRUSTED_IDENTITY_FIELDS.has(key.toLowerCase())) {
      delete clean[key];
    }
  }
  if (policy.lookup) return {};
  if (policy.providerField) {
    if (typeof trustedProviderId !== 'string' || trustedProviderId.length === 0) return null;
    clean[policy.providerField] = trustedProviderId;
  }
  return clean;
}

function buildPhoneAuthorizationPayload(toolName, policy, args, calledNumber) {
  const bookingId = args?.id || args?.bookingId || null;
  const verificationToken = typeof args?.verificationToken === 'string' ? args.verificationToken : undefined;
  const paymentToken = typeof args?.paymentToken === 'string'
    ? args.paymentToken
    : (typeof args?.token === 'string' ? args.token : undefined);
  return {
    calledNumber,
    action: policy.action,
    ...(bookingId ? { bookingId } : {}),
    ...(verificationToken ? { verificationToken } : {}),
    ...(paymentToken ? { paymentToken } : {}),
    ...(policy.requireVerification ? { requireVerification: true } : {}),
    ...(policy.requireCustomerProof ? { requireCustomerProof: true } : {}),
    ...(policy.requirePaymentToken ? { requirePaymentToken: true } : {}),
    ...(toolName === 'getBookingTimeline' && verificationToken ? { includePaymentToken: true } : {}),
  };
}

function scopeSearchResultsToProvider(data, providerId) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const key = ['recommendations', 'providers', 'instructors'].find(candidate => Array.isArray(data[candidate]));
  if (!key) return null;
  const scoped = data[key].filter(item => item && (item.id === providerId || item.providerId === providerId));
  return {
    ...data,
    [key]: scoped,
    count: scoped.length,
    total: scoped.length,
    totalPages: scoped.length ? 1 : 0,
    message: scoped.length
      ? 'The assigned provider is available for this receptionist line.'
      : 'No matching provider is available on this receptionist line.',
  };
}

function createPhoneBookingIdempotencyKey(providerId, toolCallId) {
  if (typeof providerId !== 'string' || !providerId || typeof toolCallId !== 'string' || !toolCallId) return null;
  return 'vapi-' + createHash('sha256').update(`${providerId}:${toolCallId}`).digest('hex');
}

module.exports = {
  PHONE_TOOL_POLICIES,
  getPhoneToolPolicy,
  purposeFromToken,
  sanitizePhoneToolArgs,
  buildPhoneAuthorizationPayload,
  scopeSearchResultsToProvider,
  createPhoneBookingIdempotencyKey,
};
