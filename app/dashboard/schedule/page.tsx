'use client';
import { DashboardPageLayout } from '@/components/ui'

/**
 * /dashboard/schedule
 *
 * Instructor scheduling workspace — Sprints 2 + 3 complete.
 * Three views over the same booking data:
 *   Today   — today's lessons as a timeline (reuses TodayWorkspace component)
 *   Week    — 7-column time grid with booking blocks, current time indicator
 *   Agenda  — chronological date-grouped list with range + status + search filters
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import React from 'react';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import {
  ChevronLeft, ChevronRight, CalendarDays, List, Clock,
  Plus, Search, X,
} from 'lucide-react';
import { getStatusConfig } from '@/lib/config/booking-status';
import TodayWorkspace, { type TodayBooking } from '@/components/instructor/TodayWorkspace';
import { formatLocalDate, formatLocalTime, DEFAULT_TIMEZONE } from '@/lib/utils/timezone';
import { useBusinessConfig } from '@/hooks/useBusinessConfig';

// ── Types ──────────────────────────────────────────────────────────────────────

interface ScheduleBooking {
  id:            string;
  startTime:     string;
  endTime:       string | null;
  duration:      number | null;
  status:        string;
  customerName:    string | null;
  customerPhone:   string | null;
  pickupAddress: string | null;
  price:         number;
}

type ViewMode    = 'today' | 'week' | 'agenda';
type AgendaRange = 'today' | 'week' | 'month' | 'past';

// Buffer settings fetched from /api/instructor/settings
interface WorkingSlot { start: string; end: string }
interface BufferSettings {
  bookingBufferMinutes: number;
  enableTravelTime: boolean;
  travelTimeMinutes: number;
  timezone: string;
  // keyed by day name: monday, tuesday, …, sunday
  workingHours: Record<string, WorkingSlot[]> | null;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

// Convert a UTC date to the instructor's local wall-clock time as a Date object.
// The returned Date has UTC fields equal to local wall-clock values
// (e.g. for Sydney UTC+10, a 1am UTC input returns a Date whose .getUTCHours() === 11).
// This approach avoids toLocaleString() parsing which is unreliable on Windows.
function toLocal(dt: Date | string, tz: string): Date {
  const d = typeof dt === 'string' ? new Date(dt) : dt;
  // Get the local time components for the given timezone
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(d)
      .filter(p => p.type !== 'literal')
      .map(p => [p.type, p.value])
  );
  // Build a UTC date whose UTC getters return the local time values
  return new Date(Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    parts.hour === '24' ? 0 : Number(parts.hour),
    Number(parts.minute), Number(parts.second)
  ));
}

function formatTime(dt: Date | string, tz: string): string {
  return formatLocalTime(dt as any, tz, { hour: '2-digit', minute: '2-digit', hour12: true } as any);
}

function formatDay(dt: Date, tz: string): string {
  return formatLocalDate(dt as any, tz, { weekday: 'short', day: 'numeric', month: 'short' } as any);
}

function formatDateLabel(dt: Date, tz: string): string {
  return formatLocalDate(dt as any, tz, { weekday: 'long', day: 'numeric', month: 'long' } as any);
}

function addDays(d: Date, n: number): Date {
  // Use UTC to avoid DST drift — add n×86400 seconds
  return new Date(d.getTime() + n * 24 * 60 * 60 * 1000);
}

function isSameLocalDay(a: Date | string, b: Date, tz: string): boolean {
  const pa = toLocal(a, tz), pb = toLocal(b, tz);
  return pa.getUTCFullYear() === pb.getUTCFullYear()
    && pa.getUTCMonth()     === pb.getUTCMonth()
    && pa.getUTCDate()      === pb.getUTCDate();
}

function extractSuburb(address: string | null): string | null {
  if (!address) return null;
  const m = address.match(/,\s*([A-Za-z][A-Za-z\s'-]+?)\s+(?:WA|NSW|VIC|QLD|SA|TAS|NT|ACT)\s+\d{4}/i);
  if (m) return m[1].trim();
  const parts = address.split(',');
  if (parts.length >= 2) return parts[parts.length - 1].trim();
  return null;
}

function matchesSearch(b: ScheduleBooking, q: string): boolean {
  if (!q) return true;
  const lq = q.toLowerCase();
  return (
    ((b as any).customerName ?? '').toLowerCase().includes(lq) ||
    ((b as any).customerPhone ?? '').replace(/\s/g, '').includes(q.replace(/\s/g, '')) ||
    ((b as any).pickupAddress ?? '').toLowerCase().includes(lq) ||
    b.id.toLowerCase().includes(lq)
  );
}

// ── Working-hours helpers ──────────────────────────────────────────────────────

const DAY_NAMES = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];

/** Parse "HH:MM" → decimal hours (e.g. "08:30" → 8.5) */
function parseHourMinute(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h + (m ?? 0) / 60;
}

