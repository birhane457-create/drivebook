/**
 * Ledger Service
 *
 * Two responsibilities:
 * 1. PlatformLedger — singleton running totals for real-time balance visibility
 *    and payout overpayment prevention.
 * 2. LedgerEntry — append-only log of every financial event (the "ledger of truth").
 *    Entries are never updated after creation.
 *
 * availableBalance = totalCollected − totalPaidOut − totalRefunded
 * Rule enforced before every payout: netAmount ≤ availableBalance
 */

import { prisma } from '@/lib/prisma';
import { sendAlert } from '@/lib/services/alert-service';
import type { Prisma } from '@prisma/client';

// ─── Ledger entry types ───────────────────────────────────────────────────────

export type LedgerEntryType =
  | 'PAYMENT_COLLECTED'  // student pays for a booking
  | 'PAYOUT_PAID'        // instructor receives net payout
  | 'TAX_WITHHELD'       // ATO withholding recorded
  | 'REFUND_ISSUED'      // refund back to student
  | 'ADJUSTMENT'         // manual correction / post-payout deduction
  | 'DISPUTE_OPENED'     // chargeback filed — amount at risk
  | 'DISPUTE_WON'        // dispute resolved in platform's favour — reverses DISPUTE_OPENED
  | 'DISPUTE_LOST'       // chargeback confirmed — platform absorbs loss + Stripe fee
  | 'REFUND_SYNCED';     // refund originated in Stripe Dashboard (not via app refund route)

// ─── Append a ledger entry (never mutates existing entries) ───────────────────

export async function appendLedgerEntry(
  entry: {
    type: LedgerEntryType;
    amount: number;          // positive = money in, negative = money out
    referenceId: string;
    referenceType: 'BOOKING' | 'PAYOUT' | 'TRANSACTION' | 'ADJUSTMENT';
    providerId?: string;
    description?: string;
    metadata?: Record<string, unknown>;
  },
  txClient?: Prisma.TransactionClient
) {
  const client = txClient ?? prisma;
  return client.ledgerEntry.create({ data: { ...entry, currency: 'AUD', metadata: entry.metadata as any } });
}

// ─── Update the singleton PlatformLedger ─────────────────────────────────────

export async function incrementLedger(
  delta: {
    totalCollected?: number;
    totalReserved?: number;
    totalPaidOut?: number;
    totalRefunded?: number;
    totalTaxWithheld?: number;
  },
  txClient?: Prisma.TransactionClient
) {
  const client = txClient ?? prisma;
  // Upsert the singleton, then increment each field atomically
  await client.platformLedger.upsert({
    where: { key: 'default' },
    create: {
      key: 'default',
      totalCollected: delta.totalCollected ?? 0,
      totalReserved: delta.totalReserved ?? 0,
      totalPaidOut: delta.totalPaidOut ?? 0,
      totalRefunded: delta.totalRefunded ?? 0,
      totalTaxWithheld: delta.totalTaxWithheld ?? 0,
    },
    update: {
      ...(delta.totalCollected !== undefined && { totalCollected: { increment: delta.totalCollected } }),
      ...(delta.totalReserved !== undefined && { totalReserved: { increment: delta.totalReserved } }),
      ...(delta.totalPaidOut !== undefined && { totalPaidOut: { increment: delta.totalPaidOut } }),
      ...(delta.totalRefunded !== undefined && { totalRefunded: { increment: delta.totalRefunded } }),
      ...(delta.totalTaxWithheld !== undefined && { totalTaxWithheld: { increment: delta.totalTaxWithheld } }),
    },
  });
}

// ─── Read current ledger state ────────────────────────────────────────────────

export async function getPlatformLedger() {
  const ledger = await prisma.platformLedger.findUnique({ where: { key: 'default' } });
  const totals = ledger ?? {
    totalCollected: 0,
    totalReserved: 0,
    totalPaidOut: 0,
    totalRefunded: 0,
    totalTaxWithheld: 0,
    totalPayoutReserved: 0,
  };
  return {
    ...totals,
    // Computed — not stored.
    // availableBalance subtracts in-flight payout reservations so concurrent
    // executePayout() calls cannot double-spend the same funds.
    availableBalance: parseFloat(
      (
        Number(totals.totalCollected) -
        Number(totals.totalPaidOut) -
        Number(totals.totalRefunded) -
        Number((totals as any).totalPayoutReserved ?? 0)
      ).toFixed(2),
    ),
  };
}

