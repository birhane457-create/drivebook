import { PrismaClient, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getBookingSettingsAsync } from '@/lib/config/platform-settings'
import {
  localDateTimeToUTC,
  resolveTimezone,
  timezoneFromState,
  DEFAULT_TIMEZONE,
  getLocalDateKey,
  formatLocalTime,
} from '@/lib/utils/timezone'
import { parseWorkingHours } from '@/lib/services/availability'
import { geocodeAddress, calculateDistance } from '@/lib/utils/distance'
import { resolveLocationStatic } from '@/lib/services/resolve-location'
import { format } from 'date-fns'

/**
 * Single authoritative submission validator for provider booking settings.
 *
 * Policy register (docs/audit/BOOKING-VALIDATION-ROUTE-MATRIX.md):
 *   D1 — duration list: provider's configured allowedDurations, or the platform
 *        default [60] when unset. Enforced for STUDENT_ONLINE and PROVIDER.
 *   D2 — service area: unconfigured = not applicable; geocode failure = allow
 *        flagged; outside permitted area = reject.
 *   D3 — service-area grace: effective radius = configured radius +
 *        serviceAreaGraceKm (default 2 km). In grace: allowed + flagged.
 *        Beyond: rejected for students; for PROVIDER profile a warning is
 *        returned so the route writes a service-area-exception audit record.
 *   D4 — minimum advance: every scheduled slot, stricter of platform and
 *        instructor, STUDENT_ONLINE only. Provider-authored bookings are
 *        exempt (PB-SEC-02).
 *
 * Profiles (no blanket bypass — each names exactly which rules it skips):
 *   STUDENT_ONLINE — durations, working hours, min/max advance, availability
 *        exceptions, buffer/travel gap, service area (hard).
 *   PROVIDER — durations, working hours, availability exceptions, buffer gap;
 *        service area exempt (out-of-area returns a warning for audit);
 *        min-advance exempt (instructor arranges own last-minute lessons).
 *   OFFLINE — no scheduling validation: back-entry of lessons that already
 *        happened. Duration bounds remain the route's schema check.
 *   ADMIN — no validation: documented override, audited by the admin route.
 *
 * This validator is advisory: it runs BEFORE the creation transaction. The
 * transaction must still re-check slot conflicts inside itself (the
 * wallet-booking.ts pattern) — validation cannot substitute for that.
 */

export type ValidationProfile = 'STUDENT_ONLINE' | 'PROVIDER' | 'OFFLINE' | 'ADMIN'

export interface SlotInput {
  /** Lesson duration in minutes */
  durationMinutes: number
  /**
   * Either explicit instructor-local wall-clock values (date + time), or a UTC
   * instant (startUtc) which is converted to the instructor's local date/time
   * internally. Provide one form — never both.
   */
  date?: string
  time?: string
  startUtc?: Date | string
}

export interface ValidateSubmissionInput {
  providerId: string
  profile: ValidationProfile
  slots: SlotInput[]
  /** Pickup address as submitted; omitted/empty = service-area check skipped */
  pickupAddress?: string | null
  now?: Date
  /** Injected for tests */
  db?: PrismaClient
}

export type ValidationFailureCode =
  | 'DURATION_NOT_ALLOWED'
  | 'OUTSIDE_WORKING_HOURS'
  | 'SHORT_NOTICE'
  | 'TOO_FAR_IN_ADVANCE'
  | 'AVAILABILITY_EXCEPTION'
  | 'BUFFER_CONFLICT'
  | 'SERVICE_AREA_REJECTED'

export interface ValidationFailure {
  code: ValidationFailureCode
  message: string
  slot?: SlotInput
  [key: string]: unknown
}

export interface ValidationWarning {
  code:
    | 'SERVICE_AREA_GRACE'
    | 'SERVICE_AREA_EXCEPTION'
    | 'PICKUP_UNVALIDATED'
  message: string
  [key: string]: unknown
}

export interface ValidationSuccess {
  ok: true
  warnings: ValidationWarning[]
  /** Resolved durations the provider accepts (configured list or platform default) */
  effectiveDurations: number[]
  /** Instructor timezone used for all local-time conversion */
  timezone: string
  /** Stricter-of advance window (null when the profile exempts min-advance) */
  effectiveMinAdvanceHours: number | null
}

export type ValidationResult = ValidationSuccess | { ok: false; failure: ValidationFailure }

