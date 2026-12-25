/**
 * POST /api/public/bookings/{id}/cancel
 *
 * Public cancel endpoint for AI voice agent and client self-service.
 * No instructor auth session required.
 *
 * Security:
 *   - A purpose-specific OTP token is bound to the booking owner, booking and
 *     cancel action. Its durable proof is consumed in the same transaction as
 *     the cancellation. Contact details and User.resetToken are not authority.
 *
 * Refund policy:
 *   - 48+ hours before lesson: 100% refund
 *   - 24–48 hours before: 50% refund
 *   - Less than 24 hours: No refund
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { z } from 'zod'
import Stripe from 'stripe'
import {
  bindCustomerBookingLifecycleProof,
  consumeCustomerBookingLifecycleProof,
} from '@/lib/booking/verification'
import { authorizeFinalReceptionistProvider } from '@/lib/voice/final-receptionist-authorization'
import { acquireAuthLock } from '@/lib/db/advisory-lock'

export const dynamic = 'force-dynamic'

const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2026-02-25.clover' })
  : null

const cancelSchema = z.object({
  reason: z.string().max(500).optional(),
  /** Short-lived token from POST /api/verifications/otp/confirm */
  verificationToken: z.string().optional(),
  /** Optional contact claim; when provided it must match the booking owner. */
  phone: z.string().optional(),
  /** Optional contact claim; when provided it must match the booking owner. */
  email: z.string().email().optional(),
})

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const body = await req.json().catch(() => ({}))
    const data = cancelSchema.parse(body)

    // Also accept token from header (hybrid service sends it there)
    const headerToken = req.headers.get('x-verification-token')
    const verificationToken = data.verificationToken ?? headerToken ?? undefined

    // ── 1. Load booking ──────────────────────────────────────────────────────
    const booking = await prisma.booking.findUnique({
      where: { id: params.id },
      include: { customer: { include: { user: { select: { id: true, email: true } } } },
        provider: {
          include: { user: true },
        },
      },
    }) as any

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 })
    }

    if (booking.status === 'CANCELLED') {
      return NextResponse.json({ error: 'Booking is already cancelled' }, { status: 400 })
    }

    if (booking.status === 'COMPLETED') {
      return NextResponse.json({ error: 'Cannot cancel a completed booking' }, { status: 400 })
    }

    // Identity claims alone and legacy reset-password tokens do not authorize
    // booking changes. Bind the OTP purpose token to this owner/booking/action.
    const boundProof = await bindCustomerBookingLifecycleProof({
      booking,
      action: 'cancel',
      verificationToken,
      email: data.email,
      phone: data.phone,
    })
    if (!boundProof.ok) {
      return NextResponse.json({ error: boundProof.error }, { status: boundProof.status })
    }

    // ── 3. Calculate refund ──────────────────────────────────────────────────
    const now = new Date()
    const bookingTime = booking.startTime ? new Date(booking.startTime) : null
    const hoursUntilBooking = bookingTime
      ? (bookingTime.getTime() - now.getTime()) / (1000 * 60 * 60)
      : 0

    // Read cancellation window from PlatformSettings — never hardcode
    const pricingSettings = await prisma.platformSettings.findFirst({
      select: { lateCancellationWindowHours: true },
    }).catch(() => null)
    const lateWindow = Number(pricingSettings?.lateCancellationWindowHours ?? 24)
    const fullRefundWindow = lateWindow * 2

    let refundPercentage = 0
    let refundAmount = 0

    if (hoursUntilBooking >= fullRefundWindow) {
      refundPercentage = 100
      refundAmount = Number(booking.price)
    } else if (hoursUntilBooking >= lateWindow) {
      refundPercentage = 50
      refundAmount = parseFloat((Number(booking.price) * 0.5).toFixed(2))
    }

    // ── 4. Cancel booking atomically ────────────────────────────────────────
    // FIX #1: updateMany with status guard — prevents double-cancel under concurrency.
    // Two concurrent requests both reading status=CONFIRMED would previously both proceed.
    // Now only the first writer wins; the second gets count=0 and returns 400.
    let updated: any
    try {
      updated = await prisma.$transaction(async (tx) => {
        const currentBooking = await tx.booking.findUnique({
          where: { id: params.id },
          select: { id: true, providerId: true, customer: { select: { userId: true } } },
        })
        if (!currentBooking) {
          throw Object.assign(new Error('Booking not found'), { code: 'BOOKING_NOT_FOUND', status: 404 })
        }

        // CRIT-1: Read Provider.businessId inside the transaction (plain SELECT, no FOR UPDATE).
        // businessId null means no Business record — authorization will fail anyway; abort early.
        const providerMeta = await tx.provider.findUnique({
          where: { id: currentBooking.providerId },
          select: { businessId: true },
        })
        if (!providerMeta) {
          throw Object.assign(new Error('Provider not found'), { code: 'LIFECYCLE_AUTHORIZATION_FAILED', status: 403 })
        }
        if (providerMeta.businessId === null) {
          throw Object.assign(
            new Error('The provider account is not fully configured for this action.'),
            { code: 'LIFECYCLE_AUTHORIZATION_FAILED', status: 403 }
          )
        }

        // CRIT-1: Acquire advisory locks (business first, then provider) before any
        // authorization re-read or mutation. Must precede all FOR UPDATE row locks.
        await acquireAuthLock(tx, {
          businessId: providerMeta.businessId,
          providerId: currentBooking.providerId,
        })

        const authorization = await authorizeFinalReceptionistProvider(req, currentBooking, 'cancel', tx)
        if (!authorization.ok) {
          throw Object.assign(new Error(authorization.error), { code: 'LIFECYCLE_AUTHORIZATION_FAILED', status: authorization.status })
        }

        const consumed = await consumeCustomerBookingLifecycleProof({
          booking: currentBooking,
          action: 'cancel',
          userId: boundProof.userId,
          proof: boundProof.proof,
        }, tx)
        if (!consumed.ok) {
          throw Object.assign(new Error(consumed.error), { code: 'LIFECYCLE_PROOF_REJECTED', status: consumed.status })
        }

        const guard = await tx.booking.updateMany({
          where: {
            id: params.id,
            status: { notIn: ['CANCELLED', 'COMPLETED', 'EXPIRED', 'NO_SHOW'] },
          },
          data: {
            status: 'CANCELLED',
            cancelledAt: now,
            notes: `${booking.notes || ''}\n\nCancelled: ${data.reason || 'No reason provided'}. Refund: ${refundPercentage}%`.trim(),
          } as any,
        })

        if (guard.count === 0) {
          throw Object.assign(new Error('ALREADY_CANCELLED'), { code: 'ALREADY_CANCELLED' })
        }

        return await tx.booking.findUnique({ where: { id: params.id } })
      })
    } catch (err: any) {
      if (err?.code === 'ALREADY_CANCELLED') {
        return NextResponse.json({ error: 'Booking has already been cancelled' }, { status: 400 })
      }
      if (err?.code === 'LIFECYCLE_AUTHORIZATION_FAILED' || err?.code === 'LIFECYCLE_PROOF_REJECTED' || err?.code === 'BOOKING_NOT_FOUND') {
        return NextResponse.json({ error: err.message }, { status: err.status ?? 403 })
      }
      throw err
    }

    // Issue Stripe refund when booking was paid and a refund applies
    let stripeRefundId: string | null = null
    let stripeRefundError: string | null = null
    let walletCreditIssued = false

    let coreSkipStripe = false
    let coreOperationId: string | null = null
    try {
      const { issueDrivingRefundOperation } = await import('@/lib/core-financial/driving-issues')
      const coreIssue = await issueDrivingRefundOperation(prisma, {
        originatingOperationType: 'booking_cancellation',
        originatingOperationId: params.id,
        callerScope: 'public_route',
        actorType: 'SERVICE',
        actorId: 'voice_agent',
        tenantBusinessId: (booking.provider as any)?.businessId ?? booking.providerId,
        paymentIntentId,
        capturedMajorUnits: Number(booking.price ?? 0),
        refundMajorUnits: refundAmount,
        bookingId: params.id,
        reason: data.reason || 'Voice-agent cancellation',
        idempotencyKey: `cancel-refund-${params.id}-${Math.round(refundAmount * 100)}`,
      })
      if (coreIssue.enabled) {
        coreSkipStripe = true
        coreOperationId = 'operationId' in coreIssue.result ? (coreIssue.result as any).operationId : null
      }
    } catch (coreErr: any) {
      console.error('[public-cancel] core admission failed; using legacy issuer:', coreErr?.code ?? coreErr?.message)
    }

    if (refundAmount > 0 && booking.isPaid) {
      // Look up the PaymentIntent on the booking
      const paymentIntentId = (booking as any).paymentIntentId as string | null

      if (!coreSkipStripe && paymentIntentId && stripe) {
        try {
          // Refund the appropriate amount in cents
          const refundAmountCents = Math.round(refundAmount * 100)
          const refund = await stripe.refunds.create({
            payment_intent: paymentIntentId,
            amount: refundAmountCents,
            reason: 'requested_by_customer',
            metadata: {
              bookingId: params.id,
              refundPercentage: String(refundPercentage),
              cancelledBy: 'voice_agent',
              reason: data.reason ?? 'student_request',
            },
          }, { idempotencyKey: `cancel-refund-${params.id}` })
          stripeRefundId = refund.id
          console.log(`✅ Stripe refund issued: ${refund.id} — $${refundAmount} for booking ${params.id}`)

          // PAY-H-01 FIX (Path B): persist stripeRefundId to the booking row so
          // the DB record of the refund is durable and the reconciliation cron can
          // verify Stripe state against DB state. Previously only booking.notes was
          // updated; booking.stripeRefundId was always left null after a public cancel.
          await prisma.booking.update({
            where: { id: params.id },
            data: {
              stripeRefundId: refund.id,
              notes: `${updated.notes}\n[Stripe refund: ${refund.id}]`,
            } as any,
          })
        } catch (refundErr: any) {
          stripeRefundError = refundErr.message ?? 'Refund failed'
          console.error(`🚨 Stripe refund failed for booking ${params.id}:`, refundErr)
          // Non-fatal — booking is cancelled, but refund needs manual action
        }
      } else if (!paymentIntentId) {
        // WLA-005 FIX: wallet-funded booking — no card charge to refund.
        // Issue a wallet credit instead so the student gets their credit back.
        const customerUserId = booking.customer?.userId as string | null
        if (customerUserId && refundAmount > 0 && booking.source === 'platform') {
          try {
            const wallet = await prisma.clientWallet.findUnique({
              where: { userId: customerUserId },
            })
            if (wallet) {
              await prisma.walletTransaction.create({
                data: {
                  walletId: wallet.id,
                  type: 'CREDIT',
                  amount: refundAmount,
                  description: `Booking cancelled — ${refundPercentage}% refund (wallet credit)`,
                  status: 'CONFIRMED',
                  bookingId: params.id,
                },
              })
              walletCreditIssued = true
              console.log(`✅ Wallet credit issued: $${refundAmount} for wallet-funded booking ${params.id}`)
            } else {
              console.warn(`⚠️ Wallet not found for userId ${customerUserId} — refund must be processed manually`)
            }
          } catch (walletErr: any) {
            console.error(`🚨 Wallet credit failed for booking ${params.id}:`, walletErr)
            // Non-fatal — booking is cancelled, but refund needs manual action
          }
        } else {
          console.warn(`⚠️ No paymentIntentId on booking ${params.id} — refund must be processed manually`)
        }
      }
    }

    // Resolve instructor timezone for waiting-list notification
    const cancelTz = booking.provider
      ? booking.provider.timezone
        ? (await import('@/lib/utils/timezone')).resolveTimezone(booking.provider.timezone)
        : (await import('@/lib/utils/timezone')).timezoneFromState(booking.provider.state)
      : (await import('@/lib/utils/timezone')).DEFAULT_TIMEZONE;

    // Waiting list — notify first person waiting (non-fatal, fire-and-forget)
    void import('@/lib/services/waiting-list-notify').then(({ notifyWaitingList }) =>
      notifyWaitingList({
        providerId: booking.providerId,
        slotDate: booking.startTime?.toISOString() ?? null,
        slotTime: booking.startTime
          ? booking.startTime.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: cancelTz })
          : null,
      })
    )

    return NextResponse.json({
      success: true,
      booking: updated,
      refund: {
        percentage: refundPercentage,
        amount: refundAmount,
        stripeRefundId,
        walletCreditIssued,
        coreOperationId,
        // Tell AI if refund failed so it can advise the caller
        requiresManualAction: refundAmount > 0 && booking.isPaid && !stripeRefundId && !walletCreditIssued,
        error: stripeRefundError,
      },
    })
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 })
    }
    console.error('Cancel booking error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
