import fs from 'fs';
import path from 'path';
import { prisma } from '@/lib/prisma';

export interface NotifChannels { inApp: boolean; email: boolean; sms: boolean; }

export interface BookingSettings {
  minAdvanceHours: number;
  maxAdvanceDays: number;
  /** Platform default lesson durations (minutes) when a provider has not configured allowedDurations. D1: [60] only. */
  defaultAllowedDurations: number[];
  /** Permitted service-area extension beyond a provider's configured radius (km). D3: 2 km. */
  serviceAreaGraceKm: number;
  /** Daily appointment cap per provider — recorded as unenforced (BV-19); kept for future implementation. */
  maxAppointmentsPerDayPerProvider: number;
  /** Maximum price (AUD) an instructor may set on a PDA test booking (BV-10). Default $500. */
  maxPdaTestPrice: number;
}

export interface PlatformSettings {
  booking: BookingSettings;
  notifications: Record<string, NotifChannels>;
}

const CONFIG_PATH = path.join(process.cwd(), 'settings-config.json');

const DEFAULTS: PlatformSettings = {
  booking: {
    minAdvanceHours: 2,
    maxAdvanceDays: 60,
    defaultAllowedDurations: [60],
    serviceAreaGraceKm: 2,
    maxAppointmentsPerDayPerProvider: 8,
    maxPdaTestPrice: 500,
  },
  notifications: {
    BOOKING_REQUEST:     { inApp: true,  email: false, sms: false },
    BOOKING_CONFIRMED:   { inApp: true,  email: true,  sms: true  },
    BOOKING_CANCELLED:   { inApp: true,  email: true,  sms: false },
    BOOKING_RESCHEDULED: { inApp: true,  email: true,  sms: false },
    PAYMENT_RECEIVED:    { inApp: true,  email: false, sms: false },
    APPOINTMENT_REMINDER: { inApp: true,  email: false, sms: true  },
    DOCUMENT_EXPIRING:   { inApp: true,  email: true,  sms: false },
    REVIEW_RECEIVED:     { inApp: true,  email: false, sms: false },
    NEW_MESSAGE:         { inApp: true,  email: false, sms: false },
    PAYOUT_PROCESSED:    { inApp: true,  email: true,  sms: false },
    NO_SHOW_FLAGGED:     { inApp: true,  email: true,  sms: false },
  },
};

export function getPlatformSettings(): PlatformSettings {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
      return {
        booking: { ...DEFAULTS.booking, ...(raw.booking || {}) },
        notifications: { ...DEFAULTS.notifications, ...(raw.notifications || {}) },
      };
    }
  } catch {}
  return DEFAULTS;
}

export function getNotifChannels(event: string): NotifChannels {
  const s = getPlatformSettings();
  return s.notifications[event] ?? { inApp: true, email: false, sms: false };
}

export function getBookingSettings() {
  return getPlatformSettings().booking;
}

/**
 * Authoritative booking settings — reads the DB-backed PlatformSettings
 * (key: 'default', metadata.bookingSettings, written by the admin settings
 * route) merged over the defaults above. Falls back to the file/sync source
 * when the DB row is missing or unreadable.
 *
 * BV-20 fix: the admin settings route has always persisted to the DB while
 * getBookingSettings() read the (usually absent) settings-config.json — so
 * admin edits never reached the booking routes. Booking validation reads
 * through this function; the sync getBookingSettings() remains for legacy
 * callers only.
 */
export async function getBookingSettingsAsync(): Promise<BookingSettings> {
  const fileBooking = getPlatformSettings().booking
  try {
    const ps = await (prisma as any).platformSettings.findUnique({ where: { key: 'default' } })
    const stored = ((ps?.metadata as Record<string, any>) ?? {}).bookingSettings
    if (!stored || typeof stored !== 'object') return fileBooking
    return {
      minAdvanceHours: typeof stored.minAdvanceHours === 'number' ? stored.minAdvanceHours : fileBooking.minAdvanceHours,
      maxAdvanceDays: typeof stored.maxAdvanceDays === 'number' ? stored.maxAdvanceDays : fileBooking.maxAdvanceDays,
      defaultAllowedDurations:
        Array.isArray(stored.defaultAllowedDurations) && stored.defaultAllowedDurations.length > 0
          ? stored.defaultAllowedDurations
          : fileBooking.defaultAllowedDurations,
      serviceAreaGraceKm:
        typeof stored.serviceAreaGraceKm === 'number' ? stored.serviceAreaGraceKm : fileBooking.serviceAreaGraceKm,
      maxAppointmentsPerDayPerProvider:
        typeof stored.maxAppointmentsPerDayPerProvider === 'number'
          ? stored.maxAppointmentsPerDayPerProvider
          : (typeof stored.maxLessonsPerDayPerInstructor === 'number'
              ? stored.maxLessonsPerDayPerInstructor
              : fileBooking.maxAppointmentsPerDayPerProvider),
      maxPdaTestPrice:
        typeof stored.maxPdaTestPrice === 'number' ? stored.maxPdaTestPrice : fileBooking.maxPdaTestPrice,
    }
  } catch {
    return fileBooking
  }
}
