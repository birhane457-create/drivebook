'use client';

import { useState, useEffect } from 'react';
import { Calendar, Bell, Save, CheckCircle, XCircle, Mail, MessageSquare, BellRing, Info } from 'lucide-react';

type NotifKey =
  | 'BOOKING_REQUEST' | 'BOOKING_CONFIRMED' | 'BOOKING_CANCELLED' | 'BOOKING_RESCHEDULED'
  | 'PAYMENT_RECEIVED' | 'LESSON_REMINDER' | 'APPOINTMENT_REMINDER' | 'DOCUMENT_EXPIRING' | 'REVIEW_RECEIVED'
  | 'NEW_MESSAGE' | 'PAYOUT_PROCESSED' | 'NO_SHOW_FLAGGED';

interface NotifChannel { inApp: boolean; email: boolean; sms: boolean; }
interface Settings {
  booking: {
    minAdvanceHours: number;
    maxAdvanceDays: number;
    defaultAllowedDurations: number[];
    serviceAreaGraceKm: number;
    maxLessonsPerDayPerInstructor: number;
  };
  notifications: Record<NotifKey, NotifChannel>;
}

type Toast = { type: 'success' | 'error'; message: string } | null;

const EVENT_LABELS: Record<NotifKey, { label: string; who: string; note?: string }> = {
  BOOKING_REQUEST:     { label: 'Booking request',      who: 'provider',        note: 'When instructor creates a booking' },
  BOOKING_CONFIRMED:   { label: 'Booking confirmed',    who: 'Client + Instructor' },
  BOOKING_CANCELLED:   { label: 'Booking cancelled',    who: 'Client + Instructor' },
  BOOKING_RESCHEDULED: { label: 'Booking rescheduled',  who: 'Client + Instructor' },
  PAYMENT_RECEIVED:    { label: 'Payment received',     who: 'provider' },
  LESSON_REMINDER:     { label: 'Lesson reminder',      who: 'Client + Instructor', note: '24h before lesson' },
  APPOINTMENT_REMINDER:{ label: 'Appointment reminder', who: 'Client + Provider',   note: '24h before appointment' },
  DOCUMENT_EXPIRING:   { label: 'Document expiring',    who: 'provider',          note: '30 days before expiry' },
  REVIEW_RECEIVED:     { label: 'Review received',      who: 'provider' },
  NEW_MESSAGE:         { label: 'New message',          who: 'Both' },
  PAYOUT_PROCESSED:    { label: 'Payout processed',     who: 'provider' },
  NO_SHOW_FLAGGED:     { label: 'No-show flagged',      who: 'Admin + Instructor' },
};

const CHANNEL_ICONS = {
  inApp: <BellRing className="h-3.5 w-3.5" />,
  email: <Mail className="h-3.5 w-3.5" />,
  sms:   <MessageSquare className="h-3.5 w-3.5" />,
};

const CHANNEL_LABELS = { inApp: 'In-app', email: 'Email', sms: 'SMS' };

