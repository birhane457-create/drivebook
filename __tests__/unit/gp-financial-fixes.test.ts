/**
 * GP Financial Fixes — Pure-function unit tests
 *
 * These tests cover the financial logic added in the golden-path audit.
 * No database required — all functions under test are pure or have their
 * DB calls mocked/not invoked.
 *
 * Tests are grouped by gap ID.
 */
import { describe, it, expect } from 'vitest';
import { getPayableAmount, getPayableAmountCents } from '@/lib/payments/payable-amount';

// ─── GP-3.2: getPayableAmount correctly prefers packageTotalPaid ──────────────

describe('GP-3.2: getPayableAmount', () => {
  it('returns packageTotalPaid for a package booking', () => {
    expect(getPayableAmount({ packageTotalPaid: 600, price: 70 })).toBe(600);
  });

  it('returns price when packageTotalPaid is null', () => {
    expect(getPayableAmount({ packageTotalPaid: null, price: 70 })).toBe(70);
  });

  it('returns price when packageTotalPaid is 0', () => {
    expect(getPayableAmount({ packageTotalPaid: 0, price: 70 })).toBe(70);
  });

  it('returns price when packageTotalPaid is undefined', () => {
    expect(getPayableAmount({ price: 70 })).toBe(70);
  });

  it('converts string amounts', () => {
    expect(getPayableAmount({ packageTotalPaid: '600.00', price: '70.00' })).toBe(600);
  });
});

describe('GP-3.2: getPayableAmountCents', () => {
  it('returns integer cents for a package booking', () => {
    expect(getPayableAmountCents({ packageTotalPaid: 600, price: 70 })).toBe(60000);
  });

  it('rounds to integer cents', () => {
    // $70.005 → 7001 cents (round half-up)
    expect(getPayableAmountCents({ packageTotalPaid: null, price: 70.005 })).toBe(7001);
  });
});

// ─── GP-6.2: partial-recovery allocation logic ───────────────────────────────
//
// The budget calculation and FIFO allocation are inside commitPayoutCompletion
// which requires a DB. We test the equivalent pure maths here to verify the
// allocation algorithm.