/**
 * Derive the visible hour range for the week grid.
 *
 * Rules (in priority order):
 * 1. Always show every confirmed booking in the week — even if it falls
 *    outside working hours. An instructor who reduces hours must still
 *    see bookings they already accepted.
 * 2. If working hours are configured, include them (they define the
 *    "normal" band that gets shading applied).
 * 3. Apply ±30min padding around the combined range, snap to the hour.
 * 4. Fall back to 6am–9pm if neither bookings nor working hours give a range.
 */
function deriveGridBounds(
  workingHours: Record<string, WorkingSlot[]> | null,
  weekDays: Date[],
  weekBookings: ScheduleBooking[],
  tz: string,
): [number, number] {
  let earliest = 24;
  let latest   = 0;
  let found    = false;

  // 1. Working hours contribution
  if (workingHours) {
    weekDays.forEach(day => {
      const local   = toLocal(day, tz);
      const dayName = DAY_NAMES[local.getUTCDay()];
      const slots   = workingHours[dayName];
      if (!slots || slots.length === 0) return;
      slots.forEach(slot => {
        earliest = Math.min(earliest, parseHourMinute(slot.start));
        latest   = Math.max(latest,   parseHourMinute(slot.end));
        found    = true;
      });
    });
  }

  // 2. Booking times — always wins if outside working hours
  weekBookings.forEach(b => {
    const startLocal = toLocal(b.startTime, tz);
    const startH     = startLocal.getUTCHours() + startLocal.getUTCMinutes() / 60;
    earliest = Math.min(earliest, startH);
    latest   = Math.max(latest,   startH);

    // Also include the end time
    if (b.endTime) {
      const endLocal = toLocal(b.endTime, tz);
      const endH     = endLocal.getUTCHours() + endLocal.getUTCMinutes() / 60;
      latest = Math.max(latest, endH);
    } else if (b.duration) {
      // Estimate end from duration in minutes
      latest = Math.max(latest, startH + b.duration / 60);
    }
    found = true;
  });

  if (!found) return [6, 21];

  // 3. ±30min padding, snap to nearest hour, clamp 0–24
  const start = Math.max(0,  Math.floor(earliest - 0.5));
  const end   = Math.min(24, Math.ceil(latest   + 0.5));
  return [start, end];
}

/**
 * Returns the working slots for a given day, or null if the day has no config.
 * Used to render "out-of-hours" shading in the week grid.
 */
function getSlotsForDay(
  workingHours: Record<string, WorkingSlot[]> | null,
  day: Date,
  tz: string,
): WorkingSlot[] | null {
  if (!workingHours) return null;
  const local   = toLocal(day, tz);
  const dayName = DAY_NAMES[local.getUTCDay()];
  return workingHours[dayName] ?? null;
}

