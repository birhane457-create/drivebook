// @ts-nocheck
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';


export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    const instructors = await prisma.provider.findMany({
      where: {
        // Only return approved, active, and bookable instructors.
        // These conditions mirror checkProviderEligible() so discovery and
        // booking use consistent eligibility rules.
        approvalStatus: 'APPROVED',
        isActive: true,
        hourlyRate: { gt: 0 },
        acceptingBookings: true,
        // Subscription must be ACTIVE or an unexpired TRIAL.
        // PAST_DUE, CANCELED and expired-TRIAL providers cannot accept bookings
        // and must not appear in public discovery.
        OR: [
          { subscriptionStatus: 'ACTIVE' },
          {
            subscriptionStatus: 'TRIAL',
            trialEndsAt: { gte: new Date() },
          },
        ],
        // Service area policy (D2 / No-radius rule):
        // A provider with no configured radius and no base address cannot be
        // located by students. We require at least a base address so the
        // student knows roughly where the instructor operates.
        // A provider with a base address but no radius is treated as having
        // unrestricted availability — the student's pickup address is still
        // shown to them and the instructor can decline. This is the least
        // disruptive policy for existing accounts at launch.
        baseAddress: { not: null },
      },
      select: {
        id: true,
        name: true,
        bio: true,
        profileImage: true,
        hourlyRate: true,
        baseAddress: true,
        languages: true,
        // DATA-EXP-01: phone removed — not required by any public booking flow
        // averageRating and totalReviews are pre-aggregated on the Provider row;
        // there is no separate Review model — ratings live on Booking.customerRating
        averageRating: true,
        totalReviews: true,
        _count: {
          select: {
            bookings: true,
          },
        },
      },
      orderBy: {
        name: 'asc',
      },
    });

    // Format response — shape matches what mobile and web booking flows expect
    const formattedInstructors = instructors.map((instructor: any) => {
      return {
        id: instructor.id,
        name: instructor.name,
        bio: instructor.bio,
        profileImage: instructor.profileImage,
        hourlyRate: instructor.hourlyRate,
        baseAddress: instructor.baseAddress,
        languages: instructor.languages,
        // DATA-EXP-01: phone intentionally omitted from public response
        rating: instructor.averageRating ? Number(instructor.averageRating.toFixed(1)) : null,
        reviews: instructor.totalReviews,
        totalBookings: instructor._count.bookings,
      };
    });

    return NextResponse.json(formattedInstructors);
  } catch (error) {
    console.error('Error fetching public providers:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
