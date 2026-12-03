import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getDisplayName } from '@/lib/utils/account';

export const dynamic = 'force-dynamic';

/**
 * GET /api/client/pending-reviews
 * Returns completed bookings (past startTime, status CONFIRMED or COMPLETED)
 * that have not yet been reviewed by this client.
 */
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (session.user.role !== 'CLIENT') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const user = await prisma.user.findUnique({ where: { email: session!.user!.email } });
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    const clients = await prisma.customer.findMany({
      where: { userId: user.id },
      select: { id: true },
    });
    const clientIds = clients.map((client) => client.id);
    if (clientIds.length === 0) return NextResponse.json([]);

    const now = new Date();

    const bookings = await prisma.booking.findMany({
      where: {
        customerId: { in: clientIds },
        // Only bookings the instructor has explicitly marked COMPLETED are
        // eligible for review. An elapsed CONFIRMED booking is NOT completed —
        // the instructor must record completion first (Option B policy).
        status: 'COMPLETED',
        startTime: { lt: now },
        customerRating: null,
        reviewGivenAt: null,
      },
      include: {
        provider: { select: { name: true, businessName: true, accountType: true, subscriptionTier: true } },
      },
      orderBy: { startTime: 'desc' },
      take: 20,
    });

    const pending = bookings.map((b: any) => ({
      id: b.id,
      bookingId: b.id,
      instructorName: getDisplayName(b.provider),
      // Guard null startTime — page renders new Date(bookingDate) so empty string → Invalid Date
      bookingDate: b.startTime ? b.startTime.toISOString() : null,
    }));

    return NextResponse.json(pending);
  } catch (error) {
    console.error('Pending reviews error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
