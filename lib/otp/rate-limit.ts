import { createHmac } from 'node:crypto'
import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'

type LimitResult = { success: boolean; reset: number; reason?: string }
type RateDuration = Parameters<typeof Ratelimit.slidingWindow>[1]
type Limiter = { limit: (key: string) => Promise<LimitResult> }
type OtpRateLimitResult = {
  allowed: boolean
  unavailable?: boolean
  retryAfter?: number
}

let cached: {
  redis: Redis
  sendByContact: Limiter
  sendByIp: Limiter
  resendByContact: Limiter
  confirmByIp: Limiter
  confirmByChallenge: Limiter
  secret: string
} | undefined

function getLimiters() {
  if (cached) return cached

  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  const secret = process.env.OTP_HASH_SECRET
  if (!url || !token || !secret || url.includes('your-database') || token.includes('your-upstash')) {
    throw new Error('Shared OTP security storage is not configured')
  }

  const redis = new Redis({ url, token })
  const makeLimiter = (prefix: string, count: number, window: RateDuration): Limiter =>
    new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(count, window),
      prefix: 'drivebook:' + prefix,
      analytics: false,
      // Upstash returns success:true with reason:"timeout" after its bounded
      // timeout. The checks below must treat that response as unavailable.
      timeout: 5_000,
    })

  cached = {
    redis,
    sendByContact: makeLimiter('otp-send-contact', 3, '1 h'),
    sendByIp: makeLimiter('otp-send-ip', 20, '1 h'),
    resendByContact: makeLimiter('otp-resend-contact', 1, '60 s'),
    confirmByIp: makeLimiter('otp-confirm-ip', 60, '1 m'),
    confirmByChallenge: makeLimiter('otp-confirm-challenge', 3, '5 m'),
    secret,
  }
  return cached
}

/** Returns the shared Redis client and HMAC secret used for OTP state. */
export function getOtpSecurityStore() {
  const limits = getLimiters()
  return { redis: limits.redis, secret: limits.secret }
}

function key(secret: string, namespace: string, value: string) {
  return createHmac('sha256', secret)
    .update(namespace + ':' + value.trim().toLowerCase())
    .digest('hex')
}

function retryAfter(results: LimitResult[]) {
  const reset = Math.max(...results.map(result => result.reset))
  return Math.max(1, Math.ceil((reset - Date.now()) / 1000))
}

export function getTrustedClientIp(request: { headers: Headers; ip?: string | null }) {
  // Prefer the framework-provided address. Only accept Vercel's platform header
  // when this runtime identifies itself as Vercel; raw forwarding headers are untrusted.
  const platformIp = process.env.VERCEL === '1'
    ? request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
    : null
  const ip = request.ip?.trim() || platformIp
  return ip && ip.length <= 64 ? ip : null
}

export async function checkOtpSendRateLimits(
  contact: string,
  ipAddress: string,
): Promise<OtpRateLimitResult> {
  try {
    const limits = getLimiters()
    const contactKey = key(limits.secret, 'contact', contact)
    const ipKey = key(limits.secret, 'ip', ipAddress)
    // Check the source first. Once it is over its shared limit, do not create
    // contact-specific Redis keys for arbitrary identifiers from that source.
    const ipResult = await limits.sendByIp.limit(ipKey)
    if (ipResult.reason === 'timeout') {
      return { allowed: false, unavailable: true }
    }
    if (!ipResult.success) {
      return { allowed: false, retryAfter: retryAfter([ipResult]) }
    }

    const results = await Promise.all([
      limits.sendByContact.limit(contactKey),
      limits.resendByContact.limit(contactKey),
    ])
    if (results.some(result => result.reason === 'timeout')) {
      return { allowed: false, unavailable: true }
    }
    const denied = results.filter(result => !result.success)
    return denied.length
      ? { allowed: false, retryAfter: retryAfter(denied) }
      : { allowed: true }
  } catch {
    return { allowed: false, unavailable: true }
  }
}

export async function checkOtpConfirmationIpRateLimit(
  ipAddress: string,
): Promise<OtpRateLimitResult> {
  try {
    const limits = getLimiters()
    const result = await limits.confirmByIp.limit(key(limits.secret, 'ip', ipAddress))
    if (result.reason === 'timeout') return { allowed: false, unavailable: true }
    return result.success
      ? { allowed: true }
      : { allowed: false, retryAfter: retryAfter([result]) }
  } catch {
    return { allowed: false, unavailable: true }
  }
}

/** Call only after the submitted ID matches a live challenge in shared storage. */
export async function checkOtpChallengeAttemptLimit(
  verificationId: string,
): Promise<OtpRateLimitResult> {
  try {
    const limits = getLimiters()
    const result = await limits.confirmByChallenge.limit(
      key(limits.secret, 'challenge', verificationId),
    )
    if (result.reason === 'timeout') return { allowed: false, unavailable: true }
    return result.success
      ? { allowed: true }
      : { allowed: false, retryAfter: retryAfter([result]) }
  } catch {
    return { allowed: false, unavailable: true }
  }
}
