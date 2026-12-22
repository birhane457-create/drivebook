'use strict';

/**
 * Read the called destination number only from Vapi's authenticated event
 * metadata. Never accept tool arguments, transcripts, caller claims, or
 * request-body provider IDs as provider identity.
 */
const E164_NUMBER = /^\+[1-9][0-9]{7,14}$/;

function getTrustedInboundNumber(message) {
  const number = message?.phoneNumber?.number;
  return typeof number === 'string' && E164_NUMBER.test(number) ? number : null;
}

function getFirstVapiToolCall(message) {
  if (Array.isArray(message?.toolCallList)) return message.toolCallList[0] || null;
  if (Array.isArray(message?.toolCalls)) return message.toolCalls[0] || null;
  return null;
}

module.exports = { getTrustedInboundNumber, getFirstVapiToolCall };
