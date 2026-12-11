'use client';

/**
 * SlotPicker
 *
 * Shared slot picker used across all booking surfaces:
 *   - BookingDetailsForm  (public student flow)
 *   - New booking page    (instructor offline + platform)
 *   - Any future surfaces
 *
 * Fetches available slots from /api/availability/slots, renders them as
 * a responsive pill grid grouped by Morning / Afternoon / Evening.
 * Only available slots are shown — unavailable slots are filtered out silently.
 * Falls back to a time input when no slots are available (offline/cash bookings).
 *
 * Props
 * ─────
 * providerId   string            required
 * date           string            YYYY-MM-DD — required, fetch skipped if empty
 * duration       number            lesson duration in minutes (default 60)
 * value          string            selected HH:MM value
 * onChange       (time: string) => void
 * variant        'dark' | 'light'  dark = student booking (slate bg), light = instructor form
 * allowFallback  boolean           show manual time input when no slots exist (offline form)
 * scheduledTimes string[]          times already scheduled this session — shown as booked
 */

import { useState, useEffect, useCallback } from 'react';
import { Loader2, RefreshCw, Clock } from 'lucide-react';

export interface Slot {
  time: string;
  available: boolean;
}

interface Props {
  providerId: string;
  date:          string;
  duration?:     number;
  value:         string;
  onChange:      (time: string) => void;
  variant?:      'dark' | 'light';
  allowFallback?: boolean;
  scheduledTimes?: string[];
}

/** Parse "HH:MM" → total minutes from midnight */
function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m ?? 0);
}

/** Add `durationMinutes` to "HH:MM" and return "HH:MM" */
function addMinutesToTime(hhmm: string, durationMinutes: number): string {
  const total = toMinutes(hhmm) + durationMinutes;
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}

