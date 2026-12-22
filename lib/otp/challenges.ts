import { createHmac, randomBytes } from 'node:crypto'
import { getOtpSecurityStore } from '@/lib/otp/rate-limit'

export type OtpPurpose = 'cancel' | 'reschedule' | 'login'

export type OtpChallenge = {
  userId: string
  purpose: OtpPurpose
  codeHash: string
  expiresAt: number
}

export type OtpVerification = {
  userId: string
  purpose: OtpPurpose
  expiresAt: number
}

export type BookingReadVerification = {
  userId: string
  bookingId: string
  purpose: 'read'
  sourcePurpose: OtpPurpose
  expiresAt: number
}

const OTP_CHALLENGE_TTL_SECONDS = 5 * 60
const VERIFICATION_TTL_SECONDS = 10 * 60

function storageKey(namespace: string, value: string) {
  const { secret } = getOtpSecurityStore()
  const digest = createHmac('sha256', secret)
    .update(namespace + ':' + value)
    .digest('hex')
  return 'drivebook:otp:' + namespace + ':' + digest
}

function decodeRecord<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null
  let record: unknown = value
  if (typeof record === 'string') {
    try {
      record = JSON.parse(record)
    } catch {
      return null
    }
  }
  return record !== null && typeof record === 'object' ? record as T : null
}

function isOtpChallenge(value: unknown): value is OtpChallenge {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.userId === 'string' &&
    ['cancel', 'reschedule', 'login'].includes(String(record.purpose)) &&
    typeof record.codeHash === 'string' && /^[a-f0-9]{64}$/i.test(record.codeHash) &&
    typeof record.expiresAt === 'number'
}

function isOtpVerification(value: unknown): value is OtpVerification {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.userId === 'string' &&
    ['cancel', 'reschedule', 'login'].includes(String(record.purpose)) &&
    typeof record.expiresAt === 'number'
}

function isBookingReadVerification(value: unknown): value is BookingReadVerification {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.userId === 'string' &&
    typeof record.bookingId === 'string' && Boolean(record.bookingId.trim()) &&
    record.purpose === 'read' &&
    ['cancel', 'reschedule', 'login'].includes(String(record.sourcePurpose)) &&
    typeof record.expiresAt === 'number'
}

function tokenPurpose(token: string): OtpPurpose | null {
  const match = /^(cancel|reschedule|login)\.[a-f0-9]{64}$/i.exec(token)
  return match ? match[1].toLowerCase() as OtpPurpose : null
}

export async function storeOtpChallenge(verificationId: string, challenge: OtpChallenge) {
  const ttl = Math.min(
    OTP_CHALLENGE_TTL_SECONDS,
    Math.ceil((challenge.expiresAt - Date.now()) / 1000),
  )
  if (ttl < 1 || !isOtpChallenge(challenge)) throw new Error('Invalid OTP challenge')
  const { redis } = getOtpSecurityStore()
  await redis.set(storageKey('challenge', verificationId), JSON.stringify(challenge), { ex: ttl })
}

export async function getOtpChallenge(verificationId: string): Promise<OtpChallenge | null> {
  const { redis } = getOtpSecurityStore()
  const record = decodeRecord<OtpChallenge>(
    await redis.get<string>(storageKey('challenge', verificationId)),
  )
  return isOtpChallenge(record) ? record : null
}

/** Redis GETDEL atomically claims a challenge after the submitted code matches. */
export async function consumeOtpChallenge(verificationId: string): Promise<OtpChallenge | null> {
  const { redis } = getOtpSecurityStore()
  const record = decodeRecord<OtpChallenge>(
    await redis.getdel<string>(storageKey('challenge', verificationId)),
  )
  return isOtpChallenge(record) && record.expiresAt > Date.now() ? record : null
}

