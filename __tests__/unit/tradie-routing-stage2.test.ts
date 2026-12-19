import { describe, expect, it } from 'vitest'
import { decideTradieRouting } from '@/lib/utils/tradie-routing'

/**
 * Stage 2 routing additions.
 *
 * Student-progress and multi-instructor paths on the tradie root now resolve
 * to redirect-canonical (marketplace 308) rather than a rewrite or landing
 * rewrite. Industry paths on the tradie root pass to the allow-listed Next
 * static assets handler (/_next/*) and are served by /industries/[industry].
 */
describe('Stage 2 routing — exclusive marketplace paths', () => {
  it('student-progress on tradie root 308s to canonical marketplace', () => {
    const d = decideTradieRouting('drivebook.au', 'GET', '/features/student-progress')
    expect(d?.kind).toBe('redirect-canonical')
  })

  it('multi-instructor on tradie root 308s to canonical marketplace', () => {
    const d = decideTradieRouting('drivebook.au', 'GET', '/features/multi-instructor')
    expect(d?.kind).toBe('redirect-canonical')
  })

  it('student-progress sub-paths also 308', () => {
    const d = decideTradieRouting('drivebook.au', 'GET', '/features/student-progress/details')
    expect(d?.kind).toBe('redirect-canonical')
  })

  it('shared feature paths like ai-receptionist pass through on the tradie root', () => {
    for (const p of ['/features/ai-receptionist', '/features/online-booking', '/features/payments', '/industries/plumber']) {
      const d = decideTradieRouting('drivebook.au', 'GET', p)
      expect(d?.kind).toBe('next')
    }
  })
})

describe('Stage 2 routing — industry pages', () => {
  it('GET /industries/plumber on the bare tradie root passes through', () => {
    const d = decideTradieRouting('drivebook.au', 'GET', '/industries/plumber')
    expect(d?.kind).not.toBe('redirect-canonical')
    expect(d?.kind).not.toBe('method-not-allowed')
    expect(d?.kind).not.toBe('unsupported-request')
  })

  it('POST to /industries/* on tradie root returns unsupported-request', () => {
    const d = decideTradieRouting('drivebook.au', 'POST', '/industries/plumber')
    expect(d?.kind).toBe('unsupported-request')
  })

  it('industry paths on non-tradie hosts fall through to null', () => {
    expect(decideTradieRouting('drivebook.com.au', 'GET', '/industries/plumber')).toBeNull()
    expect(decideTradieRouting('bookings.plumbpros.com.au', 'GET', '/industries/plumber')).toBeNull()
  })
})