// ─── Check payout is safe (uses availableBalance which excludes reservations) ─

export async function assertSufficientBalance(netAmount: number) {
  const { availableBalance } = await getPlatformLedger();
  if (netAmount > availableBalance) {
    throw new Error(
      `Insufficient platform balance: need $${netAmount.toFixed(2)}, available $${availableBalance.toFixed(2)}`,
    );
  }
}

// ─── Guard against negative balance (post-refund / post-adjustment) ───────────

export async function assertNonNegativeBalance() {
  const { availableBalance, totalCollected } = await getPlatformLedger();
  if (availableBalance < 0) {
    const msg = `Platform balance is negative (${availableBalance.toFixed(2)}). Payouts locked — admin review required.`;
    console.error(
      `[LEDGER ALERT] Platform balance is negative: ${availableBalance.toFixed(2)}. ` +
      `totalCollected=${totalCollected.toFixed(2)}. Payouts are locked until resolved.`,
    );
    // Fire alert — non-blocking (sendAlert never throws)
    void sendAlert({
      type: 'NEGATIVE_BALANCE',
      severity: 'CRITICAL',
      message: `Platform balance is negative: $${availableBalance.toFixed(2)}`,
      metadata: { availableBalance, totalCollected },
    });
    throw new Error(msg);
  }
}

// ─── Pure adjustment allocation (GP-6.2) ────────────────────────────────────
//
// Extracted from commitPayoutCompletion so it can be unit-tested directly
// without a database or transaction.
//
// Given a snapshot of outstanding adjustments (from getOutstandingAdjustments),
// a gross payout amount, and the net+tax amounts, it returns the per-entry
// allocation plan. The caller (commitPayoutCompletion) writes this plan to
// the DB; test code can call this function directly.

export interface AdjustmentAllocation {
  id: string;
  referenceId: string;
  /** Amount allocated to this entry in this payout (never exceeds remaining) */
  allocated: number;
  /** Cumulative amount recovered across all payouts after this allocation */
  newRecoveredAmount: number;
  /** True when newRecoveredAmount >= full amount (entry is fully cleared) */
  fullyRecovered: boolean;
}

export function allocateAdjustmentRecovery(
  outstanding: OutstandingAdjustment[],
  grossAmount: number,
  netAmount: number,
  taxWithheld: number,
): AdjustmentAllocation[] {
  // The actual budget is what buildPayout deducted from gross:
  //   grossAfterAdjustment = netAmount + taxWithheld
  //   actualDeduction = min(outstanding_total, gross - grossAfterAdjustment)
  const outstandingTotal = outstanding.reduce((s, a) => s + a.remaining, 0);
  const grossAfterAdjustment = netAmount + taxWithheld;
  const actualDeduction = parseFloat(
    Math.min(
      Math.max(0, grossAmount - grossAfterAdjustment),
      Math.max(0, outstandingTotal),
    ).toFixed(2),
  );

  const result: AdjustmentAllocation[] = [];
  let budget = actualDeduction;

  for (const adj of outstanding) {
    if (budget <= 0) break;
    const alloc = parseFloat(Math.min(budget, adj.remaining).toFixed(2));
    if (alloc <= 0) continue;
    const newRecoveredAmount = parseFloat((adj.recoveredSoFar + alloc).toFixed(2));
    const fullyRecovered = newRecoveredAmount >= adj.full - 1e-9;
    result.push({
      id: adj.id,
      referenceId: String(adj.rawMetadata.referenceId ?? ''),
      allocated: alloc,
      newRecoveredAmount,
      fullyRecovered,
    });
    budget = parseFloat((budget - alloc).toFixed(2));
  }

  return result;
}

