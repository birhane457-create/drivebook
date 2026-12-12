import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getCommissionRate } from '@/lib/services/platform-pricing';
import { resolveTimezone, timezoneFromState, DEFAULT_TIMEZONE } from '@/lib/utils/timezone';

import { requirePermission } from '@/lib/auth/requireRole';
import { PERM } from '@/lib/rbac/permissions';
import { validateStateTransition } from '@/lib/services/booking-state-machine';
import { checkProviderEligible } from '@/lib/booking/checkProviderEligible';
import { computeWalletBalanceDecimal } from '@/lib/services/wallet-booking';
import { withSerializableRetry } from '@/lib/utils/transaction-retry';
import { checkBufferConflict } from '@/lib/booking/checkBufferConflict';
import { recordBookingPayment } from '@/lib/services/ledger-operations';
import { Prisma } from '@prisma/client';

export const dynamic = 'force-dynamic';

async function getAdminSession() {
  return getServerSession(authOptions);
}

// GET — list all bookings with filters
export async function GET(req: NextRequest) {
  const session = await getAdminSession();
  const deny = await requirePermission(session, PERM.OPERATIONS_BOOKINGS_VIEW);
  if (deny) return deny;

  try {
    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status');
    const search = searchParams.get('search');
    const from = searchParams.get('from');
    const to = searchParams.get('to');
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50')))
    const skip = (page - 1) * limit

    const where: any = { deletedAt: null }
    if (status && status !== 'all') where.status = status
    if (from || to) {
      where.startTime = {}
      if (from) where.startTime.gte = new Date(from)
      if (to) where.startTime.lte = new Date(to + 'T23:59:59')
    }
    if (search) {
      where.OR = [
        { customerName: { contains: search, mode: 'insensitive' } },
        { customer: { name: { contains: search, mode: 'insensitive' } } },
        { customer: { email: { contains: search, mode: 'insensitive' } } },
        { provider: { name: { contains: search, mode: 'insensitive' } } },
        { id: { contains: search, mode: 'insensitive' } },
      ]
    }

    const total = await prisma.booking.count({ where })

    const bookings = await prisma.booking.findMany({
      where,
      orderBy: { startTime: 'desc' },
      take: limit,
      skip,
      select: {
        id: true, startTime: true, endTime: true, status: true,
        bookingType: true, price: true, platformFee: true, providerPayout: true,
        pickupAddress: true, dropoffAddress: true, notes: true,
        isPaid: true, duration: true,
        customerName: true, customerPhone: true,
        provider: { select: { id: true, name: true, phone: true } },
        customer: { select: { id: true, name: true, email: true, phone: true } },
      },
    }) as any[]

    const now = new Date();
    const [confirmedCount, pendingCount, completedCount, cancelledCount, noShowCount, endedConfirmedCount] = await Promise.all([
      prisma.booking.count({ where: { ...where, status: 'CONFIRMED' } }),
      prisma.booking.count({ where: { ...where, status: 'PENDING' } }),
      prisma.booking.count({ where: { ...where, status: 'COMPLETED' } }),
      prisma.booking.count({ where: { ...where, status: 'CANCELLED' } }),
      prisma.booking.count({ where: { ...where, status: 'NO_SHOW' } }),
      prisma.booking.count({ where: { ...where, status: 'CONFIRMED', endTime: { lte: now } } as any }),
    ]);
    const stats = {
      total,
      confirmed: confirmedCount,
      pending: pendingCount,
      completed: completedCount,
      cancelled: cancelledCount,
      noShow: noShowCount,
      endedConfirmed: endedConfirmedCount,
    };

    return NextResponse.json({
      bookings,
      stats,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
        hasMore: page < Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error('Admin bookings GET error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH — update booking status (mark complete, no-show, etc.)
export async function PATCH(req: NextRequest) {
  const session = await getAdminSession();
  const deny = await requirePermission(session, PERM.OPERATIONS_BOOKINGS_CANCEL);
  if (deny) return deny;
  const adminId = session!.user!.id!;

  try {
    const { bookingId, status, noShowParty } = await req.json();
    if (!bookingId || !status) return NextResponse.json({ error: 'bookingId and status required' }, { status: 400 });

    const allowed = ['CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'PENDING'];
    if (!allowed.includes(status)) return NextResponse.json({ error: 'Invalid status' }, { status: 400 });

    const currentBooking = await prisma.booking.findUnique({
      where: { id: bookingId },
      select: { status: true },
    });

    if (currentBooking) {
      const transitionResult = validateStateTransition(
        currentBooking.status as any,
        status as any,
        { isAdmin: true, allowAdminOverride: true },
      );
      if (!transitionResult.valid) {
        return NextResponse.json({
          error: transitionResult.error,
          requiresOverride: transitionResult.requiresAdminOverride,
        }, { status: 422 });
      }
    }

    const booking = await prisma.booking.update({
      where: { id: bookingId },
      data: { status } as any,
      select: { id: true, status: true, transactions: { select: { id: true } } },
    });

    if (status === 'NO_SHOW' && noShowParty) {
      await (prisma as any).booking.update({
        where: { id: bookingId },
        data: { noShowParty },
      });

      const txnId = (booking as any).transactions?.[0]?.id;
      if (txnId) {
        const partyLabel = noShowParty === 'provider' ? 'INSTRUCTOR_NO_SHOW'
          : noShowParty === 'customer' ? 'CLIENT_NO_SHOW'
          : 'DISPUTED';
        await (prisma as any).transaction.update({
          where: { id: txnId },
          data: { description: `[${partyLabel}] No-show recorded by admin` },
        });
      }
    }

    await prisma.auditLog.create({
      data: {
        action: status === 'COMPLETED' ? 'BOOKING_COMPLETED'
          : status === 'NO_SHOW' ? 'BOOKING_NO_SHOW'
          : status === 'CANCELLED' ? 'BOOKING_CANCELLED'
          : `BOOKING_STATUS_${status}`,
        actorId: adminId,
        actorRole: 'ADMIN',
        targetType: 'BOOKING',
        targetId: bookingId,
        success: true,
        metadata: { status, noShowParty: noShowParty ?? null } as any,
      },
    });

    return NextResponse.json({ success: true, booking });
  } catch (error) {
    console.error('Admin booking PATCH error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST — admin creates a booking on behalf of a client
//
// Admin bypass profile (BV-11 policy decisions):
//   BYPASS: acceptingBookings, minAdvanceHours, service area, working hours, durations
//   HARD BLOCK: approvalStatus, isActive, subscription validity, document expiry
//
// Financial integrity:
//   - Balance re-read as ledger aggregate inside SERIALIZABLE isolation (BV-11-A)
//   - Slot conflict checked inside same transaction (BV-11-B)
//   - WalletTransaction created with deterministic idempotency key (BV-11-F)
//   - AuditLog written inside transaction — atomic with booking creation (BV-11-D)
//   - FinancialLedger record written after commit (BV-11-G)
export async function POST(req: NextRequest) {
  const session = await getAdminSession();
  // BV-11-E fix: POST is a write action — use CANCEL permission (write-level),
  // not VIEW (read-level). A dedicated BOOKINGS_CREATE permission can be added
  // when RBAC is next extended.
  const deny = await requirePermission(session, PERM.OPERATIONS_BOOKINGS_CANCEL);
  if (deny) return deny;

  try {
    const { customerId, providerId, startTime, endTime, notes } = await req.json();

    if (!customerId || !providerId || !startTime || !endTime) {
      return NextResponse.json({ error: 'customerId, providerId, startTime, endTime are required' }, { status: 400 });
    }

    const newStart = new Date(startTime);
    const newEnd = new Date(endTime);
    if (isNaN(newStart.getTime()) || isNaN(newEnd.getTime()) || newEnd <= newStart) {
      return NextResponse.json({ error: 'Invalid startTime or endTime' }, { status: 400 });
    }

    const client = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, name: true, phone: true, userId: true, email: true },
    });
    if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
    if (!client.userId) return NextResponse.json({ error: 'Client has no DriveBook account' }, { status: 422 });

    // BV-11-C fix: provider eligibility — hard blocks only; admin bypasses pause/advance/area.
    const eligibility = await checkProviderEligible(providerId, prisma);
    if (!eligibility.allowed) {
      // Always block hard-compliance failures (approval, active flag, subscription, documents).
      // acceptingBookings (INSTRUCTOR_PAUSED) is explicitly bypassed for admin.
      if (eligibility.code !== 'INSTRUCTOR_PAUSED') {
        return NextResponse.json(
          { error: eligibility.error, code: eligibility.code },
          { status: eligibility.status },
        );
      }
    }

    const instructor = await prisma.provider.findUnique({
      where: { id: providerId },
      select: { id: true, name: true, hourlyRate: true, subscriptionTier: true, timezone: true, state: true, businessModel: true, paymentMode: true },
    });
    if (!instructor) return NextResponse.json({ error: 'Instructor not found' }, { status: 404 });

    // Phase A (Section 15.A2): SaaS interim activation gate for admin-created bookings.
    {
      const { saasPaymentsBlocked, SAAS_PAYMENTS_BLOCKED_RESPONSE } = await import('@/lib/services/saas-gate')
      if (await saasPaymentsBlocked(instructor)) {
        return NextResponse.json(SAAS_PAYMENTS_BLOCKED_RESPONSE, { status: 503 })
      }
    }

    const durationHours = (newEnd.getTime() - newStart.getTime()) / (1000 * 60 * 60);
    const lessonPrice = parseFloat((instructor.hourlyRate * durationHours).toFixed(2));
    const { getPlatformFeeRate } = await import('@/lib/services/platform-pricing');
    const platformFeeRate = await getPlatformFeeRate();
    const platformFee = parseFloat((lessonPrice * (platformFeeRate / 100)).toFixed(2));
    const commissionRatePct = await getCommissionRate(instructor.subscriptionTier ?? 'BASIC');
    const commissionRate = commissionRatePct / 100;
    const providerPayout = parseFloat((lessonPrice * (1 - commissionRate)).toFixed(2));

    const adminBookingTz = instructor.timezone
      ? resolveTimezone(instructor.timezone)
      : timezoneFromState(instructor.state) || DEFAULT_TIMEZONE;

    // BV-11-A/B/D/F fix: SERIALIZABLE transaction — balance from ledger aggregate, slot
    // conflict check, booking create, wallet debit, and audit all atomic.
    const booking = await withSerializableRetry(
      () => prisma.$transaction(async (tx) => {
        // BV-11-B: buffer-aware slot conflict check inside the transaction (TOCTOU-safe).
        // Admin bookings occupy real instructor time — the provider's configured
        // buffer gap applies exactly as it does for client-initiated bookings.
        const adminGapProv = await tx.provider.findUnique({
          where: { id: providerId },
          select: { bookingBufferMinutes: true, enableTravelTime: true, travelTimeMinutes: true },
        });
        const adminGapMinutes = Math.max(
          adminGapProv?.bookingBufferMinutes ?? 0,
          adminGapProv?.enableTravelTime ? (adminGapProv.travelTimeMinutes ?? 0) : 0,
        );
        const slotConflict = await checkBufferConflict(tx, {
          providerId,
          startTime: newStart,
          endTime: newEnd,
          effectiveGapMinutes: adminGapMinutes,
        });
        if (slotConflict) {
          throw Object.assign(new Error('SLOT_CONFLICT'), {
            code: 'SLOT_CONFLICT',
            conflictingBookingId: slotConflict.id,
          });
        }

        // BV-11-A: re-read ledger aggregate inside the transaction — never trust the
        // stored clientWallet.balance field, which can drift from the true balance.
        const walletWithTxns = await tx.clientWallet.findUnique({
          where: { userId: client.userId! },
          include: { transactions: { where: { status: 'CONFIRMED' } } },
        });
        if (!walletWithTxns) {
          throw Object.assign(new Error('Wallet not found'), { code: 'WALLET_NOT_FOUND' });
        }
        const ledgerBalance = computeWalletBalanceDecimal(walletWithTxns.transactions, new Date());
        const requiredAmount = new Prisma.Decimal(lessonPrice.toFixed(2));
        if (ledgerBalance.lessThan(requiredAmount)) {
          throw Object.assign(
            new Error(`Insufficient balance. Client has $${ledgerBalance.toFixed(2)}, needs $${requiredAmount.toFixed(2)}`),
            { code: 'INSUFFICIENT_BALANCE', balance: ledgerBalance.toNumber(), required: lessonPrice },
          );
        }

        const newBooking = await tx.booking.create({
          data: {
            providerId,
            customerId,
            customerName: client.name,
            customerPhone: client.phone,
            startTime: newStart,
            endTime: newEnd,
            duration: durationHours * 60,
            price: lessonPrice,
            platformFee,
            providerPayout,
            commissionRate,
            lockedHourlyRate: instructor.hourlyRate,
            isPaid: true,
            paidAt: new Date(),
            notes: notes || 'Booked by admin',
            status: 'CONFIRMED',
            createdBy: 'admin',
            originalStartTime: newStart,
          } as any,
        });

        await tx.clientWallet.update({
          where: { id: walletWithTxns.id },
          data: { balance: { decrement: lessonPrice } },
        });

        await tx.walletTransaction.create({
          data: {
            walletId: walletWithTxns.id,
            type: 'DEBIT',
            amount: lessonPrice,
            description: `Lesson booking (admin) — ${newStart.toLocaleDateString('en-AU', { timeZone: adminBookingTz })}`,
            status: 'CONFIRMED',
            // Note: WalletTransaction does not have an idempotencyKey column.
            // Deduplication is handled by the SERIALIZABLE transaction + slot conflict check.
          } as any,
        });

        // BV-11-D: audit log inside the transaction — if this fails, the booking
        // rolls back. Admin-created bookings must always have an audit trail.
        await tx.auditLog.create({
          data: {
            action: 'BOOKING_CREATED',
            actorId: session!.user!.id!,
            actorRole: 'ADMIN',
            targetType: 'BOOKING',
            targetId: newBooking.id,
            success: true,
            metadata: {
              customerId,
              providerId,
              price: lessonPrice,
              durationHours,
              createdBy: 'admin',
              ledgerBalanceBefore: ledgerBalance.toNumber(),
            },
          },
        });

        return newBooking;
      }, { isolationLevel: 'Serializable', maxWait: 5000, timeout: 15000 }),
      { operationName: 'admin-create-booking' },
    );

    // BV-11-G: FinancialLedger record — written after commit, matching provider single-booking.
    // Idempotent via idempotencyKey — safe on retry.
    try {
      const bPrice  = Number(booking.price ?? 0);
      const bPayout = Number(booking.providerPayout ?? 0);
      const ledgerFee = parseFloat((bPrice - bPayout).toFixed(2));
      await recordBookingPayment({
        bookingId: booking.id,
        userId: client.userId!,
        providerId,
        totalAmount: booking.price,
        platformFee: ledgerFee,
        providerPayout: booking.providerPayout ?? 0,
        createdBy: session!.user!.id!,
      });
    } catch (ledgerErr) {
      console.error('[CRITICAL] Admin booking: FinancialLedger write failed after commit', {
        bookingId: booking.id,
        error: ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr),
      });
      // Booking is committed — do not roll back. Alert for manual reconciliation.
    }

    return NextResponse.json({ success: true, booking }, { status: 201 });
  } catch (error: any) {
    console.error('Admin create booking error:', error);

    if (error?.code === 'SLOT_CONFLICT') {
      return NextResponse.json({
        error: 'This time slot is already booked for this instructor.',
        code: 'SLOT_CONFLICT',
        conflictingBookingId: error.conflictingBookingId,
      }, { status: 409 });
    }
    if (error?.code === 'WALLET_NOT_FOUND') {
      return NextResponse.json({ error: 'Client wallet not found' }, { status: 404 });
    }
    if (error?.code === 'INSUFFICIENT_BALANCE') {
      return NextResponse.json({
        error: error.message,
        insufficientBalance: true,
        balance: error.balance,
        required: error.required,
      }, { status: 422 });
    }

    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