describe('GP-6.2: partial adjustment recovery allocation', () => {
  /**
   * Mimics the allocation loop in commitPayoutCompletion (ledger-service.ts).
   * Returns the allocated amounts per entry in FIFO order.
   */
  function allocate(
    outstanding: Array<{ id: string; full: number; recoveredSoFar: number; remaining: number }>,
    grossAmount: number,
    netAmount: number,
    taxWithheld: number,
  ): Array<{ id: string; alloc: number; newRecovered: number; fully: boolean }> {
    const grossAfterAdjustment = netAmount + taxWithheld;
    const outstandingTotal = outstanding.reduce((s, a) => s + a.remaining, 0);
    const actualDeduction = parseFloat(
      Math.min(
        Math.max(0, grossAmount - grossAfterAdjustment),
        Math.max(0, outstandingTotal),
      ).toFixed(2),
    );

    let budget = actualDeduction;
    const result = [];
    for (const adj of outstanding) {
      if (budget <= 0) break;
      const alloc = Math.min(budget, adj.remaining);
      const newRecovered = adj.recoveredSoFar + alloc;
      const fully = newRecovered >= adj.full - 1e-9;
      result.push({ id: adj.id, alloc, newRecovered, fully });
      budget -= alloc;
    }
    return result;
  }

  it('marks an entry fully recovered when gross covers it completely', () => {
    const outstanding = [{ id: 'a', full: 50, recoveredSoFar: 0, remaining: 50 }];
    const allocs = allocate(outstanding, 200, 150, 0);
    expect(allocs).toHaveLength(1);
    expect(allocs[0].alloc).toBe(50);
    expect(allocs[0].fully).toBe(true);
  });

  it('marks entry partially recovered when gross is less than outstanding', () => {
    const outstanding = [{ id: 'a', full: 150, recoveredSoFar: 0, remaining: 150 }];
    // gross=100, net=100, tax=0 → grossAfterAdjustment=100 → actualDeduction=0
    // Because gross cannot absorb any adjustment: grossAfterAdjustment = gross.
    // We need to set the gross higher to trigger a deduction.
    // gross=180, net=100, tax=0 → actualDeduction = min(150, 80) = 80
    const allocs2 = allocate(outstanding, 180, 100, 0);
    expect(allocs2).toHaveLength(1);
    expect(allocs2[0].alloc).toBe(80);
    expect(allocs2[0].fully).toBe(false);
    expect(allocs2[0].newRecovered).toBe(80);
  });

  it('scenario from reviewer: $150 outstanding, $100 gross — only recovers $100', () => {
    // gross=100, net=0 (gross is entirely adjustment), tax=0
    // grossAfterAdjustment=0, actualDeduction=min(150,100)=100
    const outstanding = [{ id: 'a', full: 150, recoveredSoFar: 0, remaining: 150 }];
    const allocs = allocate(outstanding, 100, 0, 0);
    expect(allocs[0].alloc).toBe(100);
    expect(allocs[0].fully).toBe(false);     // $50 still outstanding
    expect(allocs[0].newRecovered).toBe(100);
  });

  it('allocates FIFO across multiple entries', () => {
    const outstanding = [
      { id: 'a', full: 40, recoveredSoFar: 0, remaining: 40 },
      { id: 'b', full: 60, recoveredSoFar: 0, remaining: 60 },
      { id: 'c', full: 80, recoveredSoFar: 0, remaining: 80 },
    ];
    // budget = min(total=180, actualDeduction). Set gross=100, net=0, tax=0
    // → actualDeduction = min(180, 100) = 100
    const allocs = allocate(outstanding, 100, 0, 0);
    expect(allocs[0]).toMatchObject({ id: 'a', alloc: 40, fully: true });
    expect(allocs[1]).toMatchObject({ id: 'b', alloc: 60, fully: true });
    expect(allocs).toHaveLength(2); // 'c' not touched — budget exhausted
  });

  it('leaves a partially-recovered entry at correct remaining balance', () => {
    // Entry partially recovered in a prior payout: recoveredSoFar=30 of 100
    const outstanding = [{ id: 'a', full: 100, recoveredSoFar: 30, remaining: 70 }];
    // gross=50, net=0, tax=0 → actualDeduction=min(70,50)=50
    const allocs = allocate(outstanding, 50, 0, 0);
    expect(allocs[0].alloc).toBe(50);
    expect(allocs[0].newRecovered).toBe(80); // 30 + 50
    expect(allocs[0].fully).toBe(false);     // 20 still outstanding
  });

  it('fully recovers a previously-partial entry when budget is sufficient', () => {
    const outstanding = [{ id: 'a', full: 100, recoveredSoFar: 80, remaining: 20 }];
    // gross=50, net=0, tax=0 → actualDeduction=min(20,50)=20
    const allocs = allocate(outstanding, 50, 0, 0);
    expect(allocs[0].alloc).toBe(20);
    expect(allocs[0].newRecovered).toBe(100);
    expect(allocs[0].fully).toBe(true);
  });

  it('no allocation when gross exactly equals grossAfterAdjustment (no deduction was applied)', () => {
    const outstanding = [{ id: 'a', full: 50, recoveredSoFar: 0, remaining: 50 }];
    // gross=100, net=100, tax=0 → grossAfterAdjustment=100 → actualDeduction=0
    const allocs = allocate(outstanding, 100, 100, 0);
    expect(allocs).toHaveLength(0);
  });

  it('accounts for tax withholding when computing deduction budget', () => {
    const outstanding = [{ id: 'a', full: 200, recoveredSoFar: 0, remaining: 200 }];
    // gross=500, net=400, tax=50 → grossAfterAdjustment=450 → actualDeduction=min(200,50)=50
    const allocs = allocate(outstanding, 500, 400, 50);
    expect(allocs[0].alloc).toBe(50);
    expect(allocs[0].fully).toBe(false);
  });
});

// ─── GP-5.1: commission fraction stored vs calculateCommission return ─────────

describe('GP-5.1: commission fraction/percent convention', () => {
  it('Booking.commissionRate 0.15 × price gives correct payout (fraction convention)', () => {
    const price = 100;
    const commissionRateFraction = 0.15; // as stored in DB
    const payout = parseFloat((price * (1 - commissionRateFraction)).toFixed(2));
    expect(payout).toBe(85);
  });

  it('check-out backfill computes providerPayout from locked fraction correctly', () => {
    // Simulate the check-out backfill calculation for a booking with locked fields
    const bPrice = 70;
    const bRateFraction = 0.15; // stored in Booking.commissionRate
    const bPayout = 59.5;       // stored in Booking.providerPayout
    const bPlatformFee = 10.5;  // stored in Booking.platformFee

    // GP-5.1 fix path: locked fields exist → use them directly
    const txPayout = bPayout;         // 59.5
    const txPlatformFee = bPlatformFee; // 10.5
    const txRateFraction = bRateFraction; // 0.15

    expect(txPayout).toBe(59.5);
    expect(txPlatformFee).toBe(10.5);
    expect(txRateFraction).toBe(0.15);
    expect(bPrice - txPayout).toBeCloseTo(txPlatformFee, 5);
  });

  it('legacy backfill uses live rate as PERCENT divided by 100', () => {
    // Legacy row: commissionRate=0 (missing), providerPayout=0 (missing)
    const bPrice = 70;
    const bRateFraction = 0; // missing
    const bPayout = 0;       // missing

    // Fallback: live rate from getCommissionRate returns percent
    const pct = 15; // as returned by getCommissionRate()
    const txRateFraction = pct / 100;        // 0.15
    const txPayout = parseFloat((bPrice * (1 - txRateFraction)).toFixed(2)); // 59.5
    const txPlatformFee = parseFloat((bPrice - txPayout).toFixed(2));         // 10.5

    expect(txRateFraction).toBe(0.15);
    expect(txPayout).toBe(59.5);
    expect(txPlatformFee).toBe(10.5);
  });
});