// ─── Outstanding post-payout adjustments (GP-6.2 partial recovery) ─────────────
//
// An ADJUSTMENT entry's outstanding balance is |amount| − recoveredAmount
// (cumulative across payouts). Legacy entries marked `recovered: true`
// before recoveredAmount existed are treated as fully recovered.
// Ordering is FIFO by createdAt then id — deterministic across retries.

export interface OutstandingAdjustment {
  id: string;
  /** Absolute original amount of the adjustment */
  full: number;
  /** Cumulative amount already recovered by prior payouts */
  recoveredSoFar: number;
  /** Outstanding balance still to be deducted from future payouts */
  remaining: number;
  /** Raw ledger entry metadata (includes referenceId for the original booking) */
  rawMetadata: Record<string, unknown>;
  /** Shortcut to rawMetadata.referenceId — the booking or transaction id this
   *  adjustment relates to, used by notification emails */
  referenceId: string;
}

export async function getOutstandingAdjustments(
  providerId: string,
  txClient?: Prisma.TransactionClient,
  /** GP-6.4: exclude this payout's own claim — used by commitPayoutCompletion
   *  so the payout being completed sees the balance it reserved at build time. */
  excludePayoutId?: string,
): Promise<OutstandingAdjustment[]> {
  const db = txClient ?? prisma;

  // ── GP-6.4: subtract adjustment amounts claimed by active payouts ─────────
  //
  // Each active (not yet PAID, not FAILED) payout's deduction was baked into
  // its netAmount at build time:
  //   claim = grossAmount − netAmount − taxWithheld  ( = the adjustment deducted )
  // but the LedgerEntry is only marked (recoveredAmount) at commitPayoutCompletion.
  // Between build and commit, that portion of the outstanding balance is
  // RESERVED. Without subtracting these claims, a second payout with a
  // different transaction set reads the same outstanding balance and deducts
  // the same adjustment twice.
  //
  // PAID payouts are excluded — their claim was already converted into
  // recoveredAmount marking (atomically at commit). FAILED payouts never
  // recover anything — their claim auto-releases.
  const activePayouts = await db.payout.findMany({
    where: {
      providerId,
      status: { in: ['ELIGIBLE', 'PROCESSING', 'PENDING_TRANSFER', 'SENT', 'ON_HOLD'] },
      ...(excludePayoutId ? { id: { not: excludePayoutId } } : {}),
    },
    select: { grossAmount: true, netAmount: true, taxWithheld: true },
  });
  let claimedTotal = 0;
  for (const p of activePayouts) {
    const claim =
      Number(p.grossAmount) - Number(p.netAmount) - Number(p.taxWithheld);
    if (claim > 0.0001) claimedTotal = parseFloat((claimedTotal + claim).toFixed(2));
  }

  const entries = await db.ledgerEntry.findMany({
    where: { type: 'ADJUSTMENT', providerId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  const result: OutstandingAdjustment[] = [];
  for (const entry of entries) {
    const full = Math.abs(Number(entry.amount));
    if (!(full > 0)) continue;
    const meta = ((entry.metadata as Record<string, unknown> | null) ?? {});
    const recoveredSoFar = meta.recovered === true && meta.recoveredAmount == null
      ? full // legacy boolean-marked entry
      : Number(meta.recoveredAmount ?? 0);
    let remaining = Math.max(0, parseFloat((full - Math.min(recoveredSoFar, full)).toFixed(2)));

    // Reduce by amounts claimed by active payouts — consumed FIFO, matching
    // the order commitPayoutCompletion will convert claims into marking.
    if (remaining > 0 && claimedTotal > 0) {
      const consumed = Math.min(remaining, claimedTotal);
      remaining = parseFloat((remaining - consumed).toFixed(2));
      claimedTotal = parseFloat((claimedTotal - consumed).toFixed(2));
    }

    if (remaining > 0) {
      result.push({
        id: entry.id,
        full,
        recoveredSoFar: Math.min(recoveredSoFar, full),
        remaining,
        rawMetadata: meta,
        referenceId: String(meta.referenceId ?? ''),
      });
    }
  }
  return result;
}

// ─── Durable payout reservation (PH5-SCH-22a Phase 1) ────────────────────────
//
// reservePayoutFunds() MUST be called before every Stripe transfer.
// It acquires a SELECT FOR UPDATE lock on PlatformLedger, verifies the
// available balance (minus existing reservations from concurrent payouts),
// then atomically:
//   1. Stamps reservedAt / reservedAmount / reservationId on the Payout row.
//   2. Increments PlatformLedger.totalPayoutReserved.
//
// This ensures a concurrent executePayout() that reads the ledger between
// our balance check and our Stripe call will see the reserved amount and
// will fail its own balance check — not proceed to Stripe.

export async function reservePayoutFunds(
  payoutId: string,
  netAmount: number,
  txClient?: Prisma.TransactionClient,
): Promise<string> {
  let reservationId!: string;

  const run = async (tx: Prisma.TransactionClient) => {
    // Lock the PlatformLedger row for the duration of this transaction.
    const rows = await tx.$queryRaw<Array<{
      totalCollected: string;
      totalPaidOut: string;
      totalRefunded: string;
      totalPayoutReserved: string;
    }>>`
      SELECT "totalCollected", "totalPaidOut", "totalRefunded", "totalPayoutReserved"
      FROM "PlatformLedger"
      WHERE key = 'default'
      FOR UPDATE
    `;

    if (rows.length === 0) {
      throw new Error('PlatformLedger not initialised — cannot reserve funds');
    }

    const ledger = rows[0];
    const available =
      Number(ledger.totalCollected) -
      Number(ledger.totalPaidOut) -
      Number(ledger.totalRefunded) -
      Number(ledger.totalPayoutReserved);

    if (netAmount > available) {
      throw new Error(
        `Insufficient balance: need $${netAmount.toFixed(2)}, ` +
        `available $${available.toFixed(2)} ` +
        `($${Number(ledger.totalPayoutReserved).toFixed(2)} reserved for in-flight payouts)`,
      );
    }

    reservationId = `RES_${Date.now()}_${payoutId.slice(-8)}`;

    // Guard: only stamp if no reservation exists yet (prevents double-reservation on retry)
    const stamped = await tx.payout.updateMany({
      where: { id: payoutId, status: 'PROCESSING', reservedAt: null },
      data: {
        reservedAt: new Date(),
        reservedAmount: netAmount,
        reservationId,
      },
    });

    if (stamped.count === 0) {
      // Already reserved from a prior attempt — treat as idempotent, read existing id
      const existing = await tx.payout.findUnique({
        where: { id: payoutId },
        select: { reservationId: true },
      });
      reservationId = existing?.reservationId ?? reservationId;
      // Don't increment totalPayoutReserved again — reservation already active
      return;
    }

    // Atomically increment the reservation bucket
    await tx.platformLedger.update({
      where: { key: 'default' },
      data: { totalPayoutReserved: { increment: netAmount } },
    });
  };

  if (txClient) {
    await run(txClient);
  } else {
    await prisma.$transaction(run);
  }

  return reservationId;
}

// ─── Convert reservation → confirmed PAID (PH5-SCH-22a Phase 1) ──────────────
//
// All writes — status, PlatformLedger counters, LedgerEntry rows — happen in
// ONE transaction.  If any write fails the whole transaction rolls back and
// the payout remains in PROCESSING with its reservation intact, so a retry
// can call Stripe with the same idempotency key and reach here again safely.

export async function commitPayoutCompletion(
  opts: {
    payoutId: string;
    stripeTransferId: string | null;
    payout: {
      netAmount: number;
      grossAmount: number;
      taxWithheld: number;
      payoutRef: string;
      providerId: string;
      bankReference?: string | null;
    };
    txCount: number;
    adminUserId: string;
    path: 'stripe' | 'manual';
    // When called from recovery, pass the claim token so it is cleared
    // atomically with the PAID transition — no window where the claim
    // outlives a completed payout.
    recoveryClaimToken?: string;
  },
  txClient?: Prisma.TransactionClient,
): Promise<void> {
  const { payoutId, stripeTransferId, payout, txCount, adminUserId, path, recoveryClaimToken } = opts;

  const run = async (tx: Prisma.TransactionClient) => {
    // Lock PlatformLedger
    await tx.$queryRaw`
      SELECT 1 FROM "PlatformLedger" WHERE key = 'default' FOR UPDATE
    `;

    // Conditional status update — guard prevents duplicate completion.
    // Also clears financial reservation fields and the recovery claim (if any).
    //
    // When recoveryClaimToken is supplied (recovery path), it is included in
    // the WHERE clause so the update matches ONLY if this worker still owns the
    // claim.  If another worker has taken over (expired claim, concurrent recovery),
    // the update matches 0 rows and the transaction rolls back — protecting both
    // the ledger and the PlatformLedger counters that follow.
    //
    // The manual path (confirmPayoutReceived) does not use a recovery claim, so
    // it uses the broader status guard (PROCESSING | SENT) with no token check.
    const updated = await tx.payout.updateMany({
      where: {
        id: payoutId,
        ...(recoveryClaimToken
          ? { status: 'PROCESSING', recoveryClaimToken }   // recovery: enforce ownership
          : { status: { in: ['PROCESSING', 'SENT'] } }),   // normal / manual: no token
        reservedAt: { not: null },
      },
      data: {
        status: 'PAID',
        paidAt: new Date(),
        // Clear financial reservation — funds now settled in totalPaidOut.
        reservedAt: null,
        reservedAmount: null,
        reservationId: null,
        // Clear recovery claim — no active recovery after completion.
        recoveryClaimToken: null,
        recoveryClaimExpiresAt: null,
        ...(stripeTransferId ? { stripeTransferId } : {}),
        ...(path === 'manual' ? { confirmedAt: new Date(), confirmedBy: adminUserId } : {}),
        failureReason: null,
      },
    });

    if (updated.count === 0) {
      throw new Error(
        recoveryClaimToken
          ? 'Recovery claim no longer owned by this worker — completion rejected'
          : 'Payout already completed or reservation missing — cannot commit'
      );
    }

    // Convert reservation → settled payout in the aggregates.
    // totalPayoutReserved decrements; totalPaidOut and totalTaxWithheld increment.
    await tx.platformLedger.update({
      where: { key: 'default' },
      data: {
        totalPayoutReserved: { decrement: payout.netAmount },
        totalPaidOut:        { increment: payout.netAmount },
        totalReserved:       { decrement: payout.grossAmount },
        totalTaxWithheld:    { increment: payout.taxWithheld },
      },
    });

    // Append immutable ledger entries
    await appendLedgerEntry(
      {
        type: 'PAYOUT_PAID',
        amount: -payout.netAmount,
        referenceId: payoutId,
        referenceType: 'PAYOUT',
        providerId: payout.providerId,
        description:
          path === 'stripe'
            ? `${payout.payoutRef} - net payout to instructor (Stripe)`
            : `${payout.payoutRef} - net payout confirmed (bank transfer)`,
        metadata: {
          ...(stripeTransferId ? { stripeTransferId } : {}),
          ...(path === 'manual' ? { bankReference: payout.bankReference, confirmedBy: adminUserId } : {}),
          txCount,
        },
      },
      tx,
    );

    if (payout.taxWithheld > 0) {
      await appendLedgerEntry(
        {
          type: 'TAX_WITHHELD',
          amount: payout.taxWithheld,
          referenceId: payoutId,
          referenceType: 'PAYOUT',
          providerId: payout.providerId,
          description: `${payout.payoutRef} - ATO withholding`,
        },
        tx,
      );
    }

    // GP-6.2 FIX (partial-recovery aware): compute FIFO allocation via the
    // shared pure function, then write each entry's new metadata atomically
    // inside this transaction. The outstanding re-read EXCLUDES this payout's
    // own claim (GP-6.4: its deduction was reserved at build time and already
    // counted against the balance) so the allocation sees the balance it reserved.
    {
      const outstanding = await getOutstandingAdjustments(payout.providerId, tx, payoutId);
      const allocations = allocateAdjustmentRecovery(
        outstanding,
        payout.grossAmount,
        payout.netAmount,
        payout.taxWithheld,
      );

      for (const alloc of allocations) {
        const adj = outstanding.find((o) => o.id === alloc.id)!;
        await tx.ledgerEntry.update({
          where: { id: alloc.id },
          data: {
            metadata: {
              ...adj.rawMetadata,
              recovered: alloc.fullyRecovered,
              recoveredAmount: alloc.newRecoveredAmount,
              ...(alloc.fullyRecovered ? { fullyRecoveredByPayoutId: payoutId } : {}),
              lastRecoveredByPayoutId: payoutId,
              // Merge into existing allocatedByPayout map to preserve per-payout
              // history across multiple partial recoveries.
              allocatedByPayout: {
                ...(typeof (adj.rawMetadata.allocatedByPayout as unknown) === 'object' &&
                  adj.rawMetadata.allocatedByPayout !== null
                  ? (adj.rawMetadata.allocatedByPayout as Record<string, number>)
                  : {}),
                [payoutId]: alloc.allocated,
              },
            },
          },
        });
      }
    }
  };

  if (txClient) {
    await run(txClient);
  } else {
    await prisma.$transaction(run);
  }
}

// ─── Release reservation on definitive failure (PH5-SCH-22a Phase 1) ─────────
//
// Sets status=FAILED, clears all three reservation fields, and decrements
// totalPayoutReserved by the PERSISTED reservedAmount (not the caller's argument,
// which may differ on a retry after a partial update).
//
// Clearing reservedAt/reservedAmount/reservationId is essential: a subsequent
// retry on the now-FAILED payout must be able to create a fresh reservation.
// If those fields are left populated, reservePayoutFunds() will see reservedAt≠null,
// skip the balance check, skip incrementing totalPayoutReserved, and let the
// payout proceed without its funds counted as reserved.
//
// No-ops if the payout is not currently in PROCESSING with an active reservation
// (idempotent — safe to call twice).
//
// The caller-supplied netAmount is used only as a fallback if reservedAmount is
// somehow null (should never happen once a reservation is stamped).

export async function releasePayoutReservation(
  payoutId: string,
  netAmountFallback: number,
  failureReason: string,
  expectedClaimToken?: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // Lock PlatformLedger before reading the payout to prevent a concurrent
    // reservePayoutFunds() from claiming the about-to-be-released funds.
    await tx.$queryRaw`
      SELECT 1 FROM "PlatformLedger" WHERE key = 'default' FOR UPDATE
    `;

    // Read the persisted reservedAmount (and claim token) while holding the lock.
    const existing = await tx.payout.findUnique({
      where: { id: payoutId },
      select: { status: true, reservedAt: true, reservedAmount: true, recoveryClaimToken: true },
    });

    if (!existing || existing.status !== 'PROCESSING') {
      return;
    }

    // When a claim token is expected (admin manual release), enforce ownership.
    // Prevents a stale administrator from releasing another worker's reservation.
    if (expectedClaimToken !== undefined) {
      if (existing.recoveryClaimToken !== expectedClaimToken) {
        throw new Error(
          'Release rejected: recovery claim no longer owned by this worker — ' +
          'the claim may have expired and been reacquired.',
        );
      }
    }

    const hasReservation = existing.reservedAt !== null;
    const amountToRelease = hasReservation
      ? (existing.reservedAmount ? Number(existing.reservedAmount) : netAmountFallback)
      : 0;

    // Mark FAILED and clear all reservation/claim fields.
    // If no reservation was ever stamped (reservedAt = null), still mark FAILED
    // so the payout row reflects the definitive outcome.
    await tx.payout.update({
      where: { id: payoutId },
      data: {
        status: 'FAILED',
        failureReason,
        retryCount: { increment: 1 },
        reservedAt: null,
        reservedAmount: null,
        reservationId: null,
        recoveryClaimToken: null,
        recoveryClaimExpiresAt: null,
      },
    });

    // Only decrement if we had an active reservation
    if (hasReservation && amountToRelease > 0) {
      await tx.platformLedger.update({
        where: { key: 'default' },
        data: { totalPayoutReserved: { decrement: amountToRelease } },
      });
    }
  });
}