export async function issueOtpVerificationToken(
  userId: string,
  purpose: OtpPurpose,
): Promise<{ verificationToken: string; expiresAt: Date }> {
  const { redis } = getOtpSecurityStore()
  const expiresAt = Date.now() + VERIFICATION_TTL_SECONDS * 1000

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const verificationToken = purpose + '.' + randomBytes(32).toString('hex')
    const record: OtpVerification = { userId, purpose, expiresAt }
    const stored = await redis.set(
      storageKey('verified', verificationToken),
      JSON.stringify(record),
      { ex: VERIFICATION_TTL_SECONDS, nx: true },
    )
    if (stored === 'OK') return { verificationToken, expiresAt: new Date(expiresAt) }
  }

  throw new Error('Could not issue a unique OTP verification token')
}

export async function getOtpVerificationToken(
  verificationToken: string,
): Promise<OtpVerification | null> {
  const purpose = tokenPurpose(verificationToken)
  if (!purpose) return null
  const { redis } = getOtpSecurityStore()
  const record = decodeRecord<OtpVerification>(
    await redis.get<string>(storageKey('verified', verificationToken)),
  )
  return isOtpVerification(record) &&
    record.purpose === purpose &&
    record.expiresAt > Date.now()
    ? record
    : null
}

export async function getPublicBookingVerificationToken(
  verificationToken: string,
): Promise<OtpVerification | null> {
  const proof = await getOtpVerificationToken(verificationToken)
  return proof && (proof.purpose === 'cancel' || proof.purpose === 'reschedule')
    ? proof
    : null
}

/**
 * Bind a verified customer proof to one booking for repeatable reads.
 * SET NX makes the binding consistent across application instances. The
 * underlying OTP proof remains available to the existing lifecycle adapter.
 */
export async function bindPublicBookingReadVerificationToken(input: {
  verificationToken: string
  bookingId: string
  userId: string
}): Promise<BookingReadVerification | null> {
  const { verificationToken, bookingId, userId } = input
  const sourcePurpose = tokenPurpose(verificationToken)
  if (
    !sourcePurpose ||
    !bookingId.trim() || bookingId.length > 128 ||
    !userId.trim() || userId.length > 128
  ) return null

  const { redis } = getOtpSecurityStore()
  const readKey = storageKey('read', verificationToken)
  const existingValue = await redis.get<string>(readKey)
  if (existingValue !== null) {
    const existing = decodeRecord<BookingReadVerification>(existingValue)
    return isBookingReadVerification(existing) &&
      existing.userId === userId &&
      existing.bookingId === bookingId &&
      existing.sourcePurpose === sourcePurpose &&
      existing.expiresAt > Date.now()
      ? existing
      : null
  }

  const ownerProof = await getOtpVerificationToken(verificationToken)
  if (!ownerProof || ownerProof.userId !== userId || ownerProof.purpose !== sourcePurpose) return null

  const ttl = Math.ceil((ownerProof.expiresAt - Date.now()) / 1000)
  if (ttl < 1) return null
  const proof: BookingReadVerification = {
    userId,
    bookingId,
    purpose: 'read',
    sourcePurpose,
    expiresAt: ownerProof.expiresAt,
  }
  const saved = await redis.set(readKey, JSON.stringify(proof), { ex: ttl, nx: true })
  if (saved === 'OK') return proof

  // A concurrent request may have won the one-booking binding. Only accept it
  // when it selected the same owner and booking.
  const winner = decodeRecord<BookingReadVerification>(await redis.get<string>(readKey))
  return isBookingReadVerification(winner) &&
    winner.userId === userId &&
    winner.bookingId === bookingId &&
    winner.sourcePurpose === sourcePurpose &&
    winner.expiresAt > Date.now()
    ? winner
    : null
}

export async function getPublicBookingReadVerificationToken(
  verificationToken: string,
): Promise<BookingReadVerification | null> {
  if (!tokenPurpose(verificationToken)) return null
  const { redis } = getOtpSecurityStore()
  const record = decodeRecord<BookingReadVerification>(
    await redis.get<string>(storageKey('read', verificationToken)),
  )
  return isBookingReadVerification(record) &&
    record.sourcePurpose === tokenPurpose(verificationToken) &&
    record.expiresAt > Date.now()
    ? record
    : null
}