// ── Status colour map for week-view blocks ────────────────────────────────────
// Returns Tailwind classes for bg + border + text based on booking status.
// These are intentionally opaque enough to read but transparent enough not to
// block the grid lines showing through.
function blockColour(status: string): { bg: string; border: string; text: string; badge: string } {
  switch (status) {
    case 'CONFIRMED':
      return {
        bg:     'bg-emerald-500/20 hover:bg-emerald-500/30',
        border: 'border-l-emerald-500',
        text:   'text-emerald-100',
        badge:  'bg-emerald-500/30 text-emerald-200',
      };
    case 'COMPLETED':
      return {
        bg:     'bg-emerald-900/30 hover:bg-emerald-900/40',
        border: 'border-l-emerald-700',
        text:   'text-emerald-300/80',
        badge:  'bg-emerald-900/40 text-emerald-400',
      };
    case 'PENDING':
    case 'PENDING_PAYMENT':
      return {
        bg:     'bg-amber-500/20 hover:bg-amber-500/30',
        border: 'border-l-amber-500',
        text:   'text-amber-100',
        badge:  'bg-amber-500/30 text-amber-200',
      };
    case 'CANCELLED':
      return {
        bg:     'bg-secondary/40 hover:bg-secondary/60 opacity-50',
        border: 'border-l-muted-foreground/30',
        text:   'text-muted-foreground',
        badge:  'bg-secondary/50 text-muted-foreground',
      };
    case 'NO_SHOW':
      return {
        bg:     'bg-rose-900/20 hover:bg-rose-900/30 opacity-70',
        border: 'border-l-rose-700',
        text:   'text-rose-300',
        badge:  'bg-rose-900/30 text-rose-300',
      };
    default:
      return {
        bg:     'bg-secondary/50 hover:bg-secondary/70',
        border: 'border-l-primary/60',
        text:   'text-foreground',
        badge:  'bg-primary/20 text-primary',
      };
  }
}

// ── Booking card ───────────────────────────────────────────────────────────────

function BookingCard({ booking, compact = false, tz = DEFAULT_TIMEZONE }: { booking: ScheduleBooking; compact?: boolean; tz?: string }) {
  const { customer } = useBusinessConfig()
  const cfg    = getStatusConfig(booking.status);
  const colour = blockColour(booking.status);
  const suburb = extractSuburb(booking.pickupAddress);
  return (
    <Link
      href={`/dashboard/bookings/${booking.id}`}
      className={`block rounded border-l-4 ${colour.border} ${colour.bg} transition-colors no-underline overflow-hidden`}
    >
      <div className={`px-2 ${compact ? 'py-1' : 'py-2'}`}>
        <p className={`font-semibold truncate leading-tight ${colour.text} ${compact ? 'text-[10px]' : 'text-xs'}`}>
          {booking.customerName ?? customer}
        </p>
        {!compact && (
          <p className="text-[10px] text-muted-foreground mt-0.5 truncate">
            {formatTime(booking.startTime, tz)}
            {booking.endTime ? ` – ${formatTime(booking.endTime, tz)}` : ''}
            {suburb ? ` · ${suburb}` : ''}
          </p>
        )}
        <span className={`inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-[9px] font-semibold mt-0.5 ${colour.badge}`}>
          {cfg.label}
        </span>
      </div>
    </Link>
  );
}

// ── Week view ──────────────────────────────────────────────────────────────────

const HOUR_HEIGHT = 64; // px per hour — constant; grid height scales with derived bounds

