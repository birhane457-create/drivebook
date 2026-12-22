import { describe, expect, it, vi } from 'vitest'
import { AccountType, buildAccount } from '@/lib/services/ledger'
import { applyBookLaterPaymentInTx, deriveBookLaterPayment, inspectBookLaterPaymentReplay } from '@/lib/services/book-later-wallet-payment'
import { inspectBookNowPaymentReplay } from '@/lib/services/book-now-payment-replay'

function bookLaterFixture() {
  const session = {
    id: 'cs_test123',
    payment_status: 'paid',
    amount_total: 10000,
    currency: 'aud',
    livemode: false,
    payment_intent: 'pi_test123',
    metadata: {
      type: 'wallet_credit', userId: 'user-1', providerId: 'provider-1',
      expectedTotal: '100', hours: '3', hourlyRate: '40', discountPct: '20',
      packagePlatformFee: '4', packageType: 'hours',
    },
  } as any
  const paymentIntent = {
    id: 'pi_test123', status: 'succeeded', amount_received: 10000, currency: 'aud', livemode: false,
    metadata: { userId: 'user-1', checkoutSessionId: 'cs_test123' },
  } as any
  const payment = deriveBookLaterPayment({
    session,
    paymentIntent,
    paymentSucceededAt: new Date('2026-12-18T10:00:00.000Z'),
    walletCreditValidityMonths: 12,
    expectedLivemode: false,
  })
  const credit = {
    id: 'credit-1', walletId: 'wallet-1', type: 'CREDIT', status: 'CONFIRMED', amount: 120,
    expiresAt: payment.expiresAt,
    metadata: {
      stripePaymentIntentId: payment.paymentIntentId,
      stripeCheckoutSessionId: payment.sessionId,
      packageType: payment.packageType,
      hoursNum: payment.hours,
      hourlyRateNum: payment.hourlyRate,
      discountPctNum: payment.discountPct,
      amountPaid: payment.amountPaid,
      packageFaceValue: payment.packageFaceValue,
      discountAmount: 24,
      drivebookPromotion: payment.drivebookPromotion,
      packagePlatformFee: payment.packagePlatformFee,
      paymentSucceededAt: payment.paymentSucceededAt.toISOString(),
      walletCreditValidityMonths: payment.walletCreditValidityMonths,
    },
  }
  const subsidy = {
    id: 'subsidy-1', walletId: 'wallet-1', type: 'PLATFORM_SUBSIDY', status: 'CONFIRMED', amount: 20,
    metadata: {
      stripePaymentIntentId: payment.paymentIntentId,
      stripeCheckoutSessionId: payment.sessionId,
      subsidyType: 'DRIVEBOOK_PROMOTION', packageFaceValue: 120, amountPaid: 100,
    },
  }
  const fee = {
    id: 'fee-1', providerId: 'provider-1', type: 'PACKAGE_FEE', status: 'SETTLED',
    stripePaymentIntentId: payment.paymentIntentId, amount: 4, platformFee: 4,
    providerPayout: 0, commissionRate: 0,
    metadata: {
      stripeCheckoutSessionId: payment.sessionId,
      idempotencyKey: `pkg-fee-checkout-${payment.sessionId}`,
      createdBy: 'STRIPE_WEBHOOK',
      packageFaceValue: 120, amountPaid: 100, discountAmount: 24,
      drivebookPromotion: 20, discountPctNum: 20, hourlyRateNum: 40, hoursNum: 3,
    },
  }
  const ledger = {
    idempotencyKey: `wallet-credit-${payment.paymentIntentId}`,
    amount: 120,
    debitAccount: buildAccount(AccountType.STRIPE_CLEARING),
    creditAccount: buildAccount(AccountType.CLIENT_WALLET, 'user-1'),
    transactionId: credit.id,
    userId: 'user-1', status: 'POSTED', entryType: 'GENERAL', currency: 'AUD',
    bookingId: null, pdaBookingId: null, pdaRefundId: null, customerId: null,
    providerId: null, payoutId: null, walletTransactionId: null,
    createdBy: 'STRIPE_WEBHOOK',
    metadata: { type: 'wallet_credit', stripePaymentIntentId: payment.paymentIntentId },
  }
  return { session, paymentIntent, payment, credit, subsidy, fee, ledger }
}

