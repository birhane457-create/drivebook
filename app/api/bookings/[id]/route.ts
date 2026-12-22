 import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { googleCalendarService } from '@/lib/services/googleCalendar'
import { emailService } from '@/lib/services/email'
import { getProviderBookingsSender } from '@/lib/email/senders'
import { DEFAULT_TIMEZONE, resolveTimezone, timezoneFromState } from '@/lib/utils/timezone'
import { bookingActionRateLimit, checkRateLimit, getRateLimitIdentifier } from '@/lib/ratelimit'
import { z } from 'zod'
import { assertSessionBookingMutationAccess } from '@/lib/booking/session-booking-authorization'


export const dynamic = 'force-dynamic';
const updateSchema = z.object({
  notes: z.string().max(2000, 'Notes cannot exceed 2000 characters').optional(),
  startTime: z.string().datetime().optional(),
  endTime: z.string().datetime().optional(),
  pickupAddress: z.string().max(500).optional(),
  dropoffAddress: z.string().max(500).optional(),
  confirmedPenaltyWaiver: z.boolean().optional(),
}).strict().refine((data) => Boolean(
  data.notes !== undefined || data.startTime !== undefined || data.endTime !== undefined ||
  data.pickupAddress !== undefined || data.dropoffAddress !== undefined
), { message: 'At least one editable booking field is required' }).refine((data) =>
  (data.startTime === undefined) === (data.endTime === undefined),
{ message: 'startTime and endTime must be supplied together' }).refine((data) =>
  data.confirmedPenaltyWaiver === undefined || data.startTime !== undefined,
{ message: 'confirmedPenaltyWaiver is only valid when rescheduling' })

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getServerSession(authOptions)
    const userId = session?.user?.id
    const role = session?.user?.role
    const isAdmin = role === 'ADMIN' || role === 'SUPER_ADMIN'
    const isProvider = role === 'provider' && Boolean(session?.user?.providerId)

    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!isAdmin && !isProvider) {
      return NextResponse.json({ error: 'Unauthorized - must be an admin or provider' }, { status: 403 })
    }

    const body = await req.json()
    const data = updateSchema.parse(body)

    // Rate limiting — prevent automated booking manipulation
    const rlId = getRateLimitIdentifier(userId, req.headers.get('x-forwarded-for'), 'booking-edit')
    const rl = await checkRateLimit(bookingActionRateLimit, rlId)
    if (!rl.success) {
      return NextResponse.json({ error: rl.error }, { status: 429, headers: rl.headers })
    }

    const expectedProviderId = session?.user?.providerId ?? null
    const booking = await prisma.booking.findFirst({
      where: { id: params.id, ...(isAdmin ? {} : { providerId: expectedProviderId as string }) },
      include: { customer: true, provider: true },
    }) as any

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found or access denied' }, { status: 404 })
    }
    if ((booking as any).deletedAt) {
      return NextResponse.json({ error: 'Booking not found or access denied' }, { status: 404 })
    }

    const isReschedule = data.startTime !== undefined
    let updated: any
    if (isReschedule) {
      const newStart = new Date(data.startTime!)
      const newEnd = new Date(data.endTime!)
      const durationMinutes = Math.round((newEnd.getTime() - newStart.getTime()) / 60000)
      if (durationMinutes <= 0) {
        return NextResponse.json({ error: 'End time must be after start time' }, { status: 400 })
      }

      const { validateBookingSubmission } = await import('@/lib/booking/validateBookingSubmission')
      const validation = await validateBookingSubmission({
        providerId: booking.providerId,
        profile: isAdmin ? 'ADMIN' : 'PROVIDER',
        slots: [{ startUtc: newStart, durationMinutes }],
        pickupAddress: data.pickupAddress ?? booking.pickupAddress,
      })
      if (!validation.ok) {
        return NextResponse.json({ error: validation.failure.message, code: validation.failure.code }, { status: 400 })
      }

      const { rescheduleBooking } = await import('@/lib/services/booking-service')
      const result = await rescheduleBooking(
        params.id,
        {
          newStartTime: newStart,
          newEndTime: newEnd,
          confirmedPenaltyWaiver: data.confirmedPenaltyWaiver,
          pickupAddress: data.pickupAddress,
          dropoffAddress: data.dropoffAddress,
          notes: data.notes,
        },
        userId,
        isAdmin ? 'ADMIN' : 'provider',
        (tx, currentBooking) => assertSessionBookingMutationAccess(tx, currentBooking, {
          userId,
          mode: isAdmin ? 'administrator' : 'provider',
          expectedProviderId,
        }),
      )

      if ('requiresConfirmation' in result) {
        return NextResponse.json(result, { status: 200 })
      }
      updated = result
    } else {
      updated = await prisma.$transaction(async (tx) => {
        const currentBooking = await tx.booking.findUnique({
          where: { id: params.id },
          include: { customer: true, provider: true },
        }) as any
        if (!currentBooking || currentBooking.deletedAt) {
          throw Object.assign(new Error('Booking not found or access denied'), { code: 'BOOKING_NOT_FOUND' })
        }

        await assertSessionBookingMutationAccess(tx, currentBooking, {
          userId,
          mode: isAdmin ? 'administrator' : 'provider',
          expectedProviderId,
        })
        if (currentBooking.status === 'COMPLETED' || currentBooking.status === 'CANCELLED') {
          throw Object.assign(new Error(`Cannot edit ${currentBooking.status.toLowerCase()} bookings`), { code: 'BOOKING_STATE_LOCKED' })
        }

        const changes: Record<string, unknown> = {}
        for (const field of ['notes', 'pickupAddress', 'dropoffAddress'] as const) {
          const value = data[field]
          if (value !== undefined && value !== currentBooking[field]) {
            changes[field] = { from: currentBooking[field], to: value }
          }
        }
        if (Object.keys(changes).length === 0) return currentBooking

        const mutation = await tx.booking.updateMany({
          where: {
            id: params.id,
            providerId: currentBooking.providerId,
            status: currentBooking.status,
            updatedAt: currentBooking.updatedAt,
            deletedAt: null,
          },
          data: { ...Object.fromEntries(Object.entries(data).filter(([key]) =>
            key === 'notes' || key === 'pickupAddress' || key === 'dropoffAddress'
          )), updatedAt: new Date() },
        })
        if (mutation.count !== 1) {
          throw Object.assign(new Error('Booking changed during this update. Reload and try again.'), { code: 'CONCURRENT_BOOKING_UPDATE' })
        }

        const result = await tx.booking.findUnique({
          where: { id: params.id },
          include: { customer: true, provider: true },
        })
        await tx.auditLog.create({
          data: {
            action: 'BOOKING_UPDATED',
            actorId: userId,
            actorRole: isAdmin ? 'ADMIN' : 'provider',
            targetType: 'BOOKING',
            targetId: params.id,
            ipAddress: req.headers.get('x-forwarded-for') ?? null,
            userAgent: req.headers.get('user-agent') ?? null,
            metadata: { changes } as any,
            success: true,
          },
        })
        return result
      }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 10000 })
    }

    // Update Google Calendar event if exists and calendar is connected
    if (updated?.googleCalendarEventId && updated?.provider?.syncGoogleCalendar) {
      try {
        await googleCalendarService.updateCalendarEvent(
          updated.providerId,
          updated.googleCalendarEventId,
          {
            startTime: updated.startTime as Date,
            endTime: updated.endTime as Date,
            customerName: updated.customer?.name || '',
            customerPhone: updated.customer?.phone || '',
            pickupAddress: updated.pickupAddress || undefined,
            notes: updated.notes || undefined
          }
        )
      } catch (calendarError) {
        console.error('Failed to update calendar event:', calendarError)
      }
    }

    return NextResponse.json(updated)
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.errors }, { status: 400 })
    }
    const code = (error as any)?.code
    if (code === 'UNAUTHORIZED') return NextResponse.json({ error: (error as Error).message }, { status: 403 })
    if (code === 'BOOKING_NOT_FOUND') return NextResponse.json({ error: (error as Error).message }, { status: 404 })
    if (code === 'BOOKING_STATE_LOCKED') return NextResponse.json({ error: (error as Error).message }, { status: 403 })
    if (code === 'CONCURRENT_BOOKING_UPDATE' || code === 'CONCURRENT_RESCHEDULE' || code === 'SLOT_CONFLICT') {
      return NextResponse.json({ error: (error as Error).message, code }, { status: 409 })
    }
    if (code === 'INSUFFICIENT_BALANCE' || code === 'STRIPE_PAID_PRICE_CHANGE') {
      return NextResponse.json({ error: (error as Error).message, code }, { status: 422 })
    }
    if (code === 'ALREADY_COMPLETED' || code === 'ALREADY_CANCELLED' || code === 'PACKAGE_DURATION_LOCKED' || code === 'INVALID_DURATION') {
      return NextResponse.json({ error: (error as Error).message, code }, { status: 400 })
    }
    console.error('Update booking error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getServerSession(authOptions)
    
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Check if user is admin or instructor
    const isAdmin = session!.user!.role === 'ADMIN' || session!.user!.role === 'SUPER_ADMIN'
    const providerId = session!.user!.providerId

    // Only admins and instructors can view bookings
    if (!isAdmin && !providerId) {
      return NextResponse.json({ error: 'Unauthorized - must be admin or instructor' }, { status: 403 })
    }

    // Verify booking exists and user has permission
    const bookingWhere: any = { id: params.id }
    if (!isAdmin) {
      // Non-admins (instructors) can only view their own bookings
      bookingWhere.providerId = providerId
    }

    const booking = await prisma.booking.findFirst({
      where: bookingWhere,
      include: { customer: {
          select: { id: true, name: true, phone: true, email: true, userId: true }
        },
        // Include instructor timezone fields so the detail page can display times correctly
        provider: {
          select: { timezone: true, state: true }
        }
      }
    }) as any

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found or access denied' }, { status: 404 })
    }

    return NextResponse.json(booking)
  } catch (error) {
    console.error('Fetch booking error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const isAdmin = session!.user!.role === 'ADMIN' || session!.user!.role === 'SUPER_ADMIN'
    const providerId = session!.user!.providerId

    if (!isAdmin && !providerId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    // Rate limiting — prevent automated deletion spam
    const rlDeleteId = getRateLimitIdentifier(session!.user!.id, req.headers.get('x-forwarded-for'), 'booking-delete')
    const rlDelete = await checkRateLimit(bookingActionRateLimit, rlDeleteId)
    if (!rlDelete.success) {
      return NextResponse.json({ error: rlDelete.error }, { status: 429, headers: rlDelete.headers })
    }

    const bookingWhere: any = { id: params.id }
    if (!isAdmin) bookingWhere.providerId = providerId

    const booking = await prisma.booking.findFirst({
      where: bookingWhere,
      include: { provider: { include: { user: true } }, customer: true }
    }) as any

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found or access denied' }, { status: 404 })
    }

    if (booking.status === 'COMPLETED') {
      return NextResponse.json(
        { error: 'Cannot delete completed bookings. Financial records must be retained.' },
        { status: 403 }
      )
    }

    const now = new Date()

    // Block deletion of paid future bookings — must use /cancel instead
    // which applies the correct refund policy. DELETE is only for unpaid or past bookings.
    if (booking.isPaid && booking.startTime && booking.startTime > now) {
      return NextResponse.json({
        error: 'Cannot delete a paid upcoming booking. Use the cancel endpoint to apply the correct refund policy.',
        useCancel: true,
      }, { status: 409 })
    }

    // For paid past bookings or bookings that passed without completion,
    // issue a full refund to the client wallet before soft-deleting
    let refundIssued = false
    if (booking.isPaid && booking.price > 0 && booking.customer?.userId) {
      try {
        await prisma.$transaction(async (tx) => {
          const wallet = await tx.clientWallet.findUnique({
            where: { userId: booking.customer!.userId! },
          })
          if (wallet) {
            await tx.walletTransaction.create({
              data: {
                walletId: wallet.id,
                type: 'CREDIT',
                amount: booking.price,
                description: `Refund — booking deleted (${booking.id.slice(-8)})`,
                status: 'CONFIRMED',
              },
            })
            await tx.clientWallet.update({
              where: { id: wallet.id },
              data: { balance: { increment: booking.price } },
            })
          }
        })
        refundIssued = true
      } catch (refundErr) {
        console.error('Refund on delete failed — proceeding with soft delete:', refundErr)
      }
    }

    // Soft delete — data is NEVER hard deleted
    await prisma.booking.update({
      where: { id: params.id },
      data: {
        status: 'CANCELLED',
        deletedAt: now,
        deletedBy: session!.user!.id,
      } as any
    })

    // Write immutable audit log entry with full booking snapshot
    try {
      await prisma.auditLog.create({
        data: {
          action: 'BOOKING_DELETED',
          actorId: session!.user.id!,
          actorRole: isAdmin ? 'ADMIN' : 'provider',
          targetType: 'BOOKING',
          targetId: params.id,
          ipAddress: req.headers.get('x-forwarded-for') || 'unknown',
          userAgent: req.headers.get('user-agent') || 'unknown',
          metadata: {
            // Full snapshot before deletion — court-ready evidence
            bookingSnapshot: {
              id: booking.id,
              customerId: booking.customerId,
              customerName: booking.customer?.name,
              providerId: booking.providerId,
              instructorName: booking.provider?.name,
              startTime: booking.startTime,
              endTime: booking.endTime,
              price: booking.price,
              status: booking.status,
              isPaid: booking.isPaid,
              createdAt: booking.createdAt,
            },
            deletedAt: now.toISOString(),
            deletedBy: session!.user!.id,
            deletedByRole: isAdmin ? 'ADMIN' : 'provider',
          }
        }
      })
    } catch (auditError) {
      console.error('Audit log failed for booking deletion:', auditError)
    }

    // Email client when booking is removed from list
    if (booking.customer?.email) {
      const isPastBooking = booking.startTime && booking.startTime < now
      // Resolve timezone for this booking's context — booking.provider is included above
      const deleteBookingTimezone = booking.provider
        ? booking.provider.timezone
          ? resolveTimezone(booking.provider.timezone)
          : timezoneFromState(booking.provider.state)
        : DEFAULT_TIMEZONE
      const bookingDateStr = booking.startTime
        ? new Date(booking.startTime).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: deleteBookingTimezone })
        : 'N/A'
      const bookingTimeStr = booking.startTime
        ? new Date(booking.startTime).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', timeZone: deleteBookingTimezone })
        : 'N/A'
      const cancelNote = isPastBooking
        ? 'No refund applies — this lesson had already passed at the time of cancellation.'
        : 'If a refund applies, it will be credited to your DriveBook wallet.'

      try {
        await emailService.sendGenericEmail({
          from: getProviderBookingsSender(booking.provider),  // WLA-015 FIX
          to: booking.customer.email,
          subject: `Booking Cancelled — ${bookingDateStr}`,
          html: `
            <h2>Booking Cancelled</h2>
            <p>Hi ${booking.customer.name},</p>
            <p>Your driving lesson with <strong>${booking.provider?.name}</strong> has been cancelled.</p>
            <table style="border-collapse:collapse;width:100%;margin:16px 0">
              <tr><td style="padding:8px;border:1px solid #e5e7eb;font-weight:600">Date</td>
                  <td style="padding:8px;border:1px solid #e5e7eb">${bookingDateStr}</td></tr>
              <tr><td style="padding:8px;border:1px solid #e5e7eb;font-weight:600">Time</td>
                  <td style="padding:8px;border:1px solid #e5e7eb">${bookingTimeStr}</td></tr>
              <tr><td style="padding:8px;border:1px solid #e5e7eb;font-weight:600">Reference</td>
                  <td style="padding:8px;border:1px solid #e5e7eb;font-family:monospace">${booking.id}</td></tr>
            </table>
            <p>${cancelNote}</p>
            <p style="color:#6b7280;font-size:12px">If you believe this was an error, please contact support with your booking reference above.</p>
          `
        })
      } catch (emailError) {
        console.error('Failed to send deletion email to client:', emailError)
      }
    }

    // In-app notification to client
    try {
      if (booking.customer?.userId) {
        const { notifyClientBookingCancelled } = await import('@/lib/services/notifications')
        await notifyClientBookingCancelled(
          booking.customer.userId,
          booking.provider?.name || 'Your instructor',
          params.id,
          booking.provider ?? undefined
        )
      }
    } catch (notifError) {
      console.error('Failed to send client notification:', notifError)
    }

    // Delete from Google Calendar if connected
    if ((booking as any).googleCalendarEventId && booking.provider?.syncGoogleCalendar) {
      try {
        await googleCalendarService.deleteCalendarEvent(
          booking.providerId,
          (booking as any).googleCalendarEventId
        )
      } catch (calendarError) {
        console.error('Failed to delete calendar event:', calendarError)
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Booking cancelled. Record retained for audit purposes.',
      refundIssued,
      auditId: params.id
    })
  } catch (error) {
    console.error('Delete booking error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