const PROVIDER_SELECT = {
  workingHours: true,
  allowedDurations: true,
  bookingBufferMinutes: true,
  enableTravelTime: true,
  travelTimeMinutes: true,
  timezone: true,
  state: true,
  minAdvanceHours: true,
  serviceRadiusKm: true,
  baseLatitude: true,
  baseLongitude: true,
  baseAddress: true,
} as const

type ProviderRecord = { [K in keyof typeof PROVIDER_SELECT]: any }

function resolveInstructorTimezone(p: ProviderRecord): string {
  if (p.timezone) {
    const tz = resolveTimezone(p.timezone)
    if (tz !== DEFAULT_TIMEZONE) return tz
  }
  return timezoneFromState(p.state ?? '')
}

/** Weekday for a local YYYY-MM-DD, computed at UTC midday so the result is
 *  server-timezone independent (BV-17: never use server-local format()). */
function weekdayForLocalDate(date: string): string {
  return format(new Date(`${date}T12:00:00.000Z`), 'EEEE').toLowerCase()
}

const ACTIVE_BOOKING_STATUSES = ['PENDING', 'PENDING_PAYMENT', 'CONFIRMED']

export async function validateBookingSubmission(
  input: ValidateSubmissionInput,
): Promise<ValidationResult> {
  const db = input.db ?? (prisma as unknown as PrismaClient)
  const now = input.now ?? new Date()

  // OFFLINE / ADMIN: documented exemptions — nothing to validate.
  if (input.profile === 'OFFLINE' || input.profile === 'ADMIN') {
    return { ok: true, warnings: [], effectiveDurations: [], timezone: DEFAULT_TIMEZONE, effectiveMinAdvanceHours: null }
  }

  const provider = (await db.provider.findUnique({
    where: { id: input.providerId },
    select: PROVIDER_SELECT,
  })) as ProviderRecord | null

  if (!provider) {
    return {
      ok: false,
      failure: { code: 'OUTSIDE_WORKING_HOURS', message: 'Instructor not found' },
    }
  }

  const settings = await getBookingSettingsAsync()
  const timezone = resolveInstructorTimezone(provider)

  // ── D1: duration membership ───────────────────────────────────────────────
  const configured = Array.isArray(provider.allowedDurations)
    ? (provider.allowedDurations as number[]).filter(d => typeof d === 'number' && d > 0)
    : []
  const effectiveDurations = configured.length > 0 ? configured : settings.defaultAllowedDurations

  // ── Normalise slots: local date/time or UTC instant → local + UTC ─────────
  const slotTimes = input.slots.map(slot => {
    let localDate: string
    let localTime: string
    let start: Date
    if (slot.startUtc !== undefined) {
      start = new Date(slot.startUtc)
      localDate = getLocalDateKey(start, timezone)
      localTime = formatLocalTime(start, timezone)
    } else {
      localDate = slot.date as string
      localTime = (slot.time as string).padStart(5, '0')
      start = localDateTimeToUTC(localDate, localTime, timezone)
    }
    return {
      slot: { date: localDate, time: localTime, durationMinutes: slot.durationMinutes },
      start,
      end: new Date(start.getTime() + slot.durationMinutes * 60 * 1000),
    }
  })

  // ── D1 enforcement ────────────────────────────────────────────────────────
  for (const { slot } of slotTimes) {
    if (!effectiveDurations.includes(slot.durationMinutes)) {
      const list = effectiveDurations.map(d => `${d} min`).join(', ')
      return {
        ok: false,
        failure: {
          code: 'DURATION_NOT_ALLOWED',
          message: `A ${slot.durationMinutes}-minute lesson is not offered by this instructor. Available durations: ${list}.`,
          slot,
          allowedDurations: effectiveDurations,
        },
      }
    }
  }

  // ── Working-hours containment (whole booking, incl. duration) ────────────
  const workingHours = parseWorkingHours(provider.workingHours, input.providerId)
  // Malformed working hours: treat as unavailable rather than silently passing.
  // The parse already logged the specific defect for the instructor to fix.
  for (const { slot, start, end } of slotTimes) {
    const dayWindows = (workingHours?.[weekdayForLocalDate(slot.date)] ?? []) as { start: string; end: string }[]
    const fits = dayWindows.some(w => {
      const wStart = localDateTimeToUTC(slot.date, w.start, timezone)
      const wEnd = localDateTimeToUTC(slot.date, w.end, timezone)
      return start >= wStart && end <= wEnd
    })
    if (!fits) {
      return {
        ok: false,
        failure: {
          code: 'OUTSIDE_WORKING_HOURS',
          message: `This instructor is not available on ${slot.date} at ${slot.time}. Please choose a time within their working hours.`,
          slot,
        },
      }
    }
  }

  // ── D4: min/max advance (STUDENT_ONLINE only, every slot) ────────────────
  let effectiveMinAdvanceHours: number | null = null
  if (input.profile === 'STUDENT_ONLINE') {
    effectiveMinAdvanceHours = Math.max(
      settings.minAdvanceHours,
      typeof provider.minAdvanceHours === 'number' ? provider.minAdvanceHours : 2,
    )
    for (const { slot, start } of slotTimes) {
      const hoursUntil = (start.getTime() - now.getTime()) / (60 * 60 * 1000)
      if (hoursUntil < effectiveMinAdvanceHours) {
        return {
          ok: false,
          failure: {
            code: 'SHORT_NOTICE',
            message: `This slot is too soon to book online. At least ${effectiveMinAdvanceHours} hour${effectiveMinAdvanceHours === 1 ? '' : 's'} notice is required. Please contact the instructor directly to arrange a last-minute lesson.`,
            slot,
            minAdvanceHours: effectiveMinAdvanceHours,
          },
        }
      }
      if (hoursUntil > settings.maxAdvanceDays * 24) {
        return {
          ok: false,
          failure: {
            code: 'TOO_FAR_IN_ADVANCE',
            message: `Bookings cannot be made more than ${settings.maxAdvanceDays} days in advance.`,
            slot,
            maxAdvanceDays: settings.maxAdvanceDays,
          },
        }
      }
    }
  }

  // ── Availability exceptions ───────────────────────────────────────────────
  if (slotTimes.length > 0) {
    const earliestLocal = slotTimes.reduce((min, s) => (s.slot.date < min ? s.slot.date : min), slotTimes[0].slot.date)
    const latestLocal = slotTimes.reduce((max, s) => (s.slot.date > max ? s.slot.date : max), slotTimes[0].slot.date)
    const rangeStart = localDateTimeToUTC(earliestLocal, '00:00', timezone)
    const rangeEnd = localDateTimeToUTC(latestLocal, '23:59', timezone)
    const exceptions = await db.availabilityException.findMany({
      where: { providerId: input.providerId, exceptionDate: { gte: rangeStart, lte: rangeEnd } },
      select: { exceptionDate: true, startTime: true, endTime: true },
    })
    for (const { slot, start, end } of slotTimes) {
      for (const ex of exceptions) {
        if (typeof ex.startTime !== 'string' || typeof ex.endTime !== 'string') continue
        const exStart = localDateTimeToUTC(slot.date, ex.startTime, timezone)
        const exEnd = localDateTimeToUTC(slot.date, ex.endTime, timezone)
        if (start < exEnd && end > exStart) {
          return {
            ok: false,
            failure: {
              code: 'AVAILABILITY_EXCEPTION',
              message: `This instructor is unavailable at ${slot.date} ${slot.time} (scheduled absence). Please choose another time.`,
              slot,
            },
          }
        }
      }
    }

    // ── Buffer / travel-time gap against existing bookings ──────────────────
    const bufferMinutes = provider.bookingBufferMinutes ?? 10
    const travelMinutes = provider.enableTravelTime ? (provider.travelTimeMinutes ?? 0) : 0
    const effectiveGapMinutes = Math.max(bufferMinutes, travelMinutes)
    const overlapStart = new Date(Math.min(...slotTimes.map(s => s.start.getTime())) - 24 * 60 * 60 * 1000)
    const overlapEnd = new Date(Math.max(...slotTimes.map(s => s.end.getTime())) + 24 * 60 * 60 * 1000)
    const bookings = await db.booking.findMany({
      where: {
        providerId: input.providerId,
        status: { in: ACTIVE_BOOKING_STATUSES },
        startTime: { gte: overlapStart, lte: overlapEnd },
      },
      select: { startTime: true, endTime: true },
    })
    for (const { slot, start, end } of slotTimes) {
      const conflict = bookings.some(b => {
        if (!b.startTime || !b.endTime) return false
        const bufferedEnd = new Date(new Date(b.endTime as unknown as string).getTime() + effectiveGapMinutes * 60 * 1000)
        return start < bufferedEnd && end > new Date(b.startTime as unknown as string)
      })
      if (conflict) {
        return {
          ok: false,
          failure: {
            code: 'BUFFER_CONFLICT',
            message: `This time slot is no longer available. ${slot.date} ${slot.time} overlaps another booking (including the instructor's turnaround buffer).`,
            slot,
          },
        }
      }
    }
  }

  // ── D2/D3: service area ──────────────────────────────────────────────────
  const warnings: ValidationWarning[] = []
  const pickup = input.pickupAddress?.trim()

  // For public (STUDENT_ONLINE) bookings: if the provider has a configured
  // service radius, a pickup address is required. Without it we cannot
  // establish whether the instructor serves the student's location.
  // D2 (no radius configured) → provider is treated as unrestricted for
  // booking purposes, but won't appear in discovery without a base address
  // (enforced in app/api/public/instructors/route.ts).
  // Provider-initiated bookings (PROVIDER, ADMIN) are exempt from this gate.
  if (
    !pickup &&
    provider.serviceRadiusKm &&
    input.profile === 'STUDENT_ONLINE'
  ) {
    return {
      ok: false,
      failure: {
        code: 'SERVICE_AREA_REJECTED',
        message: 'A pickup address is required to confirm this instructor covers your location.',
      },
    }
  }

  if (pickup && provider.serviceRadiusKm) {
    let baseLat = provider.baseLatitude
    let baseLng = provider.baseLongitude
    if (baseLat == null || baseLng == null) {
      if (!provider.baseAddress) {
        // No base to measure from — not applicable (D2)
        baseLat = null
      } else {
        const baseCoords = await geocodeAddress(provider.baseAddress)
        if (baseCoords) { baseLat = baseCoords.lat; baseLng = baseCoords.lng }
      }
    }
    if (baseLat != null && baseLng != null) {
      const staticPickup = resolveLocationStatic(pickup)
      const pickupCoords = staticPickup
        ? { lat: staticPickup.lat, lng: staticPickup.lng }
        : await geocodeAddress(pickup)
      if (!pickupCoords) {
        // D2: geocoding fails — allow, flag for the instructor to confirm
        warnings.push({
          code: 'PICKUP_UNVALIDATED',
          message: 'Pickup location could not be verified. The instructor will confirm the address.',
        })
      } else {
        const distanceKm = calculateDistance(baseLat, baseLng, pickupCoords.lat, pickupCoords.lng)
        const effectiveRadius = provider.serviceRadiusKm + settings.serviceAreaGraceKm
        const rounded = Math.round(distanceKm * 10) / 10
        if (distanceKm > effectiveRadius) {
          if (input.profile === 'PROVIDER') {
            // D3 exception path: instructor-authored booking, explicit + auditable
            warnings.push({
              code: 'SERVICE_AREA_EXCEPTION',
              message: `Pickup is ${rounded} km away — outside this instructor's service area (${provider.serviceRadiusKm} km + ${settings.serviceAreaGraceKm} km grace). Instructor-authored booking acts as the approved exception; the route must record this in the audit log.`,
              distanceKm: rounded,
              radiusKm: provider.serviceRadiusKm,
            })
          } else {
            return {
              ok: false,
              failure: {
                code: 'SERVICE_AREA_REJECTED',
                message: `The pickup location is about ${rounded} km away — outside this instructor's service area (up to ${effectiveRadius} km). Please choose a closer pickup address or contact the instructor to arrange an exception.`,
                distanceKm: rounded,
                radiusKm: provider.serviceRadiusKm,
                effectiveRadiusKm: effectiveRadius,
              },
            }
          }
        } else if (distanceKm > provider.serviceRadiusKm) {
          // Within the grace band — allowed, flagged (D3)
          warnings.push({
            code: 'SERVICE_AREA_GRACE',
            message: `Pickup is ${rounded} km away — just outside the configured ${provider.serviceRadiusKm} km service radius but within the ${settings.serviceAreaGraceKm} km grace. Allowed; the instructor is notified.`,
            distanceKm: rounded,
            radiusKm: provider.serviceRadiusKm,
          })
        }
      }
    }
  }

  return { ok: true, warnings, effectiveDurations, timezone, effectiveMinAdvanceHours }
}
