'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getTrustedInboundNumber,
  getFirstVapiToolCall,
} = require('../utils/trusted-inbound-number');

test('uses the called number in Vapi server metadata', () => {
  const message = {
    phoneNumber: { number: '+61412345678' },
    toolCallList: [{
      function: {
        arguments: {
          called_number: '+61499999999',
          phone: '+61488888888',
          providerId: 'provider-attacker',
        },
      },
    }],
  };

  assert.equal(getTrustedInboundNumber(message), '+61412345678');
});

test('reads modern Vapi tool-call entries and their IDs', () => {
  const message = {
    toolCallList: [{ id: 'tool-call-1', function: { name: 'lookupInstructor' } }],
    toolCalls: [{ id: 'legacy-call', function: { name: 'legacy' } }],
  };
  assert.equal(getFirstVapiToolCall(message).id, 'tool-call-1');
  assert.equal(getFirstVapiToolCall({ toolCalls: message.toolCalls }).id, 'legacy-call');
});

test('does not accept phone or provider identity from tool arguments', () => {
  const message = {
    toolCallList: [{
      function: {
        arguments: {
          called_number: '+61412345678',
          phone: '+61412345678',
          providerId: 'provider-attacker',
        },
      },
    }],
  };

  assert.equal(getTrustedInboundNumber(message), null);
});

test('rejects invalid called-number metadata', () => {
  assert.equal(getTrustedInboundNumber({ phoneNumber: { number: '0412345678' } }), null);
  assert.equal(getTrustedInboundNumber({ phoneNumber: { number: '+01234567' } }), null);
  assert.equal(getTrustedInboundNumber({ phoneNumber: { number: '+123' } }), null);
  assert.equal(getTrustedInboundNumber(null), null);
});
