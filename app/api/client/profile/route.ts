import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getProfileBookingCounts } from '@/lib/services/profile-counts';
import { toBookingDurationMinutes } from '@/lib/utils/booking-duration';
import { DEFAULT_TIMEZONE, getLocalDateKey, formatLocalTime } from '@/lib/utils/timezone';
import { z } from 'zod';


export const dynamic = 'force-dynamic';
export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    
    if (!session?.user?.email) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    if (session.user.role !== 'CLIENT') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Pagination params
    const { searchParams } = new URL(req.url)
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get('limit') || '10')))
    const skip = (page - 1) * limit

    // Filter by the same business meaning used by the dashboard tabs.
    // In particular, CONFIRMED bookings are split by scheduled end time:
    // an overdue booking must not remain in the Upcoming tab while cron runs.
    const statusParam = searchParams.get('status');
    const requestedStatuses = statusParam
      ? new Set(statusParam.split(',').map((value) => value.trim()).filter(Boolean))
      : null;
    const now = new Date();
    const statusConditions: any[] = [];

    if (!requestedStatuses || requestedStatuses.has('upcoming')) {
      statusConditions.push({
        status: 'CONFIRMED',
        OR: [{ endTime: null }, { endTime: { gt: now } }],
      });
    }
    if (!requestedStatuses || requestedStatuses.has('awaiting_payment')) {
      statusConditions.push({ status: 'PENDING_PAYMENT' });
    }
    if (!requestedStatuses || requestedStatuses.has('awaiting_confirmation')) {
      statusConditions.push({ status: 'PENDING' });
    }
    if (!requestedStatuses || requestedStatuses.has('completed')) {
      statusConditions.push({ status: { in: ['COMPLETED', 'NO_SHOW'] } });
      statusConditions.push({
        status: 'CONFIRMED',
        endTime: { not: null, lte: now },
      });
    }
    if (!requestedStatuses || requestedStatuses.has('cancelled')) {
      statusConditions.push({ status: 'CANCELLED' });
    }
    if (!requestedStatuses || requestedStatuses.has('expired')) {
      statusConditions.push({ status: 'EXPIRED' });
    }

    const user = await prisma.user.findUnique({
      where: { email: session!.user!.email },
      include: {
        customers: {
          orderBy: { id: 'desc' }
        }
      }
    });

    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    // Get the most recent client record (for display details)
    const clientRecord = (user as any).customers[0];

    // Collect all client IDs linked to this user
    const clientIds = (user as any).customers.map((c: any) => c.id);

    // CP-01 FIX: when the user has no linked Customer records, return empty
    // rather than querying { customerId: null } which would disclose
    // offline bookings belonging to other accounts.
    if (clientIds.length === 0) {
      return NextResponse.json({
        user: {
          name: user.name || user.email.split('@')[0],
          email: user.email,
          phone: '',
          address: ''
        },
        bookings: [],
        pagination: { page, limit, total: 0, pages: 0, hasMore: false },
        upcomingCount: 0,
        pastCount: 0,
      });
    }

    // Get total count
    const where = {
      customerId: { in: clientIds },
      ...(requestedStatuses ? { OR: statusConditions } : {}),
    };

    const total = await prisma.booking.count({ where });

    // Get user's bookings via customerId only
    const bookingsRaw = await prisma.booking.findMany({
      where,
      include: {
        provider: {
          select: {
            id: true,
            name: true,
            hourlyRate: true,
            phone: true,
            whatsapp: true,
            timezone: true,
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip,
    });

    // De-duplicate bookings in case a record matches both customerId and customerEmail
    const bookingMap = new Map<string, typeof bookingsRaw[number]>();
    for (const b of bookingsRaw) {
      bookingMap.set(b.id, b);
    }
    const bookings = Array.from(bookingMap.values());

    const upcomingBookings = bookings.filter((b: any) => {
      if (!b.startTime) return false;
      return b.startTime > now && b.status === 'CONFIRMED';
    });
    const pastBookings = bookings.filter((b: any) => {
      if (!b.startTime) return false;
      return b.startTime <= now && b.status === 'COMPLETED';
    });

    const activeBookings = bookings.filter((b: any) => {
      // Always show these â€” student needs to see them
      if (b.status === 'PENDING_PAYMENT') return true; // "Awaiting Payment"
      if (b.status === 'PENDING') return true;          // "Awaiting Confirmation"
      // Show terminal states so student has history
      if (b.status === 'CONFIRMED') return true;
      if (b.status === 'COMPLETED') return true;
      if (b.status === 'NO_SHOW') return true;
      if (b.status === 'CANCELLED') return true;
      if (b.status === 'EXPIRED') return true;
      return false;
    });

    return NextResponse.json({
      user: {
        name: clientRecord?.name || user.name || user.email.split('@')[0],
        email: user.email,
        phone: clientRecord?.phone || '',
        address: clientRecord?.defaultPickupAddress || ''
      },
      bookings: activeBookings.map((b: any) => {
        const durationMinutes = toBookingDurationMinutes(b.duration, b.createdBy, b.bookingType);
        // Map database status to frontend display status
        // Rule: only use time-based fallback for CONFIRMED bookings that the
        // cron hasn't processed yet (endTime passed but still CONFIRMED).
        // Never override an explicit terminal status (COMPLETED, NO_SHOW, etc.)
        let displayStatus: string;
        switch (b.status) {
          case 'CONFIRMED':
            displayStatus = b.endTime && b.endTime <= now ? 'completed' : 'upcoming';
            break;
          case 'COMPLETED':
          case 'NO_SHOW':
            displayStatus = 'completed';
            break;
          case 'PENDING_PAYMENT':
            displayStatus = 'awaiting_payment';
            break;
          case 'PENDING':
            displayStatus = 'awaiting_confirmation';
            break;
          case 'CANCELLED':
            displayStatus = 'cancelled';
            break;
          case 'EXPIRED':
            displayStatus = 'expired';
            break;
          default:
            displayStatus = 'upcoming';
        }

        // Lesson times in the PROVIDER's timezone (where the lesson happens);
        // startAt + providerTimezone included so the client can also convert
        // to the viewer's own local timezone.
        const bookingTz = b.provider?.timezone || DEFAULT_TIMEZONE;

        return {
          id: b.id,
          // Date/time in the provider's timezone, NOT raw UTC.
          // Previously this sliced the UTC ISO string directly — a 10:30 AWST
          // lesson (02:30Z) displayed as "02:30" on the client dashboard, and
          // late-evening lessons shifted to the previous day's date.
          // getLocalDateKey returns YYYY-MM-DD (en-CA format) — the same
          // shape the reschedule API expects.
          date: b.startTime ? getLocalDateKey(b.startTime, bookingTz) : null,
          time: b.startTime ? formatLocalTime(b.startTime, bookingTz, { hour: '2-digit', minute: '2-digit', hour12: false }) : null,
          startAt: b.startTime ? b.startTime.toISOString() : null,
          providerTimezone: bookingTz,
          duration: durationMinutes,
          status: displayStatus,
          dbStatus: b.status,
          pickupAddress: (b as any).pickupAddress || null,
          notes: (b as any).notes || null,
          // For package bookings: price should always be the per-lesson rate (1hr Ã— hourlyRate).
          // Guard against old-bug bookings where price was incorrectly set to packageTotalPaid.
          // AUDIT FIX #13: Use lockedHourlyRate instead of current hourlyRate for historical packages
          price: (() => {
            const raw = b as any;
            if (raw.isPackageBooking) {
              const lockedRate = raw.lockedHourlyRate ?? b.provider.hourlyRate;
              const durationHours = (durationMinutes ?? 60) / 60;
              const expectedPrice = lockedRate * durationHours;
              // If price suspiciously high (>150% of expected), assume package total bug
              if (b.price > expectedPrice * 1.5) {
                return parseFloat(expectedPrice.toFixed(2));
              }
            }
            return b.price;
          })(),
          isPaid: b.isPaid,
          isPackageBooking: (b as any).isPackageBooking || false,
          packageHours: (b as any).packageHours || null,
          provider: {
            id: b.provider.id,
            name: b.provider.name,
            hourlyRate: b.provider.hourlyRate,
            phone: (b.provider as any).phone || null,
            whatsapp: (b.provider as any).whatsapp || null,
            timezone: (b.provider as any).timezone || null,
          }
        };
      }),
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
        hasMore: page < Math.ceil(total / limit),
      },
      // CP-07 FIX: derive counts from the full dataset, independent of the
      // current page.  Business definitions preserved from the original code.
      // Queries live in lib/services/profile-counts.ts (shared with tests).
      ...await getProfileBookingCounts(clientIds, now),
    });

  } catch (error) {
    console.error('Get profile error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    
    if (!session?.user?.email) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    if (session.user.role !== 'CLIENT') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json();
    const profileSchema = z.object({
      name: z.string().trim().min(1, 'Full name is required').max(120),
      phone: z.string().trim().max(30).default(''),
      address: z.string().trim().max(500).default(''),
    });
    const parsed = profileSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid profile information' },
        { status: 400 }
      );
    }
    const { name, phone, address } = parsed.data;

    const user = await prisma.user.findUnique({
      where: { email: session!.user!.email },
      include: { customers: { select: { id: true } } },
    });

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Keep the login identity and every linked customer record in sync.
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { name } });
      if (user.customers.length > 0) {
        await tx.customer.updateMany({
          where: { userId: user.id },
          data: { name, phone, defaultPickupAddress: address || null },
        });
      }
    });

    return NextResponse.json({
      success: true,
      user: {
          name,
          email: user.email,
          phone,
          address: address || ''
      }
    });

  } catch (error) {
    console.error('Update profile error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
