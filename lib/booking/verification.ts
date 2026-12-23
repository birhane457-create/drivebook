import { bindPublicBookingReadVerificationToken, getPublicBookingVerificationToken } from '@/lib/otp/challenges'
import { prisma } from '@/lib/prisma'
import {
  bindBookingLifecycleProof,
  consumeBookingLifecycleProof,
  type BoundBookingLifecycleProof,
} from '@/lib/booking/lifecycle-proofs'

export type PublicBookingAction = 'cancel' | 'reschedule'

type BookingForVerification = {
  id: string
  providerId?: string
  customer?: {
    userId: string | null
    phone?: string
    user?: {
      id: string
      email?: string | null
    } | null
  } | null
}

export type CustomerProofResult =
  | { ok: true; userId: string }
  | { ok: false; status: 400 | 401 | 403 | 503; error: string }

export type BoundLifecycleProofResult =
  | { ok: true; userId: string; bookingId: string; action: PublicBookingAction; proof: BoundBookingLifecycleProof }
  | { ok: false; status: 400 | 401 | 403 | 503; error: string }

function normalizePhone(value: string) {
  return value.replace(/\s/g, '')
}

function validateBookingOwner(booking: BookingForVerification, input: { email?: string; phone?: string }) {
  const customer = booking.customer
  const user = customer?.user
  if (!customer?.userId || !user || customer.userId !== user.id) {
    return { ok: false as const, error: 'This booking has no verified account owner.' }
  }
  if (input.email && input.email.trim().toLowerCase() !== user.email?.trim().toLowerCase()) {
    return { ok: false as const, error: 'Verified identity does not match the booking owner.' }
  }
  if (input.phone && normalizePhone(input.phone) !== normalizePhone(customer.phone ?? '')) {
    return { ok: false as const, error: 'Verified identity does not match the booking owner.' }
  }
  return { ok: true as const, userId: user.id }
}

function validPurposeToken(token: string, action: PublicBookingAction) {
  return new RegExp('^' + action + '\\.[a-f0-9]{64}$', 'i').test(token)
}

function validOtpProofToken(token: string) {
  return /^(cancel|reschedule|login)\.[a-f0-9]{64}$/i.test(token)
}

/**
 * Customer ownership proof is independent of receptionist entitlement.
 * A read proof is atomically bound to this customer and booking on first use,
 * then can be reused for reads of that booking until the source OTP expires.
 */
export async function validateCustomerBookingReadProof(input: {
  booking: BookingForVerification
  verificationToken?: string
  email?: string
  phone?: string
}): Promise<CustomerProofResult> {
  const { booking, verificationToken, email, phone } = input
  if (!verificationToken) {
    return { ok: false, status: 401, error: 'A verified customer proof is required for this booking.' }
  }
  if (verificationToken.length > 80) {
    return { ok: false, status: 403, error: 'Verification token is invalid.' }
  }
  if (!validOtpProofToken(verificationToken)) {
    return { ok: false, status: 403, error: 'Verification token is invalid.' }
  }

  const owner = validateBookingOwner(booking, { email, phone })
  if (!owner.ok) return { ok: false, status: 403, error: owner.error }

  let readProof
  try {
    readProof = await bindPublicBookingReadVerificationToken({
      verificationToken,
      bookingId: booking.id,
      userId: owner.userId,
    })
  } catch {
    return { ok: false, status: 503, error: 'OTP security controls are unavailable.' }
  }
  if (!readProof || readProof.expiresAt <= Date.now()) {
    return { ok: false, status: 403, error: 'Verification token is invalid or has already been used.' }
  }
  if (
    readProof.userId !== owner.userId ||
    readProof.bookingId !== booking.id ||
    readProof.purpose !== 'read'
  ) {
    return { ok: false, status: 403, error: 'Verification token is invalid or has already been used.' }
  }

  return { ok: true, userId: owner.userId }
}

/**
 * Verify customer ownership with Redis OTP claims, then persist a durable
 * customer/booking/action binding in PostgreSQL. This does not consume the
 * proof; mutation handlers consume it only after their final authorization.
 */
export async function bindCustomerBookingLifecycleProof(input: {
  booking: BookingForVerification
  action: PublicBookingAction
  verificationToken?: string
  email?: string
  phone?: string
}, db: any = prisma): Promise<BoundLifecycleProofResult> {
  const { booking, action, verificationToken, email, phone } = input
  if (!verificationToken) {
    return { ok: false, status: 401, error: 'A verified customer proof is required for this booking action.' }
  }
  if (verificationToken.length > 80 || !validPurposeToken(verificationToken, action)) {
    return { ok: false, status: 403, error: 'Verification token is invalid or has the wrong purpose.' }
  }

  const owner = validateBookingOwner(booking, { email, phone })
  if (!owner.ok) return { ok: false, status: 403, error: owner.error }

  let otpProof
  try {
    otpProof = await getPublicBookingVerificationToken(verificationToken)
  } catch {
    return { ok: false, status: 503, error: 'OTP security controls are unavailable.' }
  }
  if (
    !otpProof ||
    otpProof.userId !== owner.userId ||
    otpProof.purpose !== action ||
    otpProof.expiresAt <= Date.now()
  ) {
    return { ok: false, status: 403, error: 'Verification token is invalid, expired, or already bound elsewhere.' }
  }

  try {
    const proof = await bindBookingLifecycleProof({
      verificationToken,
      customerUserId: owner.userId,
      bookingId: booking.id,
      action,
      expiresAt: new Date(otpProof.expiresAt),
    }, db)
    if (!proof) {
      return { ok: false, status: 403, error: 'Verification token is invalid, expired, or already bound elsewhere.' }
    }
    return { ok: true, userId: owner.userId, bookingId: booking.id, action, proof }
  } catch {
    return { ok: false, status: 503, error: 'Lifecycle proof storage is unavailable.' }
  }
}

/** Consume a durable proof inside the existing database mutation transaction. */
export async function consumeCustomerBookingLifecycleProof(input: {
  booking: BookingForVerification
  action: PublicBookingAction
  userId: string
  proof: BoundBookingLifecycleProof
}, tx: any): Promise<CustomerProofResult> {
  const { booking, action, userId, proof } = input
  const currentUserId = booking.customer?.userId
  if (
    !currentUserId ||
    currentUserId !== userId ||
    proof.customerUserId !== userId ||
    proof.bookingId !== booking.id ||
    proof.action !== action ||
    proof.expiresAt.getTime() <= Date.now()
  ) {
    return { ok: false, status: 403, error: 'Lifecycle proof does not match the current booking owner and action.' }
  }

  try {
    const consumed = await consumeBookingLifecycleProof(proof, tx)
    if (!consumed) {
      return { ok: false, status: 403, error: 'Verification proof has expired or already been used.' }
    }
    return { ok: true, userId }
  } catch {
    return { ok: false, status: 503, error: 'Lifecycle proof storage is unavailable.' }
  }
}
