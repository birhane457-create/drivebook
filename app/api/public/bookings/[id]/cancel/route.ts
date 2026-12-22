/**
 * POST /api/public/bookings/{id}/cancel
 *
 * Public cancel endpoint for AI voice agent and client self-service.
 * No instructor auth session required.
 *
 * Security: cancellation always requires a short-lived, single-use OTP token
 * whose purpose, contact, owner and expiry match the booking.
 *
 * Refund policy:
 *   - 48+ hours before lesson: 100% refund
 *   - 24–48 hours before: 50% refund
 *   - Less than 24 hours: No refund
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { withSerializableRetry } from '@/lib/utils/transaction-retry'
import { z } from 'zod'
import Stripe from 'stripe'
import { calculateCancellationRefund } from '@/lib/services/booking-service'
import { bindCustomerBookingLifecycleProof, consumeCustomerBookingLifecycleProof } from '@/lib/booking/verification'
import { authorizeFinalReceptionistProvider } from '@/lib/voice/final-receptionist-authorization'

export const dynamic = 'force-dynamic'

const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2026-02-25.clover' })
  : null

const cancelSchema = z.object({
  reason: z.string().max(500).optional(),
  /** Short-lived, one-use cancel-purpose token from OTP confirmation. */
  verificationToken: z.string().max(80).optional(),
  /** Booking owner contact used to bind the token to the customer record. */
  phone: z.string().max(40).optional(),
  email: z.string().email().max(254).optional(),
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
      include: {
        customer: {
          include: {
            user: { select: { id: true, email: true } },
          },
        },
        provider: { include: { user: true } },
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

    // Recheck receptionist context before consuming customer proof. Requests
    // without receptionist context remain customer self-service.
    const providerAuthorization = await authorizeFinalReceptionistProvider(req, booking, 'cancel')
    if (!providerAuthorization.ok) {
      return NextResponse.json({ error: providerAuthorization.error }, { status: providerAuthorization.status })
    }

    // Verify ownership and persist a booking/action binding without consuming it.
    // The proof is consumed only after final provider authorization in the write transaction.
    const authorization = await bindCustomerBookingLifecycleProof({
      booking,
      action: 'cancel',
      verificationToken,
      email: data.email,
      phone: data.phone,
    })
    if (!authorization.ok) {
      return NextResponse.json({ error: authorization.error }, { status: authorization.status })
    }
    const { assertPlatformPaymentMode } = await import('@/lib/utils/account')
    assertPlatformPaymentMode(booking.provider ?? {})
    // Use the same original/current-time anchor, non-refundable flag, package
    // accounting and charged-amount cap as the cancellation service and preview.
    const cancellation = await calculateCancellationRefund(booking)
    const { calculatedAt: now, refundPercentage, refundAmount, hoursNotice: hoursUntilBooking } = cancellation

    // ── 4. Cancel booking atomically ────────────────────────────────────────
    // FIX #1: updateMany with status guard — prevents double-cancel under concurrency.
    // Two concurrent requests both reading status=CONFIRMED would previously both proceed.
    // Now only the first writer wins; the second gets count=0 and returns 400.
    let updated: any
    try {
      updated = await withSerializableRetry(
        () => prisma.$transaction(async (tx) => {
        const currentBooking = await tx.booking.findUnique({
          where: { id: params.id },
          select: {
            id: true,
            providerId: true,
            customerId: true,
            status: true,
            startTime: true,
            originalStartTime: true,
            isNonRefundable: true,
            isPaid: true,
            source: true,
            paymentIntentId: true,
            price: true,
            packageHours: true,
            packageTotalPaid: true,
            lockedHourlyRate: true,
            lockedDiscountPct: true,
            lockedDiscountMinHours: true,
            stripeRefundId: true,
            provider: { select: { paymentMode: true } },
            customer: { select: { userId: true, phone: true, user: { select: { id: true, email: true } } } },
          },
        })
        if (!currentBooking) {
          throw Object.assign(new Error('Booking ownership changed before cancellation.'), {
            code: 'LIFECYCLE_PROOF_DENIED', status: 403,
          })
        }

        const cancellationFields = [
          'providerId', 'customerId', 'status', 'startTime', 'originalStartTime',
          'isNonRefundable', 'isPaid', 'source', 'paymentIntentId', 'price',
          'packageHours', 'packageTotalPaid', 'lockedHourlyRate', 'lockedDiscountPct',
          'lockedDiscountMinHours', 'stripeRefundId',
        ]
        const normalize = (value: any) => value instanceof Date ? value.toISOString() : value == null ? value : String(value)
        const currentPolicyBooking = currentBooking as any
        if (cancellationFields.some((field) => normalize(currentPolicyBooking[field]) !== normalize(booking[field])) ||
            currentBooking.provider?.paymentMode !== booking.provider?.paymentMode) {
          throw Object.assign(new Error('Booking changed while cancellation was being prepared. Please reload and try again.'), {
            code: 'CONCURRENT_CANCELLATION', status: 409,
          })
        }

        const finalProviderAuthorization = await authorizeFinalReceptionistProvider(req, currentBooking, 'cancel', tx)
        if (!finalProviderAuthorization.ok) {
          throw Object.assign(new Error(finalProviderAuthorization.error), {
            code: 'RECEPTIONIST_AUTH_DENIED',
            status: finalProviderAuthorization.status,
          })
        }

        const consumedProof = await consumeCustomerBookingLifecycleProof({
          booking: currentBooking,
          action: 'cancel',
          userId: authorization.userId,
          proof: authorization.proof,
        }, tx)
        if (!consumedProof.ok) {
          throw Object.assign(new Error(consumedProof.error), {
            code: 'LIFECYCLE_PROOF_DENIED', status: consumedProof.status,
          })
        }
        const guard = await tx.booking.updateMany({
          where: {
            id: params.id,
            providerId: currentBooking.providerId,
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
        }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 }),
        { operationName: 'public-booking-cancellation' },
      )
    } catch (err: any) {
      if (err?.code === 'ALREADY_CANCELLED') {
        return NextResponse.json({ error: 'Booking has already been cancelled' }, { status: 400 })
      }
      if (err?.code === 'LIFECYCLE_PROOF_DENIED') {
        return NextResponse.json({ error: err.message }, { status: err.status ?? 403 })
      }
      if (err?.code === 'RECEPTIONIST_AUTH_DENIED') {
        return NextResponse.json({ error: err.message }, { status: err.status })
      }
      if (err?.code === 'CONCURRENT_CANCELLATION') {
        return NextResponse.json({ error: err.message }, { status: err.status ?? 409 })
      }
      throw err
    }

    // Issue Stripe refund when booking was paid and a refund applies
    let stripeRefundId: string | null = null
    let stripeRefundError: string | null = null
    let walletCreditIssued = false

    if (refundAmount > 0 && booking.isPaid) {
      // Look up the PaymentIntent on the booking
      const paymentIntentId = (booking as any).paymentIntentId as string | null

      if (paymentIntentId && stripe) {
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
