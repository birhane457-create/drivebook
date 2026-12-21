/**
 * Minimal next/navigation stub for Vitest TSX component rendering tests.
 */
import { vi } from 'vitest'

export const useRouter = vi.fn(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }))
export const usePathname = vi.fn(() => '/')
export const useSearchParams = vi.fn(() => new URLSearchParams())
export const redirect = vi.fn()
export const notFound = vi.fn()