export default function PlatformSettingsForm() {
  const [s, setS] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<Toast>(null);

  useEffect(() => {
    fetch('/api/admin/settings')
      .then(r => r.json())
      .then(data => { setS(data); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  function showToast(type: 'success' | 'error', message: string) {
    setToast({ type, message });
    setTimeout(() => setToast(null), 3500);
  }

  function setBooking(patch: Partial<Settings['booking']>) {
    setS(prev => prev ? { ...prev, booking: { ...prev.booking, ...patch } } : prev);
  }

  function toggleChannel(event: NotifKey, channel: keyof NotifChannel) {
    setS(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        notifications: {
          ...prev.notifications,
          [event]: { ...prev.notifications[event], [channel]: !prev.notifications[event][channel] },
        },
      };
    });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!s) return;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(s),
      });
      if (res.ok) showToast('success', 'Settings saved');
      else showToast('error', 'Failed to save settings');
    } catch {
      showToast('error', 'Network error');
    } finally {
      setSaving(false);
    }
  }

  if (loading || !s) {
    return <div className="bg-card rounded-xl border border-border p-8 text-center text-muted-foreground/60 text-sm">Loading settings...</div>;
  }

  return (
    <form onSubmit={handleSave} className="space-y-5">

      {toast && (
        <div className={`fixed top-5 right-5 z-50 flex items-center gap-3 px-4 py-3 rounded-xl shadow-lg text-foreground text-sm font-medium ${toast.type === 'success' ? 'bg-emerald-600' : 'bg-destructive'}`}>
          {toast.type === 'success' ? <CheckCircle className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
          {toast.message}
        </div>
      )}

      {/* Booking Rules */}
      <div className="bg-card rounded-xl shadow-sm border border-border p-6">
        <h2 className="font-semibold text-foreground flex items-center gap-2 mb-5">
          <Calendar className="h-5 w-5 text-blue-600" />
          Booking Rules
        </h2>
        <div className="grid sm:grid-cols-2 gap-5">
          <div>
            <label className="block text-sm font-medium text-foreground mb-1">
              Minimum advance booking (hours)
            </label>
            <input
              type="number" min={0} max={168} value={s.booking.minAdvanceHours}
              onChange={e => setBooking({ minAdvanceHours: parseInt(e.target.value) || 0 })}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-xs text-muted-foreground/60 mt-1">Clients can't book less than this many hours ahead</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1">
              Maximum advance booking (days)
            </label>
            <input
              type="number" min={1} max={365} value={s.booking.maxAdvanceDays}
              onChange={e => setBooking({ maxAdvanceDays: parseInt(e.target.value) || 1 })}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-xs text-muted-foreground/60 mt-1">How far ahead a single lesson can be booked</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1">
              Max lessons per instructor per day
            </label>
            <input
              type="number" min={1} max={20} value={s.booking.maxLessonsPerDayPerInstructor}
              onChange={e => setBooking({ maxLessonsPerDayPerInstructor: parseInt(e.target.value) || 1 })}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1">
              Default lesson durations (minutes)
            </label>
            <input
              type="text"
              value={s.booking.defaultAllowedDurations?.join(', ') ?? '60'}
              onChange={e => setBooking({
                defaultAllowedDurations: e.target.value
                  .split(',')
                  .map(v => parseInt(v.trim(), 10))
                  .filter(v => Number.isFinite(v) && v >= 15 && v <= 480),
              })}
              placeholder="60"
              className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-xs text-muted-foreground/60 mt-1">
              Platform default for instructors who haven't configured durations. Comma-separated minutes. Default: 60 only.
            </p>
          </div>
          <div>
            <label className="block text-sm font-medium text-foreground mb-1">
              Service-area grace (km)
            </label>
            <input
              type="number" min={0} max={50} value={s.booking.serviceAreaGraceKm}
              onChange={e => setBooking({ serviceAreaGraceKm: parseFloat(e.target.value) || 0 })}
              className="w-full border border-border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-xs text-muted-foreground/60 mt-1">
              Permitted extension beyond a provider's configured service radius. Pickups within the grace are allowed and flagged to the instructor; beyond it they are rejected.
            </p>
          </div>
        </div>
      </div>

      {/* Notification Matrix */}
      <div className="bg-card rounded-xl shadow-sm border border-border p-6">
        <h2 className="font-semibold text-foreground flex items-center gap-2 mb-2">
          <Bell className="h-5 w-5 text-purple-600" />
          Notification Channels
        </h2>
        <p className="text-xs text-muted-foreground/60 mb-5 flex items-center gap-1">
          <Info className="h-3.5 w-3.5" />
          Controls which channels fire for each event. In-app is the bell icon. SMS requires Twilio. Email requires SMTP.
        </p>

        {/* Header */}
        <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-4 items-center mb-2 px-1">
          <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Event</span>
          {(['inApp', 'email', 'sms'] as const).map(ch => (
            <div key={ch} className="flex items-center gap-1 text-xs font-medium text-muted-foreground uppercase tracking-wide w-16 justify-center">
              {CHANNEL_ICONS[ch]}{CHANNEL_LABELS[ch]}
            </div>
          ))}
        </div>

        <div className="divide-y divide-gray-50">
          {(Object.keys(EVENT_LABELS) as NotifKey[]).map(event => {
            const { label, who, note } = EVENT_LABELS[event];
            const channels = s.notifications[event];
            return (
              <div key={event} className="grid grid-cols-[1fr_auto_auto_auto] gap-x-4 items-center py-3 px-1">
                <div>
                  <p className="text-sm text-foreground">{label}</p>
                  <p className="text-xs text-muted-foreground/60">{who}{note ? ` · ${note}` : ''}</p>
                </div>
                {(['inApp', 'email', 'sms'] as const).map(ch => (
                  <div key={ch} className="w-16 flex justify-center">
                    <button
                      type="button"
                      onClick={() => toggleChannel(event, ch)}
                      className={`w-9 h-5 rounded-full transition-colors relative ${channels[ch] ? 'bg-primary' : 'bg-secondary'}`}
                    >
                      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-card shadow transition-transform ${channels[ch] ? 'translate-x-4' : 'translate-x-0.5'}`} />
                    </button>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="submit" disabled={saving}
          className="flex items-center gap-2 bg-primary hover:bg-primary/90 disabled:opacity-50 text-foreground px-6 py-2.5 rounded-lg font-medium text-sm transition-colors"
        >
          <Save className="h-4 w-4" />
          {saving ? 'Saving...' : 'Save Settings'}
        </button>
        <p className="text-xs text-muted-foreground/60">Booking rules apply to new bookings immediately.</p>
      </div>
    </form>
  );
}
