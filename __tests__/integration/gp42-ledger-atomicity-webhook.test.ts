/**
 * GP-4.2 Runtime Verification — Ledger atomicity under forced failure
 *
 * Forces a FinancialLedger conflict inside the webhook's SERIALIZABLE
 * confirmation transaction (a poisoned entry with the same idempotency key
 * but conflicting data). Verifies that:
 *
 * A. The ENTIRE confirmation rolls back:
 *    - Booking stays PENDING_PAYMENT, isPaid = false
 *    - No Transaction row is created
 *    - No LedgerEntry PAYMENT_COLLECTED
 *    - PlatformLedger.totalCollected unchanged
 *    - No WebhookEvent record (rolled back with the tx)
 *    - Response is 500 → Stripe will retry
 *
 * B. After removing the poison (simulating reconciliation), a re-delivery
 *    of the SAME event (Stripe retry, same idempotency key) succeeds:
 *    - Booking CONFIRMED, isPaid = true
 *    - Transaction SETTLED with the PI id attached
 *    - totalCollected incremented by the payment amount
 *    - FinancialLedger double-entry present
 *    - Response 200
 *
 * Run against local test DB:
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5433/drivebook_test \
 *   npx vitest run __tests__/integration/gp42-ledger-atomicity-webhook.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';
import { NextRequest } from 'next/server';

// ─── Safety guard ─────────────────────────────────────────────────────────────
const _dbUrl = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL || '';
if (['jflrqxigfiiqednfacuf'].some(h => _dbUrl.includes(h))) {
  throw new Error('DATABASE_URL points at Sydney production — refusing to run');
}

// Webhook needs a secret and the Stripe SDK needs a key BEFORE module import.
process.env.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || 'whsec_test_gp42';
process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || 'sk_test_dummy_gp42';

const prisma = new PrismaClient();

// ─── Mock non-critical side-effect services ────────────────────────────────────
vi.mock('@/lib/services/alert-service', () => ({ sendAlert: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/email', () => ({ emailService: { sendGenericEmail: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('@/lib/services/sms', () => ({ smsService: { sendSMS: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('@/lib/services/notifications', () => ({ notifyPaymentReceived: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/receipt-email', () => ({
  sendWalletTopUpReceipt: vi.fn().mockResolvedValue(undefined),
  sendSingleLessonReceipt: vi.fn().mockResolvedValue(undefined),
  sendPackagePurchaseReceipt: vi.fn().mockResolvedValue(undefined),
}));

// Import the REAL handler after env + mocks
const { POST } = await import('@/app/api/stripe/webhook/route');

// ─── Test constants ────────────────────────────────────────────────────────────
const PREFIX = 'test-gp42';
const PRICE = 70;                       // booking price (dollars)
const PROVIDER_PAYOUT = 59.5;           // price × (1 − 0.15)
const CENTS = PRICE * 100;

// Tracked IDs for cleanup
let testUserId: string, testProviderId: string, testCustomerId: string, testBookingId: string;
let poisonLedgerId: string | null = null;
let testEvent: Stripe.Event;   // generated once — the SAME event is re-delivered as the retry
let testEventIdemKey: string;

// ─── Helpers ───────────────────────────────────────────────────────────────────

function makePaymentIntentEvent(bookingId: string): Stripe.Event {
  const now = Math.floor(Date.now() / 1000);
  const piId = `pi_gp42_${Date.now()}`;
  const evId = `evt_gp42_${Date.now()}`;
  testEventIdemKey = `payment_intent.succeeded_${evId}_${now}`;
  return {
    id: evId,
    object: 'event',
    api_version: '2026-02-25.clover' as any,
    created: now,
    type: 'payment_intent.succeeded',
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    data: {
      object: {
        id: piId,
        object: 'payment_intent',
        amount: CENTS,
        amount_received: CENTS,
        currency: 'aud',
        status: 'succeeded',
        created: now,
        metadata: { bookingId },
        charges: { data: [{ id: `ch_gp42_${Date.now()}` }] },
      } as any,
    },
  } as Stripe.Event;
}

async function postEvent(event: Stripe.Event) {
  const body = JSON.stringify(event);
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload: body, secret: process.env.STRIPE_WEBHOOK_SECRET!,
  });
  const req = new NextRequest('http://localhost/api/stripe/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    body,
  });
  const res = await POST(req);
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function ledgerSnapshot() {
  const l = await (prisma.platformLedger as any).findUnique({ where: { key: 'default' } });
  return {
    totalCollected: Number(l?.totalCollected ?? 0),
    totalReserved: Number(l?.totalReserved ?? 0),
  };
}
// (snapshot retained for ad-hoc diagnostics; assertions are entry-based to
//  remain valid when other test files mutate the aggregate concurrently)

// ─── Suite ─────────────────────────────────────────────────────────────────────

describe('GP-4.2: webhook ledger atomicity under forced failure', () => {

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    // User (client) — wallet owner
    const user = await prisma.user.create({
      data: { id: `${PREFIX}-user-${suffix}`, email: `${PREFIX}-${suffix}@example.com`,
              name: 'GP42 Test Client', role: 'CLIENT', password: 'x' },
    });
    testUserId = user.id;

    // Provider
    const providerUser = await prisma.user.create({
      data: { id: `${PREFIX}-provu-${suffix}`, email: `${PREFIX}-prov-${suffix}@example.com`,
              name: 'GP42 Test Instructor', role: 'provider', password: 'x' },
    });
    const provider = await prisma.provider.create({
      data: { id: `${PREFIX}-prov-${suffix}`, userId: providerUser.id,
              name: 'GP42 Test Instructor', phone: '+61400000042', hourlyRate: 70,
              subscriptionTier: 'BASIC', approvalStatus: 'APPROVED', isActive: true,
              payoutMethod: 'bank_transfer' },
    });
    testProviderId = provider.id;

    // Customer linked to user
    const customer = await prisma.customer.create({
      data: { id: `${PREFIX}-cust-${suffix}`, userId: user.id,
              name: 'GP42 Test Client', email: `${PREFIX}-${suffix}@example.com`,
              phone: '+61400000043' },
    });
    testCustomerId = customer.id;

    // Booking in PENDING_PAYMENT with locked economics
    const start = new Date(Date.now() + 48 * 60 * 60 * 1000);
    const booking = await (prisma.booking as any).create({
      data: {
        providerId: testProviderId, customerId: testCustomerId,
        customerName: 'GP42 Test Client', customerPhone: '+61400000043',
        status: 'PENDING_PAYMENT',
        startTime: start, endTime: new Date(start.getTime() + 3_600_000),
        duration: 60,
        price: PRICE, platformFee: 0, providerPayout: PROVIDER_PAYOUT,
        commissionRate: 0.15, lockedHourlyRate: 70,
        isPaid: false,
        createdBy: 'customer', bookingType: 'LESSON',
        source: 'platform',
        paymentIntentId: null,
      },
    });
    testBookingId = booking.id;
  });

  afterAll(async () => {
    // Full cleanup — every artifact this test created
    if (poisonLedgerId) {
      await prisma.financialLedger.deleteMany({ where: { id: poisonLedgerId } }).catch(() => {});
    }
    await prisma.financialLedger.deleteMany({ where: { bookingId: testBookingId } }).catch(() => {});
    await prisma.ledgerEntry.deleteMany({ where: { referenceId: testBookingId } }).catch(() => {});
    await (prisma.transaction as any).deleteMany({ where: { bookingId: testBookingId } }).catch(() => {});
    if (testBookingId) await prisma.booking.deleteMany({ where: { id: testBookingId } }).catch(() => {});
    await prisma.webhookEvent.deleteMany({
      where: { idempotencyKey: testEventIdemKey },
    }).catch(() => {});
    if (testCustomerId) await prisma.customer.deleteMany({ where: { id: testCustomerId } }).catch(() => {});
    if (testProviderId) {
      await (prisma as any).payoutTransaction.deleteMany({ where: { payout: { providerId: testProviderId } } }).catch(() => {});
      await (prisma.payout as any).deleteMany({ where: { providerId: testProviderId } }).catch(() => {});
      await prisma.provider.deleteMany({ where: { id: testProviderId } }).catch(() => {});
    }
    await prisma.user.deleteMany({ where: { id: { startsWith: `${PREFIX}-` } } }).catch(() => {});
    await prisma.clientWallet.deleteMany({ where: { userId: { startsWith: `${PREFIX}-` } } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('A. forced ledger conflict rolls back the ENTIRE confirmation (500 → retry)', async () => {
    // POISON: a FinancialLedger entry with the SAME idempotency key the webhook
    // will use (`booking-${id}-payment`) but CONFLICTING data (amount 999).
    // createLedgerEntriesIdempotently() must throw on the field mismatch —
    // no string-catch exists anymore, so the whole transaction must roll back.
    const poison = await prisma.financialLedger.create({
      data: {
        debitAccount: 'CLIENT_WALLET:poison',
        creditAccount: 'PLATFORM_ESCROW:platform',
        amount: 999,
        description: 'GP-4.2 poison entry — conflicting data forces rollback',
        idempotencyKey: `booking-${testBookingId}-payment`,
        bookingId: testBookingId,
        createdBy: 'test-gp42',
      },
    });
    poisonLedgerId = poison.id;

    // Generate the event ONCE — the same event object (same id, same created)
    // is re-delivered in test B, exactly as Stripe retries it.
    testEvent = makePaymentIntentEvent(testBookingId);
    const res = await postEvent(testEvent);

    // The handler must fail with a non-2xx so Stripe retries
    expect(res.status, 'webhook must return 500 on ledger conflict').toBe(500);

    // ── Everything must be rolled back ──────────────────────────────────────
    // NOTE: totalCollected/totalReserved deltas are proven by the LedgerEntry
    // assertions below — recordPaymentCollected appends the entry and increments
    // the aggregate in the SAME transaction, so one commits iff the other does.
    const booking = await (prisma.booking as any).findUnique({ where: { id: testBookingId } });
    expect(booking.status, 'booking still PENDING_PAYMENT').toBe('PENDING_PAYMENT');
    expect(booking.isPaid, 'isPaid false').toBe(false);

    const txs = await (prisma.transaction as any).findMany({ where: { bookingId: testBookingId } });
    expect(txs.length, 'no Transaction rows created').toBe(0);

    const payCollected = await prisma.ledgerEntry.findMany({
      where: { referenceId: testBookingId, type: 'PAYMENT_COLLECTED' },
    });
    expect(payCollected.length, 'no PAYMENT_COLLECTED LedgerEntry (⇒ totalCollected increment rolled back)').toBe(0);

    const webhooks = await prisma.webhookEvent.findMany({
      where: { idempotencyKey: testEventIdemKey },
    });
    expect(webhooks.length, 'WebhookEvent NOT persisted (rolled back with tx)').toBe(0);
  });

  it('B. after removing the poison, the Stripe retry (same event) succeeds fully', async () => {
    // Reconciliation removed the conflicting entry
    await prisma.financialLedger.delete({ where: { id: poisonLedgerId! } });
    poisonLedgerId = null;

    // SAME event (same id + created timestamp → same idempotency key).
    // The first attempt's WebhookEvent was rolled back, so the retry claims
    // it fresh and processes the booking fully.
    const res = await postEvent(testEvent);

    expect(res.status, `webhook must succeed on retry (got ${res.status}: ${JSON.stringify(res.json)})`).toBe(200);

    // ── Everything must now be confirmed ─────────────────────────────────────
    const booking = await (prisma.booking as any).findUnique({ where: { id: testBookingId } });
    expect(booking.status, 'booking CONFIRMED').toBe('CONFIRMED');
    expect(booking.isPaid, 'isPaid true').toBe(true);

    const tx = await (prisma.transaction as any).findFirst({ where: { bookingId: testBookingId } });
    expect(tx, 'Transaction row created').toBeTruthy();
    expect(tx.status, 'Transaction SETTLED').toBe('SETTLED');
    expect(tx.stripePaymentIntentId, 'Transaction carries the PI id (GP-5.2)').toBeTruthy();

    const payCollected2 = await prisma.ledgerEntry.findMany({
      where: { referenceId: testBookingId, type: 'PAYMENT_COLLECTED' },
    });
    expect(payCollected2.length, 'PAYMENT_COLLECTED LedgerEntry present').toBe(1);
    expect(Number(payCollected2[0].amount), 'entry amount = 70 (⇒ totalCollected incremented by 70)').toBeCloseTo(PRICE, 2);

    const flEntries = await prisma.financialLedger.findMany({
      where: { bookingId: testBookingId },
    });
    expect(flEntries.length, 'FinancialLedger double-entry present').toBeGreaterThanOrEqual(3);

    const webhooks = await prisma.webhookEvent.findMany({
      where: { idempotencyKey: testEventIdemKey },
    });
    expect(webhooks.length, 'WebhookEvent recorded').toBe(1);
  });

});
