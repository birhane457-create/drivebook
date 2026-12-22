import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { isPublicPath, matchesPath, middleware } from '../../middleware'

vi.mock('next-auth/jwt', () => ({ getToken: vi.fn() }))

const mockedGetToken = vi.mocked(getToken)

function makeRequest(
  pathname: string,
  options: { host?: string; headers?: Record<string, string>; cookies?: Record<string, string> } = {},
): NextRequest {
  const host = options.host ?? 'drivebook.com.au'
  const requestUrl = new URL(pathname, `https://${host}`)
  const headers = new Headers(options.headers)
  headers.set('host', host)
  const nextUrl = new URL(requestUrl.toString()) as URL & { clone: () => URL }
  nextUrl.clone = () => new URL(requestUrl.toString())

  return {
    url: requestUrl.toString(),
    headers,
    nextUrl,
    cookies: { get: (name: string) => options.cookies?.[name] ? { value: options.cookies[name] } : undefined },
  } as unknown as NextRequest
}

function forwardedHeaders(calls: unknown[][], argumentIndex = 0, callIndex = 0): Headers {
  const options = calls[callIndex]?.[argumentIndex] as { request?: { headers?: Headers } } | undefined
  if (!options?.request?.headers) throw new Error('Expected middleware to forward sanitized request headers')
  return options.request.headers
}

