/**
 * GP-6.4 Runtime Verification — Concurrent payout adjustment recovery
 *
 * T1: buildPayout with a $50 outstanding adjustment deducts it from gross.
 *     netAmount = gross − adjustment (withholdingTaxRate = 0 in seed).
 *
 * T2: Two concurrent buildPayout calls for the same transaction set
 *     produce exactly one Payout row (SERIALIZABLE + idempotency key).
 *
 * Run:
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5433/drivebook_test \
 *   npx vitest run __tests__/integration/gp64-concurrent-payout-adjustment.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';

// vitest.config.ts overrides DATABASE_URL from TEST_DATABASE_URL — use as-is.
const prisma = new PrismaClient();

// Safety guard: never run against Sydney production
if (['jflrqxigfiiqednfacuf'].some(h => (process.env.DATABASE_URL || '').includes(h))) {
  throw new Error('DATABASE_URL points at Sydney production — refusing to run');
}

// Mock Stripe (payout-service initialises it at module load with STRIPE_SECRET_KEY)
vi.mock('stripe', () => ({ default: vi.fn(() => ({})) }));

// Route payout-service's prisma calls through the test client
vi.mock('@/lib/prisma', () => ({ prisma }));

// Import AFTER mocks are in place
const { buildPayout } = await import('@/lib/services/payout-service');
const { commitPayoutCompletion, getOutstandingAdjustments } = await import('@/lib/services/ledger-service');

// ─── Test provider — seeded by scripts/verify/gp64-local-seed.mjs ────────────
const PROVIDER_ID = 'cmxfowt8g0004ds3y26zs9j3u';
const ADMIN_ID    = 'cmxfowt8u0005ds3y8zzj2e45';

const cleanupPayoutIds:  string[] = [];
const cleanupTxIds:      string[] = [];
const cleanupBookingIds: string[] = [];
const cleanupLedgerIds:  string[] = [];

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function makeCompletedBooking(tag: string) {
  const start    = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);   // 5 days ago
  const end      = new Date(start.getTime() + 3_600_000);
  const checkOut = new Date(end.getTime() + 600_000);                 // well past 48h cutoff
  const b = await (prisma.booking as any).create({
    data: {
      providerId: PROVIDER_ID, status: 'COMPLETED',
      startTime: start, endTime: end,
      price: 75, platformFee: 11.25, providerPayout: 63.75, commissionRate: 0.15,
      isPaid: true, paidAt: start, checkOutTime: checkOut,
      source: 'platform',   // must not be null/offline for buildPayout eligibility
      createdBy: 'test-gp64', bookingType: 'LESSON',
      notes: `GP-6.4 test ${tag}`, originalStartTime: start,
    },
  });
  cleanupBookingIds.push(b.id);
  return b;
}

async function makeSettledTransaction(bookingId: string) {
  const tx = await (prisma.transaction as any).create({
    data: {
      bookingId, providerId: PROVIDER_ID, type: 'BOOKING_PAYMENT',
      amount: 75, platformFee: 11.25, providerPayout: 63.75, commissionRate: 0.15,
      status: 'SETTLED', processedAt: new Date(), description: 'GP-6.4 test transaction',
    },
  });
  cleanupTxIds.push(tx.id);
  return tx;
}

async function makeAdjustmentEntry(amount: number) {
  const e = await (prisma.ledgerEntry as any).create({
    data: {
      providerId: PROVIDER_ID, type: 'ADJUSTMENT', amount: -amount,
      referenceId: 'gp64-test', referenceType: 'BOOKING',
      description: 'GP-6.4 test adjustment', metadata: { postPayout: true },
    },
  });
  cleanupLedgerIds.push(e.id);
  return e;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('GP-6.4: concurrent payout adjustment recovery', () => {

  beforeAll(async () => {
    // Remove stale payouts (and their PayoutTransaction links) from prior runs —
    // their claims reduce the outstanding adjustment balance for this run.
    const stalePayouts = await (prisma.payout as any).findMany({
      where: { providerId: PROVIDER_ID },
      select: { id: true },
    });
    for (const p of stalePayouts) {
      await (prisma as any).payoutTransaction.deleteMany({ where: { payoutId: p.id } }).catch(() => {});
      await (prisma.payout as any).delete({ where: { id: p.id } }).catch(() => {});
    }
    // Remove artifacts from prior runs
    const stale = await (prisma.booking as any).findMany({
      where: { providerId: PROVIDER_ID, notes: { startsWith: 'GP-6.4 test' } },
      select: { id: true },
    });
    for (const b of stale) {
      const txs = await (prisma.transaction as any).findMany({ where: { bookingId: b.id }, select: { id: true } });
      for (const t of txs) {
        await (prisma as any).payoutTransaction.deleteMany({ where: { transactionId: t.id } }).catch(() => {});
        await (prisma.transaction as any).delete({ where: { id: t.id } }).catch(() => {});
      }
      await (prisma.booking as any).delete({ where: { id: b.id } }).catch(() => {});
    }
    await (prisma.ledgerEntry as any).deleteMany({
      where: { providerId: PROVIDER_ID, description: 'GP-6.4 test adjustment' },
    }).catch(() => {});
    await prisma.provider.update({ where: { id: PROVIDER_ID }, data: { payoutMethod: 'bank_transfer' } });
  });

  afterAll(async () => {
    for (const id of cleanupPayoutIds) {
      await (prisma as any).payoutTransaction.deleteMany({ where: { payoutId: id } }).catch(() => {});
      await (prisma.payout as any).delete({ where: { id } }).catch(() => {});
    }
    for (const id of cleanupLedgerIds) {
      await (prisma.ledgerEntry as any).delete({ where: { id } }).catch(() => {});
    }
    for (const id of cleanupTxIds) {
      await (prisma.transaction as any).delete({ where: { id } }).catch(() => {});
    }
    for (const id of cleanupBookingIds) {
      await (prisma.booking as any).delete({ where: { id } }).catch(() => {});
    }
    await prisma.$disconnect();
  });

  it('T1: $50 adjustment deducted from gross — netAmount correct', async () => {
    const booking = await makeCompletedBooking('T1');
    const tx      = await makeSettledTransaction(booking.id);
    await makeAdjustmentEntry(50);

    // gross = 63.75, adjustment = 50 → grossAfterAdj = 13.75
    // withholdingTaxRate = 0 (seed) → netAmount = 13.75
    let result: Awaited<ReturnType<typeof buildPayout>>;
    try {
      result = await buildPayout(PROVIDER_ID, ADMIN_ID, [tx.id]);
    } catch (e: any) {
      throw new Error(`buildPayout threw: ${e.message}`);
    }
    cleanupPayoutIds.push(result.payoutId);

    const payout = await (prisma.payout as any).findUnique({ where: { id: result.payoutId } });
    expect(payout, 'Payout row must exist').toBeTruthy();
    expect(Number(payout.grossAmount), 'grossAmount').toBeCloseTo(63.75, 2);
    expect(Number(payout.netAmount), 'netAmount = gross − adjustment').toBeCloseTo(13.75, 1);
  });

  it('T2: two concurrent buildPayout calls produce exactly one payout row', async () => {
    // Fresh booking+transaction with no prior payout
    const booking = await makeCompletedBooking('T2');
    const tx      = await makeSettledTransaction(booking.id);

    // Diagnostic: verify tx is eligible before the concurrent calls
    const bufferCutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const eligible = await (prisma.transaction as any).findMany({
      where: {
        id: { in: [tx.id] },
        status: { in: ['SETTLED', 'COMPLETED'] }, type: 'BOOKING_PAYMENT',
        booking: { status: 'COMPLETED', checkOutTime: { not: null, lte: bufferCutoff }, deletedAt: null, source: { not: 'offline' } },
      },
      select: { id: true },
    });
    expect(eligible.length, `tx ${tx.id} must be eligible before buildPayout`).toBe(1);

    // Both calls hash to the same SHA-256 idempotencyKey (same tx set).
    // The SERIALIZABLE isolation means the second concurrent call either:
    //   a) Finds the existing payout row via idempotency key (returned by the first),
    //   b) Gets a serialization failure, retries, and finds the tx already covered.
    // In both cases only ONE Payout row must exist for this key.
    const results = await Promise.allSettled([
      buildPayout(PROVIDER_ID, ADMIN_ID, [tx.id]),
      buildPayout(PROVIDER_ID, ADMIN_ID, [tx.id]),
    ]);

    // At least one must have succeeded
    const successes = results.filter(r => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
    expect(successes.length, 'at least one buildPayout call must succeed').toBeGreaterThanOrEqual(1);

    const firstSuccess = successes[0].value;
    cleanupPayoutIds.push(firstSuccess.payoutId);

    // If both succeeded, they must have returned the same payoutId
    if (successes.length === 2) {
      expect(successes[1].value.payoutId, 'both concurrent calls must return same payoutId').toBe(firstSuccess.payoutId);
    }

    // Exactly one Payout row for this idempotency key
    const rows = await (prisma.payout as any).findMany({ where: { idempotencyKey: firstSuccess.idempotencyKey } });
    expect(rows.length, 'exactly one Payout row for this idempotency key').toBe(1);
  });

  // ─── T3: the ACTUAL GP-6.4 race — two DIFFERENT transaction sets ────────────
  //
  // Both payouts cover the same provider with a shared $50 outstanding
  // adjustment. The claim-subtraction in getOutstandingAdjustments() must
  // ensure the adjustment is deducted EXACTLY ONCE across both payouts,
  // regardless of which build commits first.
  it('T3: two payouts with different transaction sets deduct the shared adjustment exactly once', async () => {
    // Snapshot the PlatformLedger so the test can restore it exactly
    const ledgerBefore = await (prisma.platformLedger as any).findUnique({ where: { key: 'default' } });
    const snap = (k: string) => Number(ledgerBefore?.[k] ?? 0);

    // T1's payout is still ELIGIBLE and CLAIMS $50 of the adjustment balance.
    // Complete it first so its claim converts into marking and releases the
    // balance for this test.
    const t1PayoutId = cleanupPayoutIds[0];
    const t1p = await (prisma.payout as any).findUnique({ where: { id: t1PayoutId } });
    expect(t1p, 'T1 payout must exist').toBeTruthy();
    await (prisma.payout as any).update({
      where: { id: t1PayoutId },
      data: { status: 'PROCESSING', reservedAt: new Date(), reservedAmount: t1p.netAmount },
    });
    await (prisma.platformLedger as any).update({
      where: { key: 'default' },
      data: { totalPayoutReserved: { increment: Number(t1p.netAmount) }, totalCollected: { increment: 200 } },
    });
    await commitPayoutCompletion({
      payoutId: t1PayoutId, stripeTransferId: null,
      payout: { netAmount: Number(t1p.netAmount), grossAmount: Number(t1p.grossAmount),
                taxWithheld: Number(t1p.taxWithheld), payoutRef: t1p.payoutRef,
                providerId: PROVIDER_ID },
      txCount: 1, adminUserId: ADMIN_ID, path: 'manual',
    });
    // T1's adjustment entry must now be fully marked — its claim is released
    const t1Adj = await (prisma.ledgerEntry as any).findFirst({
      where: { providerId: PROVIDER_ID, description: 'GP-6.4 test adjustment' },
      orderBy: { createdAt: 'asc' },
    });
    expect(Number((t1Adj.metadata as any).recoveredAmount), 'T1 adjustment marked 50 at commit').toBeCloseTo(50, 1);

    // ── Fresh race setup ──────────────────────────────────────────────────────
    const bookingA = await makeCompletedBooking('T3-A');
    const txA      = await makeSettledTransaction(bookingA.id);
    const bookingB = await makeCompletedBooking('T3-B');
    const txB      = await makeSettledTransaction(bookingB.id);
    await makeAdjustmentEntry(50);   // the shared adjustment for this race

    // Both builds run concurrently with DIFFERENT transaction sets.
    // grossA = grossB = 63.75, outstanding = 50, withholding = 0.
    // Whichever commits its payout row first claims the $50; the other
    // (P2034 retry or post-commit read) sees outstanding = 0 and deducts 0.
    const settled = await Promise.allSettled([
      buildPayout(PROVIDER_ID, ADMIN_ID, [txA.id]),
      buildPayout(PROVIDER_ID, ADMIN_ID, [txB.id]),
    ]);
    const ok = settled.filter(r => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
    expect(ok.length, 'both builds must succeed (different tx sets)').toBe(2);

    const pa = await (prisma.payout as any).findUnique({ where: { id: ok[0].value.payoutId } });
    const pb = await (prisma.payout as any).findUnique({ where: { id: ok[1].value.payoutId } });
    cleanupPayoutIds.push(pa.id, pb.id);

    // Invariant: the shared $50 adjustment is deducted EXACTLY ONCE.
    const deductionA = parseFloat((Number(pa.grossAmount) - Number(pa.netAmount) - Number(pa.taxWithheld)).toFixed(2));
    const deductionB = parseFloat((Number(pb.grossAmount) - Number(pb.netAmount) - Number(pb.taxWithheld)).toFixed(2));

    expect(deductionA + deductionB, 'shared adjustment deducted exactly once').toBeCloseTo(50, 1);
    expect(Math.max(deductionA, deductionB), 'one payout takes the full $50').toBeCloseTo(50, 1);
    expect(Math.min(deductionA, deductionB), 'the other takes 0').toBeCloseTo(0, 1);

    // ── Commit both and verify marking happens exactly once ─────────────────
    for (const payout of [pa, pb]) {
      await (prisma.payout as any).update({
        where: { id: payout.id },
        data: { status: 'PROCESSING', reservedAt: new Date(), reservedAmount: payout.netAmount },
      });
      await (prisma.platformLedger as any).update({
        where: { key: 'default' },
        data: { totalPayoutReserved: { increment: Number(payout.netAmount) }, totalCollected: { increment: 200 } },
      });
    }
    for (const payout of [pa, pb]) {
      await commitPayoutCompletion({
        payoutId: payout.id, stripeTransferId: null,
        payout: { netAmount: Number(payout.netAmount), grossAmount: Number(payout.grossAmount),
                  taxWithheld: Number(payout.taxWithheld), payoutRef: payout.payoutRef,
                  providerId: PROVIDER_ID },
        txCount: 1, adminUserId: ADMIN_ID, path: 'manual',
      });
    }

    // The newest adjustment entry (T3's) must be marked with exactly $50
    // — $100 would mean the race is still present.
    const t3Adj = await (prisma.ledgerEntry as any).findFirst({
      where: { providerId: PROVIDER_ID, description: 'GP-6.4 test adjustment' },
      orderBy: { createdAt: 'desc' },
    });
    expect(Number((t3Adj.metadata as any).recoveredAmount), 'recoveredAmount = 50 (once)').toBeCloseTo(50, 1);
    expect((t3Adj.metadata as any).recovered, 'entry fully recovered').toBe(true);

    // No outstanding adjustment remains
    const remaining = await getOutstandingAdjustments(PROVIDER_ID);
    const totalRemaining = remaining.reduce((s: number, a: any) => s + a.remaining, 0);
    expect(totalRemaining, 'no outstanding adjustment left').toBeCloseTo(0, 1);

    // Restore the PlatformLedger to the pre-test snapshot
    await (prisma.platformLedger as any).update({
      where: { key: 'default' },
      data: {
        totalCollected:     snap('totalCollected'),
        totalPaidOut:       snap('totalPaidOut'),
        totalReserved:      snap('totalReserved'),
        totalRefunded:      snap('totalRefunded'),
        totalTaxWithheld:   snap('totalTaxWithheld'),
        totalPayoutReserved: snap('totalPayoutReserved'),
      },
    }).catch(() => {});
  });

});
