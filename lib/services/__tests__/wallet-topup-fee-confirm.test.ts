import { describe, expect, it, vi } from 'vitest'
import {
  calculateWalletCreditExpiry,
  confirmWalletTopupInTx,
  TopupConfirmationError,
} from '@/lib/services/wallet-topup-fee'

const paymentIntentId = 'pi_confirmed123'
const walletId = 'wallet-1'
const pendingId = 'credit-1'
const piCreatedAt = Date.UTC(2025, 0, 31, 12) / 1000
const paymentSucceededAt = new Date(Date.UTC(2025, 1, 1, 9, 15, 30, 125))
const expiresAt = calculateWalletCreditExpiry(paymentSucceededAt, 12)

const piMetadata = {
  userId: 'user-1',
  walletId,
  transactionId: pendingId,
  topupAmount: '100',
  platformFee: '5',
  chargeAmount: '105',
  feePercent: '5',
}

const confirmedCredit = {
  id: pendingId,
  walletId,
  amount: 100,
  type: 'CREDIT',
  status: 'CONFIRMED',
  expiresAt,
  metadata: {
    type: 'wallet_topup',
    verifiedAmount: true,
    stripePaymentIntentId: paymentIntentId,
    topupAmount: 100,
    platformFee: 5,
    chargeAmount: 105,
    feePercent: 5,
    paymentSucceededAt: paymentSucceededAt.toISOString(),
    walletCreditValidityMonths: 12,
  },
}

const confirmedFee = {
  id: 'fee-1',
  walletId,
  amount: 5,
  type: 'PLATFORM_FEE',
  status: 'CONFIRMED',
  metadata: {
    platformFeeForPiId: paymentIntentId,
    type: 'wallet_topup_fee',
    topupWalletTxId: pendingId,
    creditAmount: 100,
    chargeAmount: 105,
    feePercent: 5,
    nonRefundable: true,
  },
}

function makeTransaction(credit: any = confirmedCredit, feeRows: any[] = [confirmedFee]) {
  const pending = {
    id: pendingId,
    walletId,
    amount: 100,
    type: 'CREDIT',
    status: 'PENDING',
    expiresAt: null,
    metadata: {
      stripePaymentIntentId: paymentIntentId,
      topupAmount: 100,
      platformFee: 5,
      chargeAmount: 105,
      feePercent: 5,
    },
  }
  const findUnique = vi.fn()
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(credit)

  return {
    tx: {
      walletTransaction: {
        findUnique,
        updateMany: vi.fn(async () => ({ count: 0 })),
        findMany: vi.fn(async () => feeRows),
        create: vi.fn(),
      },
    } as any,
  }
}

const confirmation = {
  walletId,
  paymentIntentId,
  piAmountReceived: 105,
  piMeta: piMetadata,
  pendingTxId: pendingId,
  piCreatedAt,
  paymentSucceededAt,
  getValidityMonths: async () => 12,
}

describe('wallet top-up confirmation after a concurrent confirmation', () => {
  it('rejects an invalid success timestamp before inspecting or writing records', async () => {
    const { tx } = makeTransaction()
    await expect(confirmWalletTopupInTx(tx, {
      ...confirmation,
      paymentSucceededAt: new Date(piCreatedAt * 1000 - 1),
    })).rejects.toMatchObject({ code: 'PAYMENT_SUCCESS_TIME_INVALID' })
    expect(tx.walletTransaction.findUnique).not.toHaveBeenCalled()
    expect(tx.walletTransaction.updateMany).not.toHaveBeenCalled()
  })

  it('accepts only an exact existing credit and fee', async () => {
    const { tx } = makeTransaction()
    await expect(confirmWalletTopupInTx(tx, confirmation)).resolves.toMatchObject({
      walletTxId: pendingId,
      creditAmount: 100,
      feeTxId: 'fee-1',
      feeAmount: 5,
      wasAlreadyConfirmed: true,
    })
    expect(tx.walletTransaction.create).not.toHaveBeenCalled()
  })

  it('uses the persisted success timestamp and policy after a later retry', async () => {
    const { tx } = makeTransaction()
    await expect(confirmWalletTopupInTx(tx, {
      ...confirmation,
      paymentSucceededAt: new Date(Date.UTC(2025, 2, 1)),
      getValidityMonths: async () => 18,
    })).resolves.toMatchObject({ wasAlreadyConfirmed: true, walletTxId: pendingId })
  })

  it.each([
    ['wrong credit amount', { ...confirmedCredit, amount: 99 }],
    ['wrong expiry', { ...confirmedCredit, expiresAt: new Date(expiresAt.getTime() + 1000) }],
    ['missing expiry snapshot', {
      ...confirmedCredit,
      metadata: { ...confirmedCredit.metadata, paymentSucceededAt: undefined },
    }],
    ['wrong source metadata', {
      ...confirmedCredit,
      metadata: { ...confirmedCredit.metadata, stripePaymentIntentId: 'pi_other123' },
    }],
  ])('rejects an existing confirmed credit with %s', async (_label, credit) => {
    const { tx } = makeTransaction(credit)
    let thrown: unknown
    try {
      await confirmWalletTopupInTx(tx, confirmation)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(TopupConfirmationError)
    expect(thrown).toMatchObject({ code: 'CONFIRMED_CREDIT_MISMATCH' })
    expect(tx.walletTransaction.create).not.toHaveBeenCalled()
  })

  it.each([
    ['wrong amount', { ...confirmedFee, amount: 4.99 }],
    ['wrong type', { ...confirmedFee, type: 'CREDIT' }],
    ['wrong credit source', {
      ...confirmedFee,
      metadata: { ...confirmedFee.metadata, topupWalletTxId: 'credit-other' },
    }],
  ])('rejects a fee record with %s', async (_label, fee) => {
    const { tx } = makeTransaction(confirmedCredit, [fee])
    await expect(confirmWalletTopupInTx(tx, confirmation)).rejects.toMatchObject({
      code: 'PLATFORM_FEE_MISMATCH',
    })
    expect(tx.walletTransaction.create).not.toHaveBeenCalled()
  })

  it('does not recreate a missing fee for an already-confirmed credit', async () => {
    const { tx } = makeTransaction(confirmedCredit, [])
    await expect(confirmWalletTopupInTx(tx, confirmation)).rejects.toMatchObject({
      code: 'PLATFORM_FEE_MISSING',
    })
    expect(tx.walletTransaction.create).not.toHaveBeenCalled()
  })
})