function bookLaterTx(fixture = bookLaterFixture(), overrides: Record<string, unknown> = {}) {
  return {
    clientWallet: { findUnique: vi.fn(async () => ({ id: 'wallet-1', userId: 'user-1' })) },
    walletTransaction: {
      findMany: vi.fn(async ({ where }: any) => {
        const type = where.type
        const path = where.metadata?.path?.[0]
        if (type === 'CREDIT') return [fixture.credit]
        if (type === 'PLATFORM_SUBSIDY') return fixture.payment.drivebookPromotion > 0.001 ? [fixture.subsidy] : []
        return []
      }),
      create: vi.fn(),
    },
    transaction: { findMany: vi.fn(async () => [fixture.fee]), create: vi.fn() },
    financialLedger: { findUnique: vi.fn(async () => fixture.ledger) },
    $queryRaw: vi.fn(async () => []),
    ...overrides,
  } as any
}

describe('Book Later Checkout duplicate handling', () => {
  it('recognizes an exact replay when all required package metadata is present', async () => {
    const fixture = bookLaterFixture()
    const tx = bookLaterTx(fixture)
    await expect(inspectBookLaterPaymentReplay(tx, fixture.payment)).resolves.toMatchObject({
      kind: 'EXACT', walletTransaction: fixture.credit,
    })

    const applyTx = bookLaterTx(fixture)
    const result = await applyBookLaterPaymentInTx({ tx: applyTx, payment: fixture.payment })
    expect(result.exactReplay).toBe(true)
    expect(applyTx.walletTransaction.create).not.toHaveBeenCalled()
    expect(applyTx.transaction.create).not.toHaveBeenCalled()
  })

  it('reuses the first successful confirmation expiry when a later event has a newer observation time', async () => {
    const fixture = bookLaterFixture()
    const laterPayment = deriveBookLaterPayment({
      session: fixture.session,
      paymentIntent: fixture.paymentIntent,
      paymentSucceededAt: new Date('2026-12-19T10:00:00.000Z'),
      walletCreditValidityMonths: 12,
      expectedLivemode: false,
    })
    const tx = bookLaterTx(fixture)

    await expect(inspectBookLaterPaymentReplay(tx, laterPayment)).resolves.toMatchObject({
      kind: 'EXACT', walletTransaction: fixture.credit,
    })
    const laterApplyTx = bookLaterTx(fixture)
    const laterResult = await applyBookLaterPaymentInTx({ tx: laterApplyTx, payment: laterPayment })
    expect(laterResult).toMatchObject({ exactReplay: true, walletTransaction: fixture.credit })
    expect(laterApplyTx.walletTransaction.create).not.toHaveBeenCalled()
    expect(fixture.credit.expiresAt).toEqual(fixture.payment.expiresAt)
    expect(laterPayment.expiresAt).not.toEqual(fixture.credit.expiresAt)
  })

  it('fails closed for incomplete or mismatched Book Later financial effects', async () => {
    const fixture = bookLaterFixture()
    const badCredit = { ...fixture.credit, amount: 119 }
    const tx = bookLaterTx(fixture, {
      walletTransaction: {
        findMany: vi.fn(async ({ where }: any) => where.type === 'CREDIT' ? [badCredit] : [fixture.subsidy]),
        create: vi.fn(),
      },
    })
    await expect(inspectBookLaterPaymentReplay(tx, fixture.payment)).resolves.toMatchObject({
      kind: 'MISMATCH', code: 'CREDIT_CONTENT_MISMATCH',
    })

    const noEffects = bookLaterTx(fixture, {
      walletTransaction: { findMany: vi.fn(async () => []), create: vi.fn() },
      transaction: { findMany: vi.fn(async () => []), create: vi.fn() },
      financialLedger: { findUnique: vi.fn(async () => null) },
    })
    await expect(applyBookLaterPaymentInTx({ tx: noEffects, payment: fixture.payment, allowCreate: false }))
      .rejects.toMatchObject({ code: 'RESOLVED_HOLD_WITHOUT_FINANCIAL_EFFECTS' })
    expect(noEffects.walletTransaction.create).not.toHaveBeenCalled()
  })

  it.each([
    ['hoursNum', undefined],
    ['hourlyRateNum', undefined],
    ['discountPctNum', undefined],
    ['hoursNum', 0],
    ['hourlyRateNum', Number.NaN],
    ['discountPctNum', 21],
  ])('rejects missing or invalid %s package metadata', async (key, value) => {
    const fixture = bookLaterFixture()
    const metadata = { ...(fixture.credit.metadata as any) }
    if (value === undefined) delete metadata[key]
    else metadata[key] = value
    const badCredit = { ...fixture.credit, metadata }
    const tx = bookLaterTx(fixture, {
      walletTransaction: {
        findMany: vi.fn(async ({ where }: any) => {
          if (where.type === 'CREDIT') return [badCredit]
          return fixture.payment.drivebookPromotion > 0.001 ? [fixture.subsidy] : []
        }),
        create: vi.fn(),
      },
    })

    await expect(inspectBookLaterPaymentReplay(tx, fixture.payment)).resolves.toMatchObject({
      kind: 'MISMATCH', code: 'CREDIT_CONTENT_MISMATCH',
    })
  })

  it('requires the paid Checkout Session to identify the customer, provider and PaymentIntent', () => {
    const fixture = bookLaterFixture()
    expect(() => deriveBookLaterPayment({
      session: { ...fixture.session, metadata: { ...fixture.session.metadata, providerId: '' } },
      paymentIntent: fixture.paymentIntent,
      paymentSucceededAt: fixture.payment.paymentSucceededAt,
      walletCreditValidityMonths: fixture.payment.walletCreditValidityMonths,
      expectedLivemode: false,
    })).toThrow(/PROVIDER_IDENTITY_MISSING/)
    expect(() => deriveBookLaterPayment({
      session: fixture.session,
      paymentIntent: { ...fixture.paymentIntent, id: 'pi_bad-id' },
      paymentSucceededAt: fixture.payment.paymentSucceededAt,
      walletCreditValidityMonths: fixture.payment.walletCreditValidityMonths,
      expectedLivemode: false,
    })).toThrow()
  })
})