/** Format "HH:MM" as "9:00 am" */
function fmt(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const ampm = h < 12 ? 'am' : 'pm';
  const h12  = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${m.toString().padStart(2, '0')} ${ampm}`;
}

interface SlotGroup { label: string; slots: Slot[] }

/** Group available slots into Morning / Afternoon / Evening */
function groupSlots(slots: Slot[]): SlotGroup[] {
  const available = slots.filter(s => s.available);
  const morning:   Slot[] = [];
  const afternoon: Slot[] = [];
  const evening:   Slot[] = [];

  available.forEach(s => {
    const mins = toMinutes(s.time);
    if (mins < 12 * 60)       morning.push(s);
    else if (mins < 17 * 60)  afternoon.push(s);
    else                      evening.push(s);
  });

  const groups: SlotGroup[] = [];
  if (morning.length)   groups.push({ label: 'Morning',   slots: morning   });
  if (afternoon.length) groups.push({ label: 'Afternoon', slots: afternoon });
  if (evening.length)   groups.push({ label: 'Evening',   slots: evening   });
  return groups;
}

export default function SlotPicker({
  providerId,
  date,
  duration = 60,
  value,
  onChange,
  variant = 'dark',
  allowFallback = false,
  scheduledTimes = [],
}: Props) {
  const [slots,   setSlots]   = useState<Slot[]>([]);
  const [loading, setLoading] = useState(false);
  const [error,   setError]   = useState<string | null>(null);

  const fetchSlots = useCallback(async () => {
    if (!providerId || !date) return;
    setLoading(true);
    setError(null);
    setSlots([]);
    onChange(''); // clear selection when date/duration changes
    try {
      const res = await fetch(
        `/api/availability/slots?providerId=${providerId}&date=${date}&duration=${duration}`
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to load times');
        return;
      }
      const raw: Slot[] = data.slots || [];
      // Mark any times already scheduled in this booking session as unavailable
      setSlots(raw.map(s => ({
        ...s,
        available: s.available && !scheduledTimes.includes(s.time),
      })));
    } catch {
      setError('Could not load availability. Check your connection.');
    } finally {
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId, date, duration]);

  useEffect(() => {
    if (date) fetchSlots();
  }, [fetchSlots, date]);

  // ── No date selected ──────────────────────────────────────────────────────
  if (!date) {
    return (
      <p className={`text-sm px-4 py-3 rounded-xl border ${
        variant === 'dark'
          ? 'text-amber-400 bg-amber-950/40 border-amber-900 font-bold shadow-[0_4px_0_0_#451a03]'
          : 'text-amber-600 bg-amber-50 border-amber-200'
      }`}>
        ⚠️ Select a date first
      </p>
    );
  }

  // ── Loading ───────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className={`flex items-center gap-2 px-4 py-3 rounded-xl border ${
        variant === 'dark'
          ? 'text-primary bg-sky-950/40 border-sky-900 font-bold shadow-[0_4px_0_0_#0c4a6e]'
          : 'text-sky-600 bg-sky-50 border-sky-200'
      }`}>
        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
        <span className="text-sm">Loading available times…</span>
      </div>
    );
  }

  // ── Error ─────────────────────────────────────────────────────────────────
  if (error) {
    return (
      <div className={`px-4 py-3 rounded-xl border ${
        variant === 'dark'
          ? 'bg-red-950/40 border-2 border-red-900 shadow-[0_4px_0_0_#450a0a]'
          : 'bg-red-50 border border-red-200'
      }`}>
        <p className={`text-sm font-bold mb-2 ${variant === 'dark' ? 'text-destructive' : 'text-red-600'}`}>
          ⚠️ {error}
        </p>
        <button
          type="button"
          onClick={fetchSlots}
          className={`flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider transition-colors ${
            variant === 'dark' ? 'text-primary hover:text-foreground' : 'text-sky-600 hover:text-sky-800'
          }`}
        >
          <RefreshCw className="w-3 h-3" /> Try again
        </button>
      </div>
    );
  }

  const available = slots.filter(s => s.available);

  // ── No slots — fallback to manual time input (offline form) ───────────────
  if (available.length === 0 && allowFallback) {
    return (
      <div className="space-y-1.5">
        <input
          type="time"
          value={value}
          onChange={e => onChange(e.target.value)}
          className={`w-full rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-sky-500 focus:outline-none ${
            variant === 'dark'
              ? 'bg-amber-500/10 border border-amber-500/40 text-foreground'
              : 'bg-white border border-amber-300 text-gray-900'
          }`}
        />
        <p className={`text-xs ${variant === 'dark' ? 'text-amber-300' : 'text-amber-600'}`}>
          <Clock className="w-3 h-3 inline mr-1" />
          No configured slots for this day — enter time manually
        </p>
      </div>
    );
  }

  // ── No slots, no fallback ─────────────────────────────────────────────────
  if (available.length === 0) {
    return (
      <p className={`text-sm px-4 py-3 rounded-xl border ${
        variant === 'dark'
          ? 'text-muted-foreground bg-card/60 border-border'
          : 'text-muted-foreground/60 bg-gray-50 border-gray-200'
      }`}>
        No available times on this day
      </p>
    );
  }

  // ── Grouped slot grid ─────────────────────────────────────────────────────
  // Only available slots are shown — blocked/past slots are filtered out silently.
  // Groups: Morning (before 12pm) / Afternoon (12–5pm) / Evening (after 5pm).
  // Each pill shows start time + end time so the client knows exactly what they're booking.
  const groups = groupSlots(slots);

  return (
    <div className="space-y-4" role="group" aria-label="Select a time">
      {groups.map(group => (
        <div key={group.label}>
          {/* Group header */}
          <p className={`text-xs font-semibold uppercase tracking-widest mb-2 ${
            variant === 'dark' ? 'text-muted-foreground/60' : 'text-gray-400'
          }`}>
            {group.label}
          </p>

          {/* Slot pills */}
          <div className="flex flex-wrap gap-2">
            {group.slots.map(slot => {
              const isSelected = value === slot.time;
              const endTime    = addMinutesToTime(slot.time, duration);

              return (
                <button
                  key={slot.time}
                  type="button"
                  onClick={() => onChange(isSelected ? '' : slot.time)}
                  aria-pressed={isSelected}
                  className={[
                    'flex flex-col items-center justify-center rounded-xl px-3 py-2 transition-all duration-100 min-w-[4.5rem]',
                    variant === 'dark'
                      ? isSelected
                        ? 'bg-primary text-foreground shadow-[0_3px_0_0_#0369a1] border-2 border-sky-400 translate-y-px'
                        : 'bg-secondary text-foreground border-2 border-border hover:border-sky-400 hover:text-foreground active:translate-y-px active:shadow-none shadow-[0_3px_0_0_#334155]'
                      : isSelected
                        ? 'bg-primary text-white shadow-sm ring-2 ring-sky-400'
                        : 'bg-white text-gray-700 border border-gray-200 hover:border-sky-400 hover:text-sky-700 shadow-sm',
                  ].join(' ')}
                >
                  <span className="text-xs font-bold leading-tight">{fmt(slot.time)}</span>
                  <span className={`text-[10px] leading-tight mt-0.5 ${
                    isSelected
                      ? 'opacity-80'
                      : variant === 'dark' ? 'text-muted-foreground' : 'text-gray-400'
                  }`}>
                    ends {fmt(endTime)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
