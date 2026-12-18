/**
 * Voice Service Authentication Middleware
 * 
 * Authenticates requests from the drivebook-hybrid voice service
 * using API key authentication.
 */

import { NextRequest, NextResponse } from 'next/server';

// Read the key at request time — capturing it at module load breaks when the
// environment is provisioned after the module is imported (tests, runtime
// secret rotation) and would permanently reject every voice request.
function currentVoiceServiceKey(): string | undefined {
  return process.env.VOICE_SERVICE_API_KEY;
}

if (!currentVoiceServiceKey()) {
  console.error('[voiceServiceAuth] VOICE_SERVICE_API_KEY is not set — all voice requests will be rejected')
};

export interface VoiceServiceRequest extends NextRequest {
  voiceService?: {
    authenticated: boolean;
    source: 'voice-service';
  };
}

export function authenticateVoiceService(req: NextRequest): { 
  authenticated: boolean; 
  error?: string;
  response?: NextResponse;
} {
  const apiKey = req.headers.get('x-api-key') || req.headers.get('authorization')?.replace('Bearer ', '');
  const vapiSecret = req.headers.get('x-vapi-secret');

  // Accept either the internal API key or the Vapi webhook secret (forwarded by the proxy)
  const configuredKey = currentVoiceServiceKey();
  const isValidApiKey = apiKey && configuredKey && apiKey === configuredKey;
  const isValidVapiSecret = vapiSecret && process.env.VAPI_WEBHOOK_SECRET && vapiSecret === process.env.VAPI_WEBHOOK_SECRET;

  if (!apiKey && !vapiSecret) {
    return {
      authenticated: false,
      error: 'Missing API key',
      response: NextResponse.json(
        { error: 'Missing API key. Include X-API-Key header.' },
        { status: 401 }
      )
    };
  }

  if (!isValidApiKey && !isValidVapiSecret) {
    return {
      authenticated: false,
      error: 'Invalid API key',
      response: NextResponse.json(
        { error: 'Invalid API key' },
        { status: 403 }
      )
    };
  }

  return { authenticated: true };
}

/**
 * Middleware wrapper for voice service endpoints
 */
export function withVoiceServiceAuth(
  handler: (req: NextRequest, context?: any) => Promise<NextResponse>
) {
  return async (req: NextRequest, context?: any) => {
    const auth = authenticateVoiceService(req);
    
    if (!auth.authenticated) {
      return auth.response!;
    }

    // Add voice service context to request
    (req as VoiceServiceRequest).voiceService = {
      authenticated: true,
      source: 'voice-service'
    };

    return handler(req, context);
  };
}
