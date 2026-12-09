/**
 * Financial Golden Path — End-to-End Reconciliation
 *
 * Traces one complete single-lesson payment through the system and verifies
 * every financial record reconciles to the cent.
 *
 * The Stripe SDK is used in test mode (sk_test_... key from .env.local).
 * The webhook is invoked through the REAL route handler with a properly
 * signed test event — exactly the path that fires in production.
 * Everything runs against the local isolated test DB; production is never touched.
 *
 * Journey:
 *   1. Booking in PENDING_PAYMENT with locked economics (price $70, 15% commission)
 *   2. payment_intent.succeeded webhook fires
 *   3. Webhook handler: confirms booking, creates Transaction, writes both ledgers
 *   4. Reconcile: every amount ties to the cent
 *
 * Run:
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5433/drivebook_test \
 *   npx vitest run __tests__/integration/gp-e2e-payment-reconciliation.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';
import { NextRequest } from 'next/server';

// ─── Safety guard ─────────────────────────────────────────────────────────────
const _url = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL || '';
if (['jflrqxigfiiqednfacuf'].some(h => _url.includes(h))) {
  throw new Error('DATABASE_URL points at Sydney production — refusing to run');
}

// ─── Stripe test mode keys from .env.local ────────────────────────────────────
const STRIPE_SK  = process.env.STRIPE_SECRET_KEY  || '';
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';

if (!STRIPE_SK.startsWith('sk_test_')) {
  throw new Error(
    'STRIPE_SECRET_KEY is not a test-mode key (must start with sk_test_). ' +
    'Set TEST_DATABASE_URL to the local DB and confirm .env.local is loaded.',
  );
}
if (!WEBHOOK_SECRET.startsWith('whsec_')) {
  throw new Error('STRIPE_WEBHOOK_SECRET must start with whsec_');
}

// ─── Payment constants ────────────────────────────────────────────────────────
const PRICE           = 70;         // lesson price (AUD)
const COMMISSION_RATE = 0.15;       // 15% — stored as fraction in DB
const PLATFORM_FEE    = parseFloat((PRICE * COMMISSION_RATE).toFixed(2));     // 10.50
const PROVIDER_PAYOUT = parseFloat((PRICE - PLATFORM_FEE).toFixed(2));       // 59.50
const CENTS           = PRICE * 100;                                          // 7000

const prisma = new PrismaClient();

// ─── Mock non-critical side-effects ───────────────────────────────────────────
vi.mock('@/lib/services/alert-service', () => ({ sendAlert: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/email', () => ({ emailService: { sendGenericEmail: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('@/lib/services/sms', () => ({ smsService: { sendSMS: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('@/lib/services/notifications', () => ({ notifyPaymentReceived: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/receipt-email', () => ({
  sendWalletTopUpReceipt: vi.fn().mockResolvedValue(undefined),
  sendSingleLessonReceipt: vi.fn().mockResolvedValue(undefined),
  sendPackagePurchaseReceipt: vi.fn().mockResolvedValue(undefined),
}));

// Use REAL Stripe SDK — this is what creates the proper webhook signature
// and also lets us call stripe.paymentIntents.create in a future live-call
// extension of this test. For now we construct the event structure manually
// (matching exactly what Stripe sends) and sign it.

const { POST } = await import('@/app/api/stripe/webhook/route');

// ─── Tracking ─────────────────────────────────────────────────────────────────
const PREFIX = 'test-e2e';
let testProviderUserId: string;
let testProviderId: string;
let testCustomerId: string;
let testBookingId: string;
let testEventIdemKey: string;
let testPiId: string;

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function postWebhookEvent(event: Stripe.Event) {
  const body = JSON.stringify(event);
  const sig  = Stripe.webhooks.generateTestHeaderString({ payload: body, secret: WEBHOOK_SECRET });
  const req  = new NextRequest('http://localhost/api/stripe/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': sig },
    body,
  });
  const res  = await POST(req);
  return { status: res.status, json: await res.json().catch(() => null) };
}

function buildPaymentIntentSucceededEvent(bookingId: string): Stripe.Event {
  const now = Math.floor(Date.now() / 1000);
  const evId = `evt_${PREFIX}_${Date.now()}`;
  testPiId   = `pi_${PREFIX}_${Date.now()}`;
  testEventIdemKey = `payment_intent.succeeded_${evId}_${now}`;

  return {
    id: evId, object: 'event',
    api_version: '2026-02-25.clover' as any,
    created: now,
    type: 'payment_intent.succeeded',
    livemode: false, pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    data: {
      object: {
        id: testPiId, object: 'payment_intent',
        amount: CENTS, amount_received: CENTS,
        currency: 'aud', status: 'succeeded', created: now,
        metadata: { bookingId },
        charges: { data: [{ id: `ch_${PREFIX}_${Date.now()}` }] },
      } as any,
    },
  } as Stripe.Event;
}

// ─── Suite ────────────────────────────────────────────────────────────────────

describe('Financial golden path — end-to-end reconciliation', () => {

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const provUser = await prisma.user.create({
      data: { id: `${PREFIX}-provu-${suffix}`, email: `${PREFIX}-prov-${suffix}@e2e.test`,
              name: 'E2E Instructor', role: 'provider', password: 'x' },
    });
    testProviderUserId = provUser.id;

    const prov = await prisma.provider.create({
      data: { id: `${PREFIX}-prov-${suffix}`, userId: provUser.id,
              name: 'E2E Instructor', phone: '+61400000099', hourlyRate: 70,
              subscriptionTier: 'BASIC', approvalStatus: 'APPROVED', isActive: true,
              payoutMethod: 'bank_transfer' },
    });
    testProviderId = prov.id;

    const clientUser = await prisma.user.create({
      data: { id: `${PREFIX}-user-${suffix}`, email: `${PREFIX}-${suffix}@e2e.test`,
              name: 'E2E Student', role: 'CLIENT', password: 'x' },
    });

    const customer = await prisma.customer.create({
      data: { id: `${PREFIX}-cust-${suffix}`, userId: clientUser.id,
              name: 'E2E Student', email: `${PREFIX}-${suffix}@e2e.test`, phone: '+61400000098' },
    });
    testCustomerId = customer.id;

    const start = new Date(Date.now() + 72 * 60 * 60 * 1000);
    const booking = await (prisma.booking as any).create({
      data: {
        providerId: testProviderId, customerId: testCustomerId,
        customerName: 'E2E Student', customerPhone: '+61400000098',
        status: 'PENDING_PAYMENT',
        startTime: start, endTime: new Date(start.getTime() + 3_600_000), duration: 60,
        // Locked economics — commission must not be re-read from live tier
        price: PRICE, platformFee: 0, providerPayout: PROVIDER_PAYOUT,
        commissionRate: COMMISSION_RATE, lockedHourlyRate: PRICE,
        isPaid: false, createdBy: 'customer', bookingType: 'LESSON', source: 'platform',
      },
    });
    testBookingId = booking.id;
  });

  afterAll(async () => {
    await prisma.financialLedger.deleteMany({ where: { bookingId: testBookingId } }).catch(() => {});
    await prisma.ledgerEntry.deleteMany({ where: { referenceId: testBookingId } }).catch(() => {});
    await (prisma.transaction as any).deleteMany({ where: { bookingId: testBookingId } }).catch(() => {});
    await (prisma.booking as any).deleteMany({ where: { id: testBookingId } }).catch(() => {});
    await prisma.webhookEvent.deleteMany({ where: { idempotencyKey: testEventIdemKey } }).catch(() => {});
    await prisma.customer.deleteMany({ where: { id: testCustomerId } }).catch(() => {});
    await prisma.provider.deleteMany({ where: { id: testProviderId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { startsWith: `${PREFIX}-` } } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('webhook processes payment and all financial records reconcile to the cent', async () => {
    const event = buildPaymentIntentSucceededEvent(testBookingId);
    const { status, json } = await postWebhookEvent(event);
    expect(status, `webhook must return 200 (got ${status}: ${JSON.stringify(json)})`).toBe(200);

    // ── 1. Booking confirmed ───────────────────────────────────────────────────
    const booking = await (prisma.booking as any).findUnique({ where: { id: testBookingId } });
    expect(booking.status, 'booking CONFIRMED').toBe('CONFIRMED');
    expect(booking.isPaid, 'isPaid true').toBe(true);

    // ── 2. Transaction created with locked economics ───────────────────────────
    const tx = await (prisma.transaction as any).findFirst({
      where: { bookingId: testBookingId, type: 'BOOKING_PAYMENT' },
    });
    expect(tx, 'Transaction row exists').toBeTruthy();
    expect(tx.status, 'Transaction SETTLED').toBe('SETTLED');
    expect(tx.stripePaymentIntentId, 'PI id on Transaction (GP-5.2)').toBe(testPiId);

    // Economics locked at build time — not from live tier
    // GP-5.1: check-out / webhook backfills never re-read the tier rate
    const txAmount    = Number(tx.amount);
    const txFee       = Number(tx.platformFee);
    const txPayout    = Number(tx.providerPayout);
    const txRate      = Number(tx.commissionRate);

    expect(txAmount).toBeCloseTo(PRICE, 2);
    expect(txFee).toBeCloseTo(PLATFORM_FEE, 2);
    expect(txPayout).toBeCloseTo(PROVIDER_PAYOUT, 2);
    expect(txRate).toBeCloseTo(COMMISSION_RATE, 4);

    // Accounting identity: amount = fee + payout
    expect(txFee + txPayout, 'fee + payout = amount').toBeCloseTo(txAmount, 2);

    // ── 3. PlatformLedger increments (GP-4.2: in-tx, so entry = proof) ────────
    const payCollected = await prisma.ledgerEntry.findFirst({
      where: { referenceId: testBookingId, type: 'PAYMENT_COLLECTED' },
    });
    expect(payCollected, 'PAYMENT_COLLECTED LedgerEntry exists').toBeTruthy();
    // Amount in LedgerEntry = full Stripe collected amount
    expect(Number(payCollected!.amount), 'PAYMENT_COLLECTED amount = $70').toBeCloseTo(PRICE, 2);

    // ── 4. FinancialLedger double-entry (GP-4.2 idempotency key proof) ─────────
    // Three entries: CLIENT_WALLET → PLATFORM_ESCROW, PLATFORM_ESCROW → REVENUE, PLATFORM_ESCROW → INSTRUCTOR_PAYABLE
    const flEntries = await prisma.financialLedger.findMany({
      where: { bookingId: testBookingId },
      orderBy: { createdAt: 'asc' },
    });
    expect(flEntries.length, 'FinancialLedger has 3 double-entry rows').toBeGreaterThanOrEqual(3);

    // Find the debit entry (student pays)
    const paymentEntry = flEntries.find((e: any) => e.idempotencyKey.includes('-payment'));
    expect(paymentEntry, 'booking-payment entry present').toBeTruthy();
    expect(Number(paymentEntry!.amount), 'payment entry amount = $70').toBeCloseTo(PRICE, 2);

    // Find the commission entry
    const commissionEntry = flEntries.find((e: any) => e.idempotencyKey.includes('-commission'));
    expect(commissionEntry, 'commission entry present').toBeTruthy();
    expect(Number(commissionEntry!.amount), 'commission = $10.50').toBeCloseTo(PLATFORM_FEE, 2);

    // Find the instructor payout entry
    const instructorEntry = flEntries.find((e: any) => e.idempotencyKey.includes('-instructor-payout'));
    expect(instructorEntry, 'instructor-payout entry present').toBeTruthy();
    expect(Number(instructorEntry!.amount), 'instructor payout = $59.50').toBeCloseTo(PROVIDER_PAYOUT, 2);

    // Reconciliation identity: commission + payout = payment
    expect(
      Number(commissionEntry!.amount) + Number(instructorEntry!.amount),
      'commission + payout = total payment',
    ).toBeCloseTo(Number(paymentEntry!.amount), 2);

    // ── 5. WebhookEvent recorded (idempotency guard works) ────────────────────
    const webhooks = await prisma.webhookEvent.findMany({
      where: { idempotencyKey: testEventIdemKey },
    });
    expect(webhooks.length, 'exactly one WebhookEvent').toBe(1);

    // ── 6. Idempotency — re-delivering the same event must be a no-op ─────────
    const retry = await postWebhookEvent(event);
    expect(retry.status, 'second delivery returns 200 (duplicate)').toBe(200);

    const bookingAfterRetry = await (prisma.booking as any).findUnique({ where: { id: testBookingId } });
    expect(bookingAfterRetry.status, 'booking still CONFIRMED after retry').toBe('CONFIRMED');

    const txCountAfterRetry = await (prisma.transaction as any).count({ where: { bookingId: testBookingId } });
    expect(txCountAfterRetry, 'no duplicate Transaction rows after retry').toBe(1);

    // ── 7. Summary printout ───────────────────────────────────────────────────
    console.log('\n✅ Financial reconciliation — to the cent:');
    console.log(`   Stripe collected:    $${PRICE.toFixed(2)}`);
    console.log(`   Commission (15%):    $${PLATFORM_FEE.toFixed(2)}`);
    console.log(`   Provider payout:     $${PROVIDER_PAYOUT.toFixed(2)}`);
    console.log(`   Commission + payout: $${(PLATFORM_FEE + PROVIDER_PAYOUT).toFixed(2)} (must = $${PRICE.toFixed(2)})`);
    console.log(`   Transaction PI:      ${testPiId}`);
    console.log(`   FinancialLedger rows: ${flEntries.length}`);
  });

});