describe('Book Now PaymentIntent duplicate handling', () => {
  function exactBookingTx() {
    const booking = {
      id: 'booking-1', providerId: 'provider-1', price: 100,
      providerPayout: 85, commissionRate: 0.15, packageTotalPaid: 0,
      packageHours: 0, isPackageBooking: false,
    }
    const transaction = {
      id: 'booking-payment-1', bookingId: 'booking-1', providerId: 'provider-1',
      type: 'BOOKING_PAYMENT', amount: 100, platformFee: 15, providerPayout: 85,
      status: 'SETTLED', stripePaymentIntentId: 'pi_booking123',
    }
    const keys = [
      ['booking-booking-1-payment', buildAccount(AccountType.CLIENT_WALLET, 'user-1'), buildAccount(AccountType.PLATFORM_ESCROW), 100],
      ['booking-booking-1-commission', buildAccount(AccountType.PLATFORM_ESCROW), buildAccount(AccountType.PLATFORM_REVENUE), 15],
      ['booking-booking-1-instructor-payout', buildAccount(AccountType.PLATFORM_ESCROW), buildAccount(AccountType.INSTRUCTOR_PAYABLE, 'provider-1'), 85],
    ] as const
    const financialRows = keys.map(([idempotencyKey, debitAccount, creditAccount, amount]) => ({
      idempotencyKey, debitAccount, creditAccount, amount, bookingId: 'booking-1',
      userId: 'user-1', providerId: 'provider-1', status: 'POSTED', entryType: 'GENERAL',
      currency: 'AUD', transactionId: null, walletTransactionId: null,
      pdaBookingId: null, pdaRefundId: null, customerId: null, payoutId: null,
    }))
    const tx = {
      transaction: { findMany: vi.fn(async () => [transaction]) },
      ledgerEntry: { findMany: vi.fn(async () => [{
        referenceId: 'booking-1', referenceType: 'BOOKING', type: 'PAYMENT_COLLECTED', amount: 100,
      }]) },
      financialLedger: {
        findMany: vi.fn(async () => financialRows),
        findUnique: vi.fn(async () => null),
      },
      clientWallet: { findUnique: vi.fn(async () => null) },
      walletTransaction: { findMany: vi.fn(async () => []) },
    }
    return { booking, financialRows, transaction, tx }
  }

  it('acknowledges an already-confirmed Book Now payment only when every expected effect matches', async () => {
    const fixture = exactBookingTx()
    await expect(inspectBookNowPaymentReplay({
      tx: fixture.tx, booking: fixture.booking, paymentIntentId: 'pi_booking123', userId: 'user-1',
    })).resolves.toMatchObject({ kind: 'EXACT' })
  })

  it('rejects partial, unexpected-type and mismatched Book Now financial effects', async () => {
    const fixture = exactBookingTx()
    fixture.financialRows[0].entryType = 'REFUND'
    await expect(inspectBookNowPaymentReplay({
      tx: fixture.tx, booking: fixture.booking, paymentIntentId: 'pi_booking123', userId: 'user-1',
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'BOOKING_FINANCIAL_LEDGER_CONTENT_MISMATCH' })

    const partial = exactBookingTx()
    partial.tx.transaction.findMany = vi.fn(async () => [{ ...partial.transaction, type: 'REFUND' }])
    await expect(inspectBookNowPaymentReplay({
      tx: partial.tx, booking: partial.booking, paymentIntentId: 'pi_booking123', userId: 'user-1',
    })).resolves.toMatchObject({ kind: 'MISMATCH', code: 'UNEXPECTED_BOOKING_TRANSACTION_TYPE' })
  })
})
