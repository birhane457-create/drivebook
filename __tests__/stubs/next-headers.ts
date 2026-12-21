/**
 * Minimal next/headers stub for Vitest tests that import server components.
 *
 * The real next/headers module requires the Next.js App Router runtime and
 * throws "headers() was called outside of a request context" in bare Node.js.
 * This stub provides a controllable headers() function that tests can configure
 * via setTestHost() before each test.
 */
import { vi } from 'vitest'

let _host = 'drivebook.com.au'

/** Set the host that headers().get('host') returns for the current test. */
export function setTestHost(host: string): void {
  _host = host
}

/** Reset to marketplace default. */
export function resetTestHost(): void {
  _host = 'drivebook.com.au'
}

export const headers = vi.fn(() => ({
  get: (key: string) => (key === 'host' ? _host : null),
  has: (key: string) => key === 'host',
  entries: () => [['host', _host]],
  forEach: (fn: (value: string, key: string) => void) => fn(_host, 'host'),
}))