describe('middleware security routing (actual middleware function)', () => {
  const originalMaintenanceMode = process.env.MAINTENANCE_MODE
  const originalMaintenanceBypassKey = process.env.MAINTENANCE_BYPASS_KEY
  const originalRootDomain = process.env.NEXT_PUBLIC_ROOT_DOMAIN

  beforeEach(() => {
    process.env.MAINTENANCE_MODE = 'false'
    process.env.NEXT_PUBLIC_ROOT_DOMAIN = 'drivebook.com.au'
    mockedGetToken.mockReset()
    mockedGetToken.mockResolvedValue(null)
    vi.spyOn(NextResponse, 'next')
    vi.spyOn(NextResponse, 'rewrite')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalMaintenanceMode === undefined) delete process.env.MAINTENANCE_MODE
    else process.env.MAINTENANCE_MODE = originalMaintenanceMode
    if (originalMaintenanceBypassKey === undefined) delete process.env.MAINTENANCE_BYPASS_KEY
    else process.env.MAINTENANCE_BYPASS_KEY = originalMaintenanceBypassKey
    if (originalRootDomain === undefined) delete process.env.NEXT_PUBLIC_ROOT_DOMAIN
    else process.env.NEXT_PUBLIC_ROOT_DOMAIN = originalRootDomain
  })

  it('matches public paths exactly or at a segment boundary, with root exact only', () => {
    expect(isPublicPath('/')).toBe(true)
    expect(isPublicPath('/dashboard')).toBe(false)
    expect(isPublicPath('/login')).toBe(true)
    expect(isPublicPath('/login/reset')).toBe(true)
    expect(isPublicPath('/login-extra')).toBe(false)
    expect(isPublicPath('/api/auth/session')).toBe(true)
    expect(isPublicPath('/api/authentication')).toBe(false)
    expect(matchesPath('/api/bookings/lookup', '/api/bookings')).toBe(true)
    expect(matchesPath('/api/bookings-extra/lookup', '/api/bookings')).toBe(false)
  })

  it.each([
    '/',
    '/login',
    '/login/reset',
    '/auth/forgot-password',
    '/reset-password?token=test-token',
    '/instructors/provider-a',
    '/book/provider-a',
    '/api/auth/session',
  ])('keeps intended public route %s accessible without a session', async pathname => {
    const response = await middleware(makeRequest(pathname))
    expect(response.status).toBe(200)
    expect(mockedGetToken).not.toHaveBeenCalled()
  })

  it.each([
    '/dashboard',
    '/business-setup',
    '/onboarding/start',
    '/staff',
    '/api/admin/bookings',
    '/api/instructor/pda-configs',
    '/api/client/bookings',
    '/api/admin/register/untrusted-child',
    '/api/bookings/mobile/id/nested-child',
    '/api/bookings/lookup?phone=%2B61400000000',
    '/api/bookings/lookup?providerId=',
  ])('requires a session for protected route %s', async pathname => {
    const response = await middleware(makeRequest(pathname))
    if (pathname.startsWith('/api/')) {
      expect(response.status).toBe(401)
      await expect(response.json()).resolves.toEqual({ error: 'Unauthorized' })
    } else {
      expect(response.status).toBe(307)
      expect(response.headers.get('location')).toContain('/login?callbackUrl=')
    }
    expect(mockedGetToken).toHaveBeenCalledTimes(2)
  })

  it.each([
    { host: 'drivebook.com.au', label: 'own domain' },
    { host: 'coach.drivebook.com.au', label: 'provider subdomain' },
    { host: 'school.example', label: 'custom domain' },
    { host: 'drivebook-preview.vercel.app', label: 'Vercel preview' },
  ])('does not let $label host routing bypass API authentication', async ({ host }) => {
    const response = await middleware(makeRequest('/api/admin/bookings', { host }))
    expect(response.status).toBe(401)
    expect(response.headers.get('x-middleware-rewrite')).toBeNull()
    expect(mockedGetToken).toHaveBeenCalledTimes(2)
  })

  it.each(['drivebook.com.au', 'coach.drivebook.com.au', 'school.example', 'drivebook-preview.vercel.app'])(
    'requires a session for protected dashboard routes on %s', async host => {
      const response = await middleware(makeRequest('/dashboard', { host }))
      expect(response.status).toBe(307)
      expect(response.headers.get('location')).toContain('/login?callbackUrl=')
      expect(mockedGetToken).toHaveBeenCalledTimes(2)
    },
  )

  it.each(['drivebook.com.au', 'coach.drivebook.com.au', 'school.example', 'drivebook-preview.vercel.app'])(
    'does not expose the legacy unscoped lookup through %s', async host => {
      const response = await middleware(makeRequest('/api/bookings/lookup?phone=%2B61400000000', { host }))
      expect(response.status).toBe(401)
      expect(mockedGetToken).toHaveBeenCalledTimes(2)
    },
  )

  it('does not let a spoofed x-custom-domain header bypass authentication', async () => {
    const response = await middleware(makeRequest('/api/admin/bookings', {
      headers: { 'x-custom-domain': 'school.example' },
    }))
    expect(response.status).toBe(401)
    expect(mockedGetToken).toHaveBeenCalledTimes(2)
    expect(NextResponse.next).not.toHaveBeenCalled()
  })

  it('strips spoofed tenant headers before forwarding an authenticated request', async () => {
    mockedGetToken.mockResolvedValue({ sub: 'user-1' } as never)
    const response = await middleware(makeRequest('/api/admin/bookings', {
      headers: { 'x-custom-domain': 'school.example' },
    }))
    expect(response.status).toBe(200)
    expect(forwardedHeaders(vi.mocked(NextResponse.next).mock.calls as unknown[][]).has('x-custom-domain')).toBe(false)
  })

  it('preserves custom-domain homepage rewriting while sanitizing request headers', async () => {
    const response = await middleware(makeRequest('/', {
      host: 'school.example',
      headers: { 'x-custom-domain': 'attacker.example' },
    }))
    expect(response.status).toBe(200)
    expect(new URL(response.headers.get('x-middleware-rewrite')!).pathname).toBe('/custom-domain')
    expect(response.headers.get('x-custom-domain')).toBe('school.example')
    expect(forwardedHeaders(vi.mocked(NextResponse.rewrite).mock.calls as unknown[][], 1).has('x-custom-domain')).toBe(false)
    expect(mockedGetToken).not.toHaveBeenCalled()
  })

  it('uses path boundaries for custom-domain passthrough routes', async () => {
    const publicBookRoute = await middleware(makeRequest('/book/provider-a', { host: 'school.example' }))
    expect(publicBookRoute.headers.get('x-middleware-rewrite')).toBeNull()

    const similarlyPrefixedRoute = await middleware(makeRequest('/booked', { host: 'school.example' }))
    expect(new URL(similarlyPrefixedRoute.headers.get('x-middleware-rewrite')!).pathname)
      .toBe('/custom-domain/booked')
  })

  it('preserves provider-subdomain rewriting without skipping protected checks', async () => {
    const publicHome = await middleware(makeRequest('/', { host: 'coach.drivebook.com.au' }))
    expect(new URL(publicHome.headers.get('x-middleware-rewrite')!).pathname).toBe('/subdomain/coach')
    expect(publicHome.headers.get('x-subdomain')).toBe('coach')

    const protectedApi = await middleware(makeRequest('/api/admin/bookings', { host: 'coach.drivebook.com.au' }))
    expect(protectedApi.status).toBe(401)
    expect(protectedApi.headers.get('x-middleware-rewrite')).toBeNull()
  })

  it('uses the trusted host, not spoofed tenant headers, for provider-subdomain rewrites', async () => {
    const response = await middleware(makeRequest('/', {
      host: 'coach.drivebook.com.au',
      headers: { 'x-custom-domain': 'attacker.example' },
    }))
    expect(new URL(response.headers.get('x-middleware-rewrite')!).pathname).toBe('/subdomain/coach')
    expect(response.headers.get('x-subdomain')).toBe('coach')
    expect(forwardedHeaders(vi.mocked(NextResponse.rewrite).mock.calls as unknown[][], 1).has('x-custom-domain'))
      .toBe(false)
  })

  it('leaves handler-authenticated routes to their own checks', async () => {
    const scopedVoiceLookup = await middleware(makeRequest('/api/bookings/lookup?providerId=provider-a'))
    expect(scopedVoiceLookup.status).toBe(200)
    expect(mockedGetToken).not.toHaveBeenCalled()

    const voiceProviderPreflight = await middleware(makeRequest('/api/voice/instructors/lookup'))
    expect(voiceProviderPreflight.status).toBe(200)
    expect(mockedGetToken).not.toHaveBeenCalled()

    const mobileJwtRoute = await middleware(makeRequest('/api/client/bookings/mobile'))
    expect(mobileJwtRoute.status).toBe(200)
    expect(mockedGetToken).not.toHaveBeenCalled()

    const adminBootstrap = await middleware(makeRequest('/api/admin/register'))
    expect(adminBootstrap.status).toBe(200)
    expect(mockedGetToken).not.toHaveBeenCalled()
  })

  it('allows an authenticated session through protected API paths on every host class', async () => {
    mockedGetToken.mockResolvedValue({ sub: 'user-1' } as never)
    for (const host of ['drivebook.com.au', 'coach.drivebook.com.au', 'school.example', 'drivebook-preview.vercel.app']) {
      const response = await middleware(makeRequest('/api/admin/bookings', { host }))
      expect(response.status).toBe(200)
      expect(response.headers.get('x-middleware-rewrite')).toBeNull()
    }
    expect(mockedGetToken).toHaveBeenCalledTimes(4)
  })

  it('allows an authenticated session through protected page routes', async () => {
    mockedGetToken.mockResolvedValue({ sub: 'user-1' } as never)
    const response = await middleware(makeRequest('/dashboard'))
    expect(response.status).toBe(200)
    expect(response.headers.get('location')).toBeNull()
    expect(mockedGetToken).toHaveBeenCalledOnce()
  })

  it('allows authenticated dashboard requests on every host class', async () => {
    mockedGetToken.mockResolvedValue({ sub: 'user-1' } as never)
    for (const host of ['drivebook.com.au', 'coach.drivebook.com.au', 'school.example', 'drivebook-preview.vercel.app']) {
      const response = await middleware(makeRequest('/dashboard', { host }))
      expect(response.status).toBe(200)
      expect(response.headers.get('location')).toBeNull()
    }
    expect(mockedGetToken).toHaveBeenCalledTimes(4)
  })

  it('does not let the maintenance bypass cookie skip protected-route authentication', async () => {
    process.env.MAINTENANCE_MODE = 'true'
    process.env.MAINTENANCE_BYPASS_KEY = 'maintenance-test-key'
    const response = await middleware(makeRequest('/api/admin/bookings', {
      cookies: { maintenance_bypass: 'maintenance-test-key' },
    }))
    expect(response.status).toBe(401)
    expect(mockedGetToken).toHaveBeenCalledTimes(2)
  })
})
