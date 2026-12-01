/**
 * Single tested reader for Stripe subscription billing-period timestamps.
 *
 * Stripe moved current_period_start / current_period_end from the subscription
 * root to the subscription items in newer API versions. Reading the root field
 * blindly yields undefined → Invalid Date → corrupted DB writes.
 *
 * Every consumer (lifecycle writer, user sync, admin) MUST read period
 * timestamps through these helpers.
 */

function toValidDate(timestamp: unknown): Date | null {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
    return null;
  }
  const d = new Date(timestamp * 1000);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** Period end: item-level first, root as compatibility fallback. */
export function readStripePeriodEnd(sub: any, itemIndex = 0): Date | null {
  const item = sub?.items?.data?.[itemIndex];
  const fromItem = toValidDate(item?.current_period_end);
  if (fromItem) return fromItem;
  return toValidDate(sub?.current_period_end);
}

/** Period start: item-level first, root as compatibility fallback. */
export function readStripePeriodStart(sub: any, itemIndex = 0): Date | null {
  const item = sub?.items?.data?.[itemIndex];
  const fromItem = toValidDate(item?.current_period_start);
  if (fromItem) return fromItem;
  return toValidDate(sub?.current_period_start);
}

/** Safe ISO string (null when invalid) — for JSON responses. */
export function readStripePeriodEndIso(sub: any, itemIndex = 0): string | null {
  const d = readStripePeriodEnd(sub, itemIndex);
  return d ? d.toISOString() : null;
}

/** Any Stripe epoch field → ISO string, null-safe. */
export function stripeEpochToIso(value: unknown): string | null {
  const d = toValidDate(value);
  return d ? d.toISOString() : null;
}