function WeekView({ bookings, weekStart, search, statusFilter, bufferSettings }: {
  bookings: ScheduleBooking[];
  weekStart: Date;
  search: string;
  statusFilter: string;
  bufferSettings: BufferSettings;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [nowPct, setNowPct] = useState<number | null>(null);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const effectiveBufferMins = bufferSettings.enableTravelTime
    ? Math.max(bufferSettings.bookingBufferMinutes, bufferSettings.travelTimeMinutes)
    : bufferSettings.bookingBufferMinutes;
  const tz = bufferSettings.timezone ?? DEFAULT_TIMEZONE;

  // Derive the visible hour range from actual working hours AND booked times.
  // Bookings outside working hours always expand the grid — the instructor
  // must be able to see every confirmed booking regardless of current hours config.
  const weekBookings = bookings.filter((b: any) =>
    weekDays.some(day => isSameLocalDay(b.startTime, day, tz))
  );
  const [gridStart, gridEnd] = deriveGridBounds(bufferSettings.workingHours, weekDays, weekBookings, tz);
  const visibleHours = gridEnd - gridStart;

  useEffect(() => {
    function update() {
      const p = toLocal(new Date(), tz);
      const h = p.getUTCHours() + p.getUTCMinutes() / 60;
      setNowPct(h >= gridStart && h <= gridEnd
        ? ((h - gridStart) / visibleHours) * 100
        : null);
    }
    update();
    const t = setInterval(update, 60_000);
    return () => clearInterval(t);
  }, [tz, gridStart, gridEnd, visibleHours]);

  useEffect(() => {
    if (!scrollRef.current) return;
    const p = toLocal(new Date(), tz);
    const h = p.getUTCHours() + p.getUTCMinutes() / 60;
    scrollRef.current.scrollTop = Math.max(
      0, ((h - gridStart) / visibleHours) * (visibleHours * HOUR_HEIGHT) - 80
    );
  }, [gridStart, visibleHours]);

  function bookingStyle(b: ScheduleBooking) {
    const p = toLocal(b.startTime, tz);
    const startH  = p.getUTCHours() + p.getUTCMinutes() / 60;
    const durMins = b.duration ?? 60;
    const durH    = durMins / 60;
    const topPct    = ((startH - gridStart) / visibleHours) * 100;
    const heightPct = (durH / visibleHours) * 100;
    return {
      top:    `${topPct}%`,
      height: `max(20px, ${heightPct}%)`,
    };
  }

  function bufferStyle(b: ScheduleBooking) {
    if (effectiveBufferMins <= 0) return null;
    const durMins = b.duration ?? 60;
    const end = b.endTime
      ? toLocal(b.endTime, tz)
      : toLocal(new Date(new Date(b.startTime).getTime() + durMins * 60_000), tz);
    const endH = end.getUTCHours() + end.getUTCMinutes() / 60;
    if (endH >= gridEnd) return null;
    return {
      top:    `${((endH - gridStart) / visibleHours) * 100}%`,
      height: `${((effectiveBufferMins / 60) / visibleHours) * 100}%`,
    };
  }

  /**
   * Compute out-of-hours shading regions for a day column.
   * Returns an array of { topPct, heightPct } stripes to render as dimmed overlays.
   * Any hour in the grid that is NOT covered by a working slot gets shaded.
   */
  function offHoursStripes(day: Date): Array<{ topPct: number; heightPct: number }> {
    const slots = getSlotsForDay(bufferSettings.workingHours, day, tz);
    // No config → no shading (don't penalise instructors who haven't set hours)
    if (!slots || slots.length === 0) return [];

    // Build a list of [start, end] working ranges, clamped to grid
    const ranges = slots
      .map(s => [
        Math.max(parseHourMinute(s.start), gridStart),
        Math.min(parseHourMinute(s.end),   gridEnd),
      ] as [number, number])
      .filter(([s, e]) => e > s)
      .sort((a, b) => a[0] - b[0]);

    if (ranges.length === 0) {
      // Whole day is out of hours
      return [{ topPct: 0, heightPct: 100 }];
    }

    const stripes: Array<{ topPct: number; heightPct: number }> = [];
    let cursor = gridStart;

    for (const [wStart, wEnd] of ranges) {
      if (wStart > cursor) {
        // Gap before this working block
        stripes.push({
          topPct:    ((cursor  - gridStart) / visibleHours) * 100,
          heightPct: ((wStart - cursor)  / visibleHours) * 100,
        });
      }
      cursor = Math.max(cursor, wEnd);
    }

    if (cursor < gridEnd) {
      stripes.push({
        topPct:    ((cursor  - gridStart) / visibleHours) * 100,
        heightPct: ((gridEnd - cursor)   / visibleHours) * 100,
      });
    }

    return stripes;
  }

  const filtered = bookings
    .filter((b: any) => matchesSearch(b, search))
    .filter((b: any) => !statusFilter || b.status === statusFilter);

  const today = new Date();

  return (
    <div className="rounded-2xl border border-border bg-card/60 overflow-hidden">
      {/* Day header row */}
      <div className="flex border-b border-border">
        <div className="w-12 shrink-0" />
        {weekDays.map((day, i) => {
          const isToday = isSameLocalDay(today, day, tz);
          const slots   = getSlotsForDay(bufferSettings.workingHours, day, tz);
          const isOff   = slots !== null && slots.length === 0;
          return (
            <div key={i} className={`flex-1 px-1 py-2 text-center text-xs font-medium border-l border-white/5 ${
              isToday ? 'bg-sky-950/30 text-primary' :
              isOff   ? 'text-muted-foreground/30'   :
                        'text-muted-foreground'
            }`}>
              {formatDay(day, tz)}
              {isOff && <span className="block text-[9px] text-muted-foreground/30 mt-0.5">off</span>}
            </div>
          );
        })}
      </div>

      {/* Scrollable grid */}
      <div ref={scrollRef} className="overflow-y-auto" style={{ maxHeight: '70vh' }}>
        <div className="relative flex" style={{ height: `${visibleHours * HOUR_HEIGHT}px` }}>

          {/* Hour labels */}
          <div className="w-12 shrink-0 border-r border-white/5">
            {Array.from({ length: visibleHours }, (_, i) => {
              const h = gridStart + i;
              return (
                <div
                  key={h}
                  className="flex items-start justify-end pr-2 text-[10px] text-muted-foreground select-none"
                  style={{ height: `${HOUR_HEIGHT}px` }}
                >
                  {h === 12 ? '12pm' : h < 12 ? `${h}am` : `${h - 12}pm`}
                </div>
              );
            })}
          </div>

          {/* Day columns */}
          {weekDays.map((day, di) => {
            const isToday     = isSameLocalDay(today, day, tz);
            const dayBookings = filtered.filter((b: any) => isSameLocalDay(b.startTime, day, tz));
            const offStripes  = offHoursStripes(day);

            return (
              <div
                key={di}
                className={`relative flex-1 border-l border-white/5 ${isToday ? 'bg-sky-950/10' : ''}`}
              >
                {/* Hour grid lines */}
                {Array.from({ length: visibleHours }, (_, i) => (
                  <div
                    key={i}
                    className="absolute w-full border-t border-white/5"
                    style={{ top: `${(i / visibleHours) * 100}%` }}
                  />
                ))}

                {/* Out-of-hours shading — behind everything */}
                {offStripes.map((s, si) => (
                  <div
                    key={`off-${si}`}
                    className="absolute left-0 right-0 z-0 pointer-events-none bg-black/20"
                    style={{ top: `${s.topPct}%`, height: `${s.heightPct}%` }}
                  />
                ))}

                {/* Current-time indicator */}
                {isToday && nowPct !== null && (
                  <div
                    className="absolute left-0 right-0 z-10 pointer-events-none"
                    style={{ top: `${nowPct}%` }}
                  >
                    <div className="relative flex items-center">
                      <div className="w-2 h-2 rounded-full bg-red-400 shrink-0 -ml-1 z-10" />
                      <div className="h-px flex-1 bg-red-400/70" />
                    </div>
                  </div>
                )}

                {/* Booking blocks */}
                {dayBookings.map((b: any) => (
                  <React.Fragment key={b.id}>
                    <div
                      className="absolute left-0.5 right-0.5 z-20 overflow-hidden"
                      style={bookingStyle(b)}
                    >
                      <BookingCard booking={b} compact tz={tz} />
                    </div>
                    {bufferStyle(b) && (
                      <div
                        className="absolute left-0.5 right-0.5 z-10 rounded-b border border-dashed border-amber-500/30 bg-amber-500/8 pointer-events-none"
                        style={bufferStyle(b)!}
                        title={`${effectiveBufferMins}min buffer`}
                      >
                        <span className="text-[9px] text-amber-400/60 px-1 leading-none select-none">
                          {effectiveBufferMins}m buffer
                        </span>
                      </div>
                    )}
                  </React.Fragment>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Agenda view ────────────────────────────────────────────────────────────────

function AgendaView({ bookings, range, search, statusFilter, tz = DEFAULT_TIMEZONE }: {
  bookings: ScheduleBooking[];
  range: AgendaRange;
  search: string;
  statusFilter: string;
  tz?: string;
}) {
  const today = new Date();
  const days: Date[] = [];

  if (range === 'past') {
    for (let i = 30; i >= 1; i--) days.push(addDays(today, -i));
  } else if (range === 'today') {
    days.push(today);
  } else if (range === 'week') {
    for (let i = 0; i < 7; i++) days.push(addDays(today, i));
  } else {
    // 'month' — next 30 days
    for (let i = 0; i < 30; i++) days.push(addDays(today, i));
  }

  const filtered = bookings
    .filter((b: any) => matchesSearch(b, search))
    .filter((b: any) => !statusFilter || b.status === statusFilter);

  const groups = days.map(day => ({
    day,
    bookings: filtered
      .filter((b: any) => isSameLocalDay(b.startTime, day, tz))
      .sort((a: any, b: any) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()),
  })).filter(g => g.bookings.length > 0);

  const totalShown = groups.reduce((s: any, g: any) => s + g.bookings.length, 0);

  if (groups.length === 0) {
    return (
      <div className="rounded-2xl border border-border bg-card/60 px-6 py-16 text-center">
        {search || statusFilter ? (
          <>
            <p className="text-foreground font-medium mb-1">No lessons match your filters.</p>
            <p className="text-sm text-muted-foreground/60 mb-4">Try clearing the search or changing the status filter.</p>
          </>
        ) : range === 'past' ? (
          <>
            <p className="text-foreground font-medium mb-1">No completed lessons in the past 30 days.</p>
            <p className="text-sm text-muted-foreground/60 mb-4">Your lesson history will appear here once you have completed bookings.</p>
          </>
        ) : range === 'today' ? (
          <>
            <p className="text-foreground font-medium mb-1">Nothing scheduled today.</p>
            <p className="text-sm text-muted-foreground/60 mb-4">Enjoy the day off — or fill it with a new booking.</p>
          </>
        ) : range === 'week' ? (
          <>
            <p className="text-foreground font-medium mb-1">No lessons this week.</p>
            <p className="text-sm text-muted-foreground/60 mb-4">A quiet week — or a good time to plan ahead.</p>
          </>
        ) : (
          <>
            <p className="text-foreground font-medium mb-1">No lessons scheduled this month.</p>
            <p className="text-sm text-muted-foreground/60 mb-4">Create a booking to fill your schedule.</p>
          </>
        )}
        {!search && !statusFilter && (
          <Link
            href="/dashboard/bookings/new"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-primary hover:bg-sky-500 text-foreground text-sm font-semibold transition-colors no-underline"
          >
            + New Booking
          </Link>
        )}
      </div>
    );
  }

  return (
    <div>
      <p className="text-xs text-muted-foreground/60 mb-4">
        {totalShown} lesson{totalShown !== 1 ? 's' : ''}
        {search ? ` matching "${search}"` : ''}
        {statusFilter ? ` · ${getStatusConfig(statusFilter as any).label}` : ''}
      </p>
      <div className="space-y-6">
        {groups.map(({ day, bookings: dayBookings }) => {
          const isToday = isSameLocalDay(today, day, tz);
          return (
            <div key={day.toISOString()}>
              <div className="flex items-center gap-3 mb-2">
                <div className={`h-px flex-1 ${isToday ? 'bg-sky-500/30' : 'bg-secondary'}`} />
                <span className={`text-xs font-semibold uppercase tracking-widest ${
                  isToday ? 'text-primary' : 'text-muted-foreground/60'
                }`}>
                  {isToday ? 'Today' : formatDateLabel(day, tz)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {dayBookings.length} lesson{dayBookings.length !== 1 ? 's' : ''}
                </span>
                <div className={`h-px flex-1 ${isToday ? 'bg-sky-500/30' : 'bg-secondary'}`} />
              </div>
              <div className="space-y-2">
                {dayBookings.map((b: any) => <BookingCard key={b.id} booking={b} tz={tz} />)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function SchedulePage() {
  const { customer, customerLowercase } = useBusinessConfig()
  const { data: session }               = useSession();
  const [view, setView]                 = useState<ViewMode>('today');
  const [agendaRange, setAgendaRange]   = useState<AgendaRange>('week');
  const [weekStart, setWeekStart]       = useState<Date>(() => {
    // Default to the Monday of the current week (UTC-safe — timezone not yet loaded)
    const now = new Date();
    const dayOfWeek = now.getUTCDay();
    const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysSinceMonday));
    return monday;
  });
  const [bookings, setBookings]         = useState<ScheduleBooking[]>([]);
  const [loading, setLoading]           = useState(true);
  const [error, setError]               = useState<string | null>(null);
  const [search, setSearch]             = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [bufferSettings, setBufferSettings] = useState<BufferSettings>({
    bookingBufferMinutes: 10,
    timezone: DEFAULT_TIMEZONE,
    enableTravelTime: false,
    travelTimeMinutes: 0,
    workingHours: null,
  });

  const fetchBookings = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [bookingsRes, settingsRes] = await Promise.all([
        fetch(`/api/bookings?from=${addDays(new Date(), -60).toISOString()}&to=${addDays(new Date(), 60).toISOString()}&status=CONFIRMED,COMPLETED,PENDING,PENDING_PAYMENT,NO_SHOW,CANCELLED&limit=400`),
        fetch('/api/instructor/settings'),
      ]);
      if (!bookingsRes.ok) throw new Error(`HTTP ${bookingsRes.status}`);
      const data = await bookingsRes.json();
      setBookings(Array.isArray(data) ? data : ((data as any).bookings ?? []));
      if (settingsRes.ok) {
        const s = await settingsRes.json();
        setBufferSettings({
          bookingBufferMinutes: s.bookingBufferMinutes ?? 10,
          enableTravelTime:     s.enableTravelTime     ?? false,
          travelTimeMinutes:    s.travelTimeMinutes     ?? 0,
          timezone:             s.timezone              ?? DEFAULT_TIMEZONE,
          workingHours:         s.workingHours          ?? null,
        });
      }
    } catch (e: any) {
      setError(e.message ?? 'Failed to load bookings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchBookings(); }, [fetchBookings]);

  const prevWeek = () => setWeekStart(d => addDays(d, -7));
  const nextWeek = () => setWeekStart(d => addDays(d, 7));
  const goToday  = () => {
    const tz = bufferSettings.timezone;
    const p = toLocal(new Date(), tz);
    const dayOfWeek = p.getUTCDay();
    const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(p.getTime() - daysSinceMonday * 24 * 60 * 60 * 1000);
    monday.setUTCHours(0, 0, 0, 0);
    // Convert from tz-shifted back to UTC: subtract the local offset
    const offsetMs = toLocal(new Date(0), tz).getTime(); // offset from epoch
    setWeekStart(new Date(monday.getTime() - offsetMs));
  };

  const tz = bufferSettings.timezone;
  const weekEnd   = addDays(weekStart, 6);
  const weekLabel = `${formatLocalDate(weekStart, tz, { day: 'numeric', month: 'short' } as any)} – ${formatLocalDate(weekEnd, tz, { day: 'numeric', month: 'short' } as any)}`;

  const todayForWorkspace: TodayBooking[] = bookings
    .filter((b: any) => isSameLocalDay(b.startTime, new Date(), tz))
    .map((b: any) => ({ ...b, endTime: b.endTime ?? null }));

  const instructorName = (session?.user as any)?.name ?? '';
  const presentStatuses = Array.from(new Set(bookings.map((b: any) => b.status)));
  const hasActiveFilters = !!(search || statusFilter);

  return (
    <div className="max-w-7xl mx-auto">

      {/* Page header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Schedule</h1>
          <p className="text-sm text-muted-foreground mt-0.5">Your lessons workspace</p>
        </div>
        <div className="flex items-center gap-2">
          {/* View switcher */}
          <div className="flex items-center gap-1 bg-card/80 border border-border rounded-xl p-1">
            {([
              { key: 'today',  label: 'Today',  icon: Clock },
              { key: 'week',   label: 'Week',   icon: CalendarDays },
              { key: 'agenda', label: 'Agenda', icon: List },
            ] as { key: ViewMode; label: string; icon: any }[]).map(({ key, label, icon: Icon }) => (
              <button key={key} onClick={() => setView(key)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  view === key ? 'bg-primary text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {label}
              </button>
            ))}
          </div>
          {/* New booking CTA */}
          <Link
            href="/dashboard/bookings/new"
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-semibold bg-primary hover:bg-sky-500 text-foreground transition-colors no-underline"
          >
            <Plus className="w-4 h-4" />
            New
          </Link>
        </div>
      </div>

      {/* Search + status filter — shown for Week and Agenda */}
      {(view === 'week' || view === 'agenda') && (
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground/60" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={`Search ${customerLowercase}, phone, location…`}
              className="w-full bg-card/80 border border-border rounded-xl pl-8 pr-8 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary/50"
            />
            {search && (
              <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground/60 hover:text-foreground">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="bg-card/80 border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
          >
            <option value="">All statuses</option>
            {presentStatuses.map(s => (
              <option key={s} value={s}>{getStatusConfig(s as any).label}</option>
            ))}
          </select>
          {hasActiveFilters && (
            <button
              onClick={() => { setSearch(''); setStatusFilter(''); }}
              className="text-xs text-muted-foreground/60 hover:text-foreground transition-colors"
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      {/* Week navigation */}
      {view === 'week' && (
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <button onClick={prevWeek} className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/50 transition-colors">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-sm font-medium text-foreground min-w-[140px] text-center">{weekLabel}</span>
            <button onClick={nextWeek} className="p-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary/50 transition-colors">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <button onClick={goToday} className="px-3 py-1.5 rounded-lg text-xs font-medium border border-border text-foreground hover:text-foreground hover:bg-secondary/50 transition-colors">
            Today
          </button>
        </div>
      )}

      {/* Agenda range filter */}
      {view === 'agenda' && (
        <div className="flex items-center gap-1 mb-4 bg-card/60 border border-border rounded-xl p-1 w-fit">
          {([
            { key: 'today', label: 'Today' },
            { key: 'week',  label: 'This Week' },
            { key: 'month', label: 'This Month' },
            { key: 'past',  label: 'Past 30 Days' },
          ] as { key: AgendaRange; label: string }[]).map(({ key, label }) => (
            <button key={key} onClick={() => setAgendaRange(key)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                agendaRange === key ? 'bg-primary text-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-secondary/50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {/* Loading skeleton */}
      {loading && (
        <div className="space-y-4 animate-pulse">
          {/* Summary cards skeleton — matches TodayWorkspace grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[...Array(4)].map((_, i) => (
              <div key={i} className="rounded-2xl border border-border bg-card/80 px-4 py-3 h-20">
                <div className="h-2.5 bg-secondary/70 rounded w-16 mb-3" />
                <div className="h-6 bg-secondary/70 rounded w-10" />
              </div>
            ))}
          </div>
          {/* Timeline skeleton */}
          <div className="rounded-2xl border border-border bg-card/80 overflow-hidden">
            <div className="px-5 py-4 border-b border-border">
              <div className="h-3.5 bg-secondary/70 rounded w-32" />
            </div>
            {[...Array(3)].map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-5 py-4 border-b border-white/5 last:border-0">
                <div className="w-14 h-4 bg-secondary/70 rounded shrink-0" />
                <div className="w-0.5 self-stretch bg-secondary/70 rounded my-2" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 bg-secondary/70 rounded w-36" />
                  <div className="h-3 bg-secondary rounded w-24" />
                </div>
                <div className="h-5 w-20 bg-secondary/70 rounded-full shrink-0" />
              </div>
            ))}
          </div>
        </div>
      )}
      {!loading && error && (
        <div className="rounded-2xl border border-rose-800/50 bg-rose-950/20 px-6 py-8 text-center text-rose-300 text-sm">
          {error}
        </div>
      )}

      {/* Views */}
      {!loading && !error && (
        <>
          {view === 'today' && (
            <TodayWorkspace
              bookings={todayForWorkspace}
              instructorName={instructorName}
            />
          )}
          {view === 'week' && (
            <WeekView bookings={bookings} weekStart={weekStart} search={search} statusFilter={statusFilter} bufferSettings={bufferSettings} />
          )}
          {view === 'agenda' && (
            <AgendaView bookings={bookings} range={agendaRange} search={search} statusFilter={statusFilter} tz={tz} />
          )}
        </>
      )}
    </div>
    
  );
}
