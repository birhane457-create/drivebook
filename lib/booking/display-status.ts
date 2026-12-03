/**
 * Single source of truth for client-facing booking display status.
 *
 * POLICY (2026-12-03, Option B):
 * A booking is NOT completed merely because its scheduled end time passed.
 * "Completed" means the instructor explicitly recorded completion
 * (check-in after end time, check-out, or manual completion).
 * Until then, an elapsed CONFIRMED booking displays as
 * `past_awaiting_completion` — "Past — Awaiting instructor confirmation".
 *
 * The cron's NO_SHOW sweep (no check-in 3h after end) is a distinct
 * terminal outcome and must never display as "completed".
 *
 * The database status system is unchanged — this is display-layer only.
 */

export type ClientBookingDisplayStatus =
  | 'upcoming'
  | 'awaiting_payment'
  | 'awaiting_confirmation'
  | 'past_awaiting_completion'
  | 'completed'
  | 'no_show'
  | 'cancelled'
  | 'expired';

interface BookingStatusInput {
  status: string;
  endTime?: Date | string | null;
}

export function deriveClientBookingDisplayStatus(
  booking: BookingStatusInput,
  now: Date = new Date(),
): ClientBookingDisplayStatus {
  switch (booking.status) {
    case 'CONFIRMED': {
      const end = booking.endTime ? new Date(booking.endTime) : null;
      return end && end <= now
        ? 'past_awaiting_completion'
        : 'upcoming';
    }
    case 'COMPLETED':
      return 'completed';
    case 'NO_SHOW':
      return 'no_show';
    case 'PENDING_PAYMENT':
      return 'awaiting_payment';
    case 'PENDING':
      return 'awaiting_confirmation';
    case 'CANCELLED':
      return 'cancelled';
    case 'EXPIRED':
      return 'expired';
    default:
      return 'upcoming';
  }
}

/** Display label for each status, for badge rendering. */
export const CLIENT_STATUS_LABELS: Record<ClientBookingDisplayStatus, string> = {
  upcoming: 'Confirmed',
  awaiting_payment: 'Awaiting Payment',
  awaiting_confirmation: 'Pending Approval',
  past_awaiting_completion: 'Past — Awaiting Confirmation',
  completed: 'Completed',
  no_show: 'No-Show',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

/** Review eligibility: only explicitly completed bookings may be reviewed. */
export function isReviewEligible(displayStatus: ClientBookingDisplayStatus): boolean {
  return displayStatus === 'completed';
}
