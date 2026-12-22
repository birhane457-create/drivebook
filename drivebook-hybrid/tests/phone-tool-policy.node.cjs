'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PHONE_TOOL_POLICIES,
  getPhoneToolPolicy,
  sanitizePhoneToolArgs,
  buildPhoneAuthorizationPayload,
  scopeSearchResultsToProvider,
  createPhoneBookingIdempotencyKey,
} = require('../utils/phone-tool-policy');

test('every dispatched phone operation has an explicit policy', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(require.resolve('../server'), 'utf8');
  const block = source.match(/const TOOL_DISPATCH = \{([\s\S]*?)\n\};/);
  assert.ok(block, 'TOOL_DISPATCH declaration exists');
  const toolNames = [...block[1].matchAll(/^\s*([A-Za-z][A-Za-z0-9]*):\s*\{/gm)].map(match => match[1]);
  assert.deepEqual(toolNames.sort(), Object.keys(PHONE_TOOL_POLICIES).sort());
});

test('provider IDs and inbound numbers from tool arguments are removed and replaced', () => {
  const clean = sanitizePhoneToolArgs('createBooking', {
    providerId: 'attacker-provider',
    instructorId: 'other-instructor',
    providerUserId: 'other-user',
    businessId: 'other-business',
    assignedTo: 'other-provider',
    calledNumber: '+61400000000',
    phoneNumber: '+61400000000',
    accountHolderEmail: 'customer@example.test',
  }, 'trusted-provider');
  assert.equal(clean.providerId, 'trusted-provider');
  assert.equal(clean.instructorId, undefined);
  assert.equal(clean.providerUserId, undefined);
  assert.equal(clean.businessId, undefined);
  assert.equal(clean.assignedTo, undefined);
  assert.equal(clean.calledNumber, undefined);
  assert.equal(clean.phoneNumber, undefined);
  assert.equal(clean.accountHolderEmail, 'customer@example.test');
});

test('sensitive booking tools require matching purpose-bound verification', () => {
  const token = 'cancel.' + 'a'.repeat(64);
  assert.equal(getPhoneToolPolicy('cancelBooking', { verificationToken: token }).action, 'cancel');
  assert.equal(getPhoneToolPolicy('cancelBooking', {}), null);
  assert.equal(getPhoneToolPolicy('rescheduleBooking', { verificationToken: token }), null);
  assert.equal(getPhoneToolPolicy('lookupBookings', { verificationToken: token, purpose: 'cancel' }).action, 'cancel');
  assert.equal(getPhoneToolPolicy('lookupBookings', { verificationToken: token, purpose: 'reschedule' }), null);
  assert.equal(getPhoneToolPolicy('sendOtp', { purpose: 'login' }), null);
});

test('booking lookup requires purpose-bound OTP and replaces model provider scope', () => {
  const token = 'cancel.' + 'c'.repeat(64);
  assert.equal(getPhoneToolPolicy('lookupBookings', { purpose: 'cancel' }), null);
  assert.equal(getPhoneToolPolicy('lookupBookings', { purpose: 'reschedule', verificationToken: token }), null);

  const policy = getPhoneToolPolicy('lookupBookings', { purpose: 'cancel', verificationToken: token });
  assert.equal(policy.action, 'cancel');
  assert.equal(sanitizePhoneToolArgs('lookupBookings', {
    phone: '+61412345678',
    purpose: 'cancel',
    verificationToken: token,
    providerId: 'model-provider',
  }, null), null);

  const clean = sanitizePhoneToolArgs('lookupBookings', {
    phone: '+61412345678',
    purpose: 'cancel',
    verificationToken: token,
    providerId: 'model-provider',
  }, 'trusted-provider');
  assert.equal(clean.providerId, 'trusted-provider');
  assert.equal(clean.phone, '+61412345678');
});

test('authorization payload uses the trusted called number and includes OTP proof without provider input', () => {
  const token = 'reschedule.' + 'b'.repeat(64);
  const args = {
    id: 'booking-1',
    purpose: 'reschedule',
    verificationToken: token,
    providerId: 'attacker-provider',
    calledNumber: '+61400000000',
  };
  const policy = getPhoneToolPolicy('rescheduleBooking', args);
  const payload = buildPhoneAuthorizationPayload('rescheduleBooking', policy, args, '+61412345678');
  assert.deepEqual(payload, {
    calledNumber: '+61412345678',
    action: 'reschedule',
    bookingId: 'booking-1',
    verificationToken: token,
    requireVerification: true,
  });
});

test('payment reads require their per-booking token and stay line-scoped', () => {
  assert.equal(getPhoneToolPolicy('getPaymentStatus', { id: 'booking-1' }), null);
  assert.equal(getPhoneToolPolicy('getPaymentStatus', { id: 'booking-1', token: 'payment-token' }).action, 'message');
  assert.equal(sanitizePhoneToolArgs('getPaymentStatus', { id: 'booking-1', providerId: 'fake' }, 'trusted-provider').providerId, undefined);
});

test('search output only includes the trusted provider', () => {
  const result = scopeSearchResultsToProvider({
    recommendations: [{ id: 'trusted-provider' }, { id: 'attacker-provider' }],
    count: 2,
  }, 'trusted-provider');
  assert.deepEqual(result.recommendations, [{ id: 'trusted-provider' }]);
  assert.equal(result.count, 1);
  assert.equal(scopeSearchResultsToProvider({ success: true }, 'trusted-provider'), null);
});

test('booking retries with the same provider and Vapi tool call ID reuse an idempotency key', () => {
  const first = createPhoneBookingIdempotencyKey('provider-1', 'call-1');
  assert.equal(createPhoneBookingIdempotencyKey('provider-1', 'call-1'), first);
  assert.notEqual(createPhoneBookingIdempotencyKey('provider-2', 'call-1'), first);
  assert.equal(createPhoneBookingIdempotencyKey('provider-1', ''), null);
});
