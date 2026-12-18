import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import {
  normalizeHostname,
  isOwnDomain,
  classifyPlatformHost,
  isTradieDomainFamily,
  TRADIE_ROOT_DOMAIN,
} from '@/lib/utils/host-classification'

describe('tradie host family classification', () => {
  const prevRoot = process.env.NEXT_PUBLIC_ROOT_DOMAIN
  const prevTradie = process.env.NEXT_PUBLIC_TRADIE_ROOT_DOMAIN

  beforeAll(() => {
    process.env.NEXT_PUBLIC_ROOT_DOMAIN = 'drivebook.com.au'
    process.env.NEXT_PUBLIC_TRADIE_ROOT_DOMAIN = 'drivebook.au'
  })
  afterAll(() => {
    process.env.NEXT_PUBLIC_ROOT_DOMAIN = prevRoot
    process.env.NEXT_PUBLIC_TRADIE_ROOT_DOMAIN = prevTradie
  })

  it('resolves the tradie root from env with a sane default', () => {
    expect(TRADIE_ROOT_DOMAIN).toBe('drivebook.au')
    expect(normalizeHostname('DRIVEBOOK.AU.:443')).toBe('drivebook.au')
  })

  it('classifies bare, www and nested labels into the correct families', () => {
    expect(isTradieDomainFamily('drivebook.au')).toBe('BARE')
    expect(isTradieDomainFamily('www.drivebook.au')).toBe('WWW')
    expect(isTradieDomainFamily('x.drivebook.au')).toBe('UNSUPPORTED')
    expect(isTradieDomainFamily('foo.bar.drivebook.au')).toBe('UNSUPPORTED')
    expect(isTradieDomainFamily('evil-drivebook.au')).toBeNull()
    expect(isTradieDomainFamily('drivebook.au.evil.com')).toBeNull()
    expect(isTradieDomainFamily('drivebook.com.au')).toBeNull()
    expect(isTradieDomainFamily('')).toBeNull()
  })

  it('classifyPlatformHost orders infrastructure, marketplace, tradie, then custom', () => {
    expect(classifyPlatformHost('localhost')).toBe('LOCALHOST')
    expect(classifyPlatformHost('john.localhost')).toBe('LOCALHOST')
    expect(classifyPlatformHost('drivebook-preview.vercel.app')).toBe('VERCEL')
    expect(classifyPlatformHost('drivebook.com.au')).toBe('MARKETPLACE_ROOT')
    expect(classifyPlatformHost('www.drivebook.com.au')).toBe('MARKETPLACE_ROOT')
    expect(classifyPlatformHost('john.drivebook.com.au')).toBe('MARKETPLACE_ROOT')
    expect(classifyPlatformHost('drivebook.au')).toBe('TRADIE_ROOT')
    expect(classifyPlatformHost('www.drivebook.au')).toBe('TRADIE_WWW')
    expect(classifyPlatformHost('x.drivebook.au')).toBe('TRADIE_UNSUPPORTED')
    expect(classifyPlatformHost('foo.bar.drivebook.au')).toBe('TRADIE_UNSUPPORTED')
    // Spoof-resistant boundaries: lookalikes are CUSTOM, never platform.
    expect(classifyPlatformHost('evil-drivebook.com.au')).toBe('CUSTOM')
    expect(classifyPlatformHost('drivebook.com.au.evil.com')).toBe('CUSTOM')
    expect(classifyPlatformHost('evil-drivebook.au')).toBe('CUSTOM')
    expect(classifyPlatformHost('drivebook.au.evil.com')).toBe('CUSTOM')
    // A genuine provider custom domain remains CUSTOM — untouched semantics.
    expect(classifyPlatformHost('bookings.plumbpros.com.au')).toBe('CUSTOM')
  })

  it('keeps isOwnDomain semantics unchanged for marketplace, localhost and vercel', () => {
    expect(isOwnDomain('drivebook.com.au', 'drivebook.com.au')).toBe(true)
    expect(isOwnDomain('www.drivebook.com.au', 'drivebook.com.au')).toBe(true)
    expect(isOwnDomain('localhost:3000', 'drivebook.com.au')).toBe(true)
    expect(isOwnDomain('anything.vercel.app', 'drivebook.com.au')).toBe(true)
    expect(isOwnDomain('evil-drivebook.com.au', 'drivebook.com.au')).toBe(false)
    expect(isOwnDomain('bookings.plumbpros.com.au', 'drivebook.com.au')).toBe(false)
  })
})
