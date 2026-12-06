// GET /api/providers/search?location=<suburb|postcode|address>
// Returns active approved providers sorted by proximity to the supplied location.
// Falls back to returning all providers when the location cannot be geocoded.

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { geocodeAddress, calculateDistance } from '@/lib/utils/distance';
import { resolveLocationStatic } from '@/lib/services/resolve-location';
import { getBookingSettingsAsync } from '@/lib/config/platform-settings';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const location = searchParams.get('location')?.trim();

  if (!location) {
    return NextResponse.json({ error: 'location parameter required' }, { status: 400 });
  }

  // Fetch all active approved providers
  const providers = await prisma.provider.findMany({
    where: { approvalStatus: 'APPROVED', isActive: true },
    select: {
      id: true,
      name: true,
      bio: true,
      profileImage: true,
      hourlyRate: true,
      averageRating: true,
      totalReviews: true,
      baseAddress: true,
      baseLatitude: true,
      baseLongitude: true,
      serviceRadiusKm: true,
      allowedDurations: true,
    },
  });

  if (providers.length === 0) {
    return NextResponse.json({ providers: [] });
  }

  // Resolve the search location — static lookup first (fast, no external API), then Nominatim
  let searchCoords: { lat: number; lng: number } | null = null;
  const staticResult = resolveLocationStatic(location);
  if (staticResult) {
    searchCoords = { lat: staticResult.lat, lng: staticResult.lng };
  } else {
    searchCoords = await geocodeAddress(location);
  }

  // Build response — attach distance if we have coords
  // D1: resolve the platform default duration list once so unconfigured
  // instructors consistently show [60] min rather than a null/empty list.
  const defaultDurations = (await getBookingSettingsAsync()).defaultAllowedDurations;
  const withDistance = providers.map((p) => {
    let distance = 0;
    if (searchCoords && p.baseLatitude != null && p.baseLongitude != null) {
      distance = calculateDistance(
        searchCoords.lat,
        searchCoords.lng,
        p.baseLatitude,
        p.baseLongitude,
      );
    }
    return {
      id: p.id,
      name: p.name,
      bio: p.bio,
      profileImage: p.profileImage,
      hourlyRate: Number(p.hourlyRate),
      averageRating: p.averageRating ? Number(p.averageRating) : 0,
      totalReviews: p.totalReviews ?? 0,
      baseAddress: p.baseAddress,
      serviceRadiusKm: p.serviceRadiusKm ?? 20,
      // Pass through only the instructor's configured durations — fall back to
      // the platform default (D1: [60]) when unset so the UI and the server
      // validator agree on what an unconfigured instructor offers.
      allowedDurations: Array.isArray(p.allowedDurations)
        ? (p.allowedDurations as number[])
        : defaultDurations,
      distance: Math.round(distance * 10) / 10,
    };
  });

  // Sort by distance ascending; zero distance (no coords) goes last
  withDistance.sort((a, b) => {
    if (a.distance === 0 && b.distance === 0) return 0;
    if (a.distance === 0) return 1;
    if (b.distance === 0) return -1;
    return a.distance - b.distance;
  });

  return NextResponse.json({ providers: withDistance });
}
