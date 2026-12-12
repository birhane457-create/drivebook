/**
 * saas-gate.ts — Phase A SaaS interim activation gate (Section 15.A2)
 *
 * Purpose: changing a SaaS account's paymentMode to PLATFORM must NEVER by
 * itself enable live SaaS bookings or quote checkout. This gate blocks every
 * SaaS payment/booking-creation path until the server-side activation flag
 * (`PlatformSettings.saasPaymentsEnabled`) is explicitly turned ON — which is
 * only permitted after Phase B (financial representation), Phase C (SaaS 0%
 * commission) and Phase E (quote payment completeness) have passed their
 * release gates.
 *
 * Fail-closed by design:
 *   - If the PlatformSettings read fails (e.g. migration not yet applied),
 *     the gate treats SaaS payments as disabled.
 *   - Explicitly-set DIRECT accounts remain blocked here as defence-in-depth
 *     alongside the existing route-level DIRECT 503 guards and
 *     assertPlatformPaymentMode().
 *
 * Marketplace providers are never blocked by this gate.
 */

import { prisma } from '@/lib/prisma'

export interface SaasGateProvider {
  businessModel?: string | null
  paymentMode?:   string | null
}

/** Read the activation flag. Any error ⇒ disabled (fail-closed). */
export async function isSaasPaymentsEnabled(): Promise<boolean> {
  try {
    const s = await (prisma as any).platformSettings.findFirst({
      select: { saasPaymentsEnabled: true },
    })
    return s?.saasPaymentsEnabled === true
  } catch {
    return false
  }
}

/**
 * Returns true when the given provider's payment paths must be blocked:
 *   - SaaS business model while the activation gate is OFF, or
 *   - explicitly-set DIRECT payment mode (defence-in-depth).
 */
export async function saasPaymentsBlocked(provider?: SaasGateProvider | null): Promise<boolean> {
  if (!provider) return false
  if (provider.paymentMode === 'DIRECT') return true
  if (provider.businessModel === 'SAAS') {
    return !(await isSaasPaymentsEnabled())
  }
  return false
}

/** Uniform 503 payload for gated routes. */
export const SAAS_PAYMENTS_BLOCKED_RESPONSE = {
  error: 'SaaS payments are not yet available for this business. Please contact support.',
  code: 'SAAS_PAYMENTS_NOT_ENABLED',
} as const
