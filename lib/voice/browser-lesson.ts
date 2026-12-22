import { NextRequest } from 'next/server'
import { GET as getSlots } from '@/app/api/availability/slots/route'
import { POST as createBulkBooking } from '@/app/api/public/bookings/bulk/route'
import { buildBulkBookingPayload, type BookingProposal } from '@/lib/voice/browser-workflows'
import { attachBrowserReceptionistIdentity } from '@/lib/voice/final-receptionist-authorization'

export async function readLessonSlots(
  req: NextRequest,
  providerId: string,
  date: string,
  lessonDurationMinutes = 60,
) {
  const url = new URL('/api/availability/slots', req.url)
  url.search = new URLSearchParams({
    providerId,
    date,
    lessonDurationMinutes: String(lessonDurationMinutes),
  }).toString()
  const response = await getSlots(new NextRequest(url))
  const body = await response.json()
  return response.ok
    ? { date, timezone: body.timezone, slots: body.slots }
    : { error: body.error || 'Availability is unavailable.' }
}

export async function bookLessons(
  req: NextRequest,
  providerId: string,
  id: string,
  proposal: BookingProposal,
  emailOwnershipToken?: string,
  receptionistIdentity?: { providerId: string; userId: string },
) {
  const headers = new Headers({
    'content-type': 'application/json',
    'idempotency-key': `browser-receptionist:${id}`,
  })
  const forwardedFor = req.headers.get('x-forwarded-for')
  if (forwardedFor) headers.set('x-forwarded-for', forwardedFor)

  const request = new NextRequest(new URL('/api/public/bookings/bulk', req.url), {
    method: 'POST',
    headers,
    body: JSON.stringify(buildBulkBookingPayload(providerId, proposal, emailOwnershipToken)),
  })
  if (receptionistIdentity) attachBrowserReceptionistIdentity(request, receptionistIdentity)
  return createBulkBooking(request)
}
