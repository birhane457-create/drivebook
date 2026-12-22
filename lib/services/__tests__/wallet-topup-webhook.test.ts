import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ confirmWalletTopupWithLedgerInTx: vi.fn() }))

vi.mock('@/lib/services/wallet-topup-atomic', () => ({
  confirmWalletTopupWithLedgerInTx: mocks.confirmWalletTopupWithLedgerInTx,
}))

import { confirmWalletTopupPaymentIntentInTx } from '@/lib/services/wallet-topup-webhook'

describe('wallet top-up webhook source verification', () => {
  const paymentIntent = {
    id: 'pi_test123',
    status: 'succeeded',
    amount_received: 10500,
    currency: 'aud',
    created: 1_800_000_000,
    metadata: {
      transactionId: 'credit-1',
      walletId: 'wallet-1',
      userId: 'user-1',
      stripePaymentIntentId: 'pi_test123',
      type: 'wallet_purchase',
      topupAmount: '100.00',
      platformFee: '5.00',
      chargeAmount: '105.00',
      feePercent: '5.00',
    },
  }
  const pendingCredit = {
    id: 'credit-1', walletId: 'wallet-1', type: 'CREDIT', status: 'PENDING',
    metadata: { stripePaymentIntentId: 'pi_test123' },
  }
  const confirmedCredit = { ...pendingCredit, status: 'CONFIRMED' }
  const confirmation = {
    walletTxId: 'credit-1', creditAmount: 100, feeTxId: 'fee-1', feeAmount: 5,
    wasAlreadyConfirmed: false, exactReplay: false,
  }
  const confirmedResult = {
    confirmation,
    confirmedTransaction: confirmedCredit,
    userEmail: 'customer@example.test',
  }

  function fakeTx(source = pendingCredit, ownerUserId = 'user-1') {
    return {
      walletTransaction: {
        findUnique: vi.fn()
          .mockResolvedValueOnce(source)
          .mockResolvedValueOnce(confirmedCredit),
      },
      clientWallet: { findUnique: vi.fn(async () => ({ id: 'wallet-1', userId: ownerUserId })) },
      user: { findUnique: vi.fn(async () => ({ email: 'customer@example.test' })) },
    }
  }

  beforeEach(() => mocks.confirmWalletTopupWithLedgerInTx.mockReset())

  it('confirms a pending wallet credit through the shared atomic confirmation service', async () => {
    const tx = fakeTx()
    mocks.confirmWalletTopupWithLedgerInTx.mockResolvedValue(confirmation)

    await expect(confirmWalletTopupPaymentIntentInTx({
      tx,
      paymentIntent,
      paymentSucceededAt: new Date(1_800_000_001_000),
      walletCreditValidityMonths: 12,
    })).resolves.toEqual(confirmedResult)

    expect(mocks.confirmWalletTopupWithLedgerInTx).toHaveBeenCalledWith(expect.objectContaining({
      tx,
      userId: 'user-1',
      paymentIntentCurrency: 'aud',
      confirmation: expect.objectContaining({
        walletId: 'wallet-1',
        paymentIntentId: 'pi_test123',
        pendingTxId: 'credit-1',
        piAmountReceived: 105,
        piCreatedAt: 1_800_000_000,
      }),
    }))
  })

  it('allows a webhook after browser confirmation to reuse the exact persisted credit', async () => {
    const tx = fakeTx(confirmedCredit)
    const exactReplay = { ...confirmation, wasAlreadyConfirmed: true, exactReplay: true }
    mocks.confirmWalletTopupWithLedgerInTx.mockResolvedValue(exactReplay)

    await expect(confirmWalletTopupPaymentIntentInTx({
      tx,
      paymentIntent,
      paymentSucceededAt: new Date(1_800_000_010_000),
      walletCreditValidityMonths: 12,
    })).resolves.toMatchObject({ confirmation: exactReplay, confirmedTransaction: confirmedCredit })

    expect(mocks.confirmWalletTopupWithLedgerInTx).toHaveBeenCalledTimes(1)
    expect(tx.walletTransaction.findUnique).toHaveBeenCalledTimes(2)
  })

  it('preserves the constrained pre-policy no-transactionId fallback', async () => {
    const tx = {
      walletTransaction: { findUnique: vi.fn(async () => confirmedCredit) },
      clientWallet: { findUnique: vi.fn(async () => ({ id: 'wallet-1', userId: 'user-1' })) },
      user: { findUnique: vi.fn(async () => ({ email: 'customer@example.test' })) },
    }
    const legacyConfirmation = { ...confirmation, exactReplay: true, wasAlreadyConfirmed: true }
    mocks.confirmWalletTopupWithLedgerInTx.mockResolvedValue(legacyConfirmation)
    const legacyIntent = {
      ...paymentIntent,
      id: 'pi_legacy123',
      created: 1_790_000_000,
      metadata: { walletId: 'wallet-1', userId: 'user-1', type: 'wallet_purchase' },
    }

    await expect(confirmWalletTopupPaymentIntentInTx({
      tx,
      paymentIntent: legacyIntent,
      paymentSucceededAt: new Date(1_800_000_000_000),
      walletCreditValidityMonths: 12,
    })).resolves.toMatchObject({ confirmation: legacyConfirmation })
    expect(mocks.confirmWalletTopupWithLedgerInTx).toHaveBeenCalledWith(expect.objectContaining({
      confirmation: expect.objectContaining({ pendingTxId: null }),
    }))
  })

  it.each([
    ['wrong source PaymentIntent', { ...pendingCredit, metadata: { stripePaymentIntentId: 'pi_other123' } }, 'user-1'],
    ['wrong wallet', { ...pendingCredit, walletId: 'wallet-2' }, 'user-1'],
    ['wrong owner', pendingCredit, 'user-2'],
  ])('rejects %s before financial confirmation', async (_label, source, ownerUserId) => {
    const tx = fakeTx(source as typeof pendingCredit, ownerUserId as string)
    await expect(confirmWalletTopupPaymentIntentInTx({
      tx,
      paymentIntent,
      paymentSucceededAt: new Date(1_800_000_001_000),
      walletCreditValidityMonths: 12,
    })).rejects.toThrow()
    expect(mocks.confirmWalletTopupWithLedgerInTx).not.toHaveBeenCalled()
  })

  it('rejects incomplete source metadata, invalid status and malformed PaymentIntent IDs', async () => {
    const tx = fakeTx()
    await expect(confirmWalletTopupPaymentIntentInTx({
      tx,
      paymentIntent: { ...paymentIntent, metadata: { ...paymentIntent.metadata, transactionId: '' } },
      paymentSucceededAt: new Date(1_800_000_001_000),
      walletCreditValidityMonths: 12,
    })).rejects.toThrow(/source metadata/)
    const missingNewFormatSource = { ...paymentIntent, metadata: { ...paymentIntent.metadata } }
    delete (missingNewFormatSource.metadata as any).transactionId
    await expect(confirmWalletTopupPaymentIntentInTx({
      tx,
      paymentIntent: missingNewFormatSource,
      paymentSucceededAt: new Date(1_800_000_001_000),
      walletCreditValidityMonths: 12,
    })).rejects.toThrow(/no transaction source identity/)
    await expect(confirmWalletTopupPaymentIntentInTx({
      tx,
      paymentIntent: { ...paymentIntent, status: 'processing' },
      paymentSucceededAt: new Date(1_800_000_001_000),
      walletCreditValidityMonths: 12,
    })).rejects.toThrow(/not succeeded/)
    await expect(confirmWalletTopupPaymentIntentInTx({
      tx,
      paymentIntent: { ...paymentIntent, id: 'pi_bad-id' },
      paymentSucceededAt: new Date(1_800_000_001_000),
      walletCreditValidityMonths: 12,
    })).rejects.toThrow()
    expect(mocks.confirmWalletTopupWithLedgerInTx).not.toHaveBeenCalled()
  })
})
