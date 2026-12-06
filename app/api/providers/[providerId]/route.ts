import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { mergeDrivingProfile } from '@/lib/extensions/driving/providerProfile';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: { providerId: string } }
) {
  try {
    const { providerId } = params;

    const provider = await prisma.provider.findUnique({
      where: { id: providerId, isActive: true },
      select: {
        id: true,
        name: true,
        phone: true,
        bio: true,
        profileImage: true,
        hourlyRate: true,
        averageRating: true,
        totalReviews: true,
        baseAddress: true,
        serviceRadiusKm: true,
        allowedDurations: true,
        userId: true,
      },
    });

    if (!provider) {
      return NextResponse.json(
        { error: 'Provider not found' },
        { status: 404 }
      );
    }

    // Merge driving-specific fields from extension table
    const withDriving = await mergeDrivingProfile(provider.id, provider as any);

    return NextResponse.json({
      id: provider.id,
      name: provider.name,
      profileImage: provider.profileImage,
      bio: provider.bio,
      phone: provider.phone,
      hourlyRate: provider.hourlyRate,
      averageRating: provider.averageRating ?? 0,
      totalReviews: provider.totalReviews ?? 0,
      baseAddress: provider.baseAddress ?? '',
      serviceRadiusKm: provider.serviceRadiusKm ?? 0,
      distance: 0, // Not calculated in this route — only relevant after location search
      allowedDurations: Array.isArray(provider.allowedDurations)
        ? (provider.allowedDurations as number[])
        : (await (await import('@/lib/config/platform-settings')).getBookingSettingsAsync()).defaultAllowedDurations,
    });
  } catch (error) {
    console.error('Error fetching provider:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
