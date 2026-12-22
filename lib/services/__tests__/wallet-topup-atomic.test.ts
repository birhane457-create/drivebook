import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  confirmWalletTopupInTx: vi.fn(),
  recordWalletCredit: vi.fn(),
  inspectWalletTopupReplay: vi.fn(),
  appendLedgerEntry: vi.fn(),
  incrementLedger: vi.fn(),
}))

vi.mock('@/lib/services/wallet-topup-fee', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/services/wallet-topup-fee')>(),
  confirmWalletTopupInTx: mocks.confirmWalletTopupInTx,
}))
vi.mock('@/lib/services/ledger-operations', () => ({
  recordWalletCredit: mocks.recordWalletCredit,
}))
vi.mock('@/lib/services/wallet-topup-replay', () => ({
  inspectWalletTopupReplay: mocks.inspectWalletTopupReplay,
}))

vi.mock('@/lib/services/ledger-service', () => ({
  appendLedgerEntry: mocks.appendLedgerEntry,
  incrementLedger: mocks.incrementLedger,
}))

import {
  confirmWalletTopupWithLedgerInTx,
  WalletTopupReplayMismatchError,
  withWalletTopupSerializableTransaction,
} from '@/lib/services/wallet-topup-atomic'
import { calculateWalletCreditExpiry } from '@/lib/services/wallet-topup-fee'

describe('wallet top-up atomic confirmation boundary', () => {
  beforeEach(() => {
    mocks.confirmWalletTopupInTx.mockReset()
    mocks.recordWalletCredit.mockReset()
    mocks.inspectWalletTopupReplay.mockReset()
    mocks.appendLedgerEntry.mockReset()
    mocks.incrementLedger.mockReset()
  })

  const confirmationInput = {
    walletId: 'wallet-1',
    paymentIntentId: 'pi_test123',
    piAmountReceived: 105,
    piMeta: { userId: 'user-1', walletId: 'wallet-1', transactionId: 'credit-1' },
    pendingTxId: 'credit-1',
    piCreatedAt: 1_800_000_000,
    paymentSucceededAt: new Date(1_800_000_000_000),
    getValidityMonths: async () => 12,
  }

  it('runs replay and write callbacks in a retryable serializable transaction', async () => {
    const tx = { transaction: 'serializable-client', $queryRaw: vi.fn(async () => []) } as any
    const run = vi.fn(async (providedTx: any) => providedTx.transaction)
    const db = {
      $transaction: vi.fn(async (callback: (providedTx: any) => Promise<unknown>, options: unknown) => {
        expect(options).toMatchObject({ isolationLevel: 'Serializable', timeout: 15000 })
        return callback(tx)
      }),
    } as any

    await expect(withWalletTopupSerializableTransaction({
      db,
      operationName: 'wallet-topup-test',
      run,
    })).resolves.toBe('serializable-client')

    expect(db.$transaction).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith(tx)
  })

  it('uses the same transaction client for credit, fee and ledger writes', async () => {
    const tx = { transaction: 'same-client', $queryRaw: vi.fn(async () => []) } as any
    mocks.inspectWalletTopupReplay.mockResolvedValue({ kind: 'PENDING', walletTransactionId: 'credit-1' })
    const result = { walletTxId: 'credit-1', creditAmount: 100, feeTxId: 'fee-1', feeAmount: 5, wasAlreadyConfirmed: false }
    mocks.confirmWalletTopupInTx.mockResolvedValue(result)
    mocks.recordWalletCredit.mockResolvedValue({ success: true })
    mocks.appendLedgerEntry.mockResolvedValue(undefined)
    mocks.incrementLedger.mockResolvedValue(undefined)

    await expect(confirmWalletTopupWithLedgerInTx({
      tx,
      confirmation: confirmationInput,
      userId: 'user-1',
      paymentIntentCurrency: 'aud',
      createdBy: 'user-1',
    })).resolves.toEqual({ ...result, exactReplay: false })

    const [confirmationTx, calledConfirmation] = mocks.confirmWalletTopupInTx.mock.calls[0]
    expect(confirmationTx).toBe(tx)
    expect(calledConfirmation).toMatchObject({
      ...confirmationInput,
      getValidityMonths: expect.any(Function),
    })
    expect(mocks.inspectWalletTopupReplay).toHaveBeenCalledWith(expect.objectContaining({
      db: tx,
      walletId: 'wallet-1',
      userId: 'user-1',
      paymentIntentId: 'pi_test123',
      paymentIntentCurrency: 'aud',
      transactionId: 'credit-1',
    }))
    expect(mocks.recordWalletCredit).toHaveBeenCalledWith(expect.objectContaining({
      walletTransactionId: 'credit-1',
      userId: 'user-1',
      amount: 100,
      stripePaymentIntentId: 'pi_test123',
      txClient: tx,
    }))
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1)
    expect(mocks.appendLedgerEntry).toHaveBeenCalledWith(expect.objectContaining({
      type: 'PAYMENT_COLLECTED',
      referenceId: 'credit-1',
      referenceType: 'TRANSACTION',
      metadata: { stripePaymentIntentId: 'pi_test123', walletTransactionId: 'credit-1' },
    }), tx)
    expect(mocks.incrementLedger).toHaveBeenCalledWith({ totalCollected: 105 }, tx)
  })

  it('propagates ledger failures so the caller transaction can roll back the wallet writes', async () => {
    const tx = { transaction: 'same-client', $queryRaw: vi.fn(async () => []) } as any
    mocks.inspectWalletTopupReplay.mockResolvedValue({ kind: 'NONE' })
    mocks.confirmWalletTopupInTx.mockResolvedValue({
      walletTxId: 'credit-1', creditAmount: 100, feeTxId: 'fee-1', feeAmount: 5, wasAlreadyConfirmed: false,
    })
    mocks.recordWalletCredit.mockRejectedValue(new Error('ledger write failed'))

    await expect(confirmWalletTopupWithLedgerInTx({
      tx,
      confirmation: confirmationInput,
      userId: 'user-1',
      paymentIntentCurrency: 'aud',
      createdBy: 'user-1',
    })).rejects.toThrow('ledger write failed')
    expect(mocks.recordWalletCredit).toHaveBeenCalledWith(expect.objectContaining({ txClient: tx }))
  })

  it('returns exact replay only after all financial effects match and performs no writes', async () => {
    const tx = { transaction: 'same-client', $queryRaw: vi.fn(async () => []) } as any
    const walletTransaction = { id: 'credit-1', amount: 100, createdAt: new Date() }
    mocks.inspectWalletTopupReplay.mockResolvedValue({
      kind: 'EXACT',
      walletTransaction,
      feeTransaction: { id: 'fee-1', amount: 5 },
    })

    await expect(confirmWalletTopupWithLedgerInTx({
      tx,
      confirmation: confirmationInput,
      userId: 'user-1',
      paymentIntentCurrency: 'aud',
      createdBy: 'user-1',
    })).resolves.toMatchObject({ exactReplay: true, walletTxId: 'credit-1', feeTxId: 'fee-1' })

    expect(mocks.confirmWalletTopupInTx).not.toHaveBeenCalled()
    expect(mocks.recordWalletCredit).not.toHaveBeenCalled()
  })

  it('confirms the exact PaymentIntent-linked legacy pending row when transactionId metadata is absent', async () => {
    const tx = { transaction: 'same-client', $queryRaw: vi.fn(async () => []) } as any
    mocks.inspectWalletTopupReplay.mockResolvedValue({ kind: 'PENDING', walletTransactionId: 'legacy-credit-1' })
    mocks.confirmWalletTopupInTx.mockResolvedValue({
      walletTxId: 'legacy-credit-1', creditAmount: 100, feeTxId: null, feeAmount: 0, wasAlreadyConfirmed: false,
    })
    mocks.recordWalletCredit.mockResolvedValue({ success: true })
    mocks.appendLedgerEntry.mockResolvedValue(undefined)
    mocks.incrementLedger.mockResolvedValue(undefined)

    await confirmWalletTopupWithLedgerInTx({
      tx,
      confirmation: { ...confirmationInput, pendingTxId: null, piMeta: { userId: 'user-1', walletId: 'wallet-1' } },
      userId: 'user-1',
      paymentIntentCurrency: 'aud',
      createdBy: 'STRIPE_WEBHOOK',
    })

    expect(mocks.confirmWalletTopupInTx).toHaveBeenCalledWith(tx, expect.objectContaining({
      pendingTxId: 'legacy-credit-1',
    }))
  })

  it('fails closed on a mismatched existing effect without creating missing effects', async () => {
    const tx = { transaction: 'same-client', $queryRaw: vi.fn(async () => []) } as any
    mocks.inspectWalletTopupReplay.mockResolvedValue({ kind: 'MISMATCH', code: 'PLATFORM_FEE_MISMATCH' })

    let thrown: unknown
    try {
      await confirmWalletTopupWithLedgerInTx({
      tx,
      confirmation: confirmationInput,
      userId: 'user-1',
      paymentIntentCurrency: 'aud',
      createdBy: 'user-1',
      })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(WalletTopupReplayMismatchError)
    expect(thrown).toMatchObject({ code: 'PLATFORM_FEE_MISMATCH' })
    expect(mocks.inspectWalletTopupReplay).toHaveBeenCalledTimes(1)

    expect(mocks.confirmWalletTopupInTx).not.toHaveBeenCalled()
    expect(mocks.recordWalletCredit).not.toHaveBeenCalled()
  })

  it('re-inspects existing effects when the transaction callback is retried', async () => {
    const tx = { transaction: 'retry-client', $queryRaw: vi.fn(async () => []) } as any
    const walletTransaction = { id: 'credit-1', amount: 100, createdAt: new Date() }
    mocks.inspectWalletTopupReplay
      .mockResolvedValueOnce({ kind: 'NONE' })
      .mockResolvedValueOnce({ kind: 'EXACT', walletTransaction, feeTransaction: { id: 'fee-1', amount: 5 } })
    mocks.confirmWalletTopupInTx.mockResolvedValue({
      walletTxId: 'credit-1', creditAmount: 100, feeTxId: 'fee-1', feeAmount: 5, wasAlreadyConfirmed: false,
    })
    mocks.recordWalletCredit.mockResolvedValue({ success: true })
    mocks.appendLedgerEntry.mockResolvedValue(undefined)
    mocks.incrementLedger.mockResolvedValue(undefined)

    let transactionAttempt = 0
    const db = {
      $transaction: vi.fn(async (callback: (providedTx: any) => Promise<unknown>) => {
        transactionAttempt += 1
        const value = await callback(tx)
        if (transactionAttempt === 1) throw new Error('40001 serialization failure')
        return value
      }),
    } as any

    const result = await withWalletTopupSerializableTransaction({
      db,
      operationName: 'wallet-topup-retry-test',
      run: (providedTx) => confirmWalletTopupWithLedgerInTx({
        tx: providedTx,
        confirmation: confirmationInput,
        userId: 'user-1',
        paymentIntentCurrency: 'aud',
        createdBy: 'user-1',
      }),
    })

    expect(result).toMatchObject({ exactReplay: true, walletTxId: 'credit-1' })
    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(mocks.inspectWalletTopupReplay).toHaveBeenCalledTimes(2)
    expect(mocks.confirmWalletTopupInTx).toHaveBeenCalledTimes(1)
    expect(mocks.recordWalletCredit).toHaveBeenCalledTimes(1)
  })

  it.each([
    'CREDIT_AMOUNT_MISMATCH',
    'CREDIT_EXPIRY_MISMATCH',
    'PLATFORM_FEE_MISMATCH',
    'WALLET_CREDIT_LEDGER_MISMATCH',
  ])('rejects a serialization retry when replay inspection finds %s', async (code) => {
    const tx = { transaction: 'retry-client', $queryRaw: vi.fn(async () => []) } as any
    mocks.inspectWalletTopupReplay
      .mockResolvedValueOnce({ kind: 'NONE' })
      .mockResolvedValueOnce({ kind: 'MISMATCH', code })
    mocks.confirmWalletTopupInTx.mockResolvedValue({
      walletTxId: 'credit-1', creditAmount: 100, feeTxId: 'fee-1', feeAmount: 5, wasAlreadyConfirmed: false,
    })
    mocks.recordWalletCredit.mockResolvedValue({ success: true })
    mocks.appendLedgerEntry.mockResolvedValue(undefined)
    mocks.incrementLedger.mockResolvedValue(undefined)

    let transactionAttempt = 0
    const db = {
      $transaction: vi.fn(async (callback: (providedTx: any) => Promise<unknown>) => {
        transactionAttempt += 1
        const value = await callback(tx)
        if (transactionAttempt === 1) throw new Error('40001 serialization failure')
        return value
      }),
    } as any

    await expect(withWalletTopupSerializableTransaction({
      db,
      operationName: 'wallet-topup-mismatch-retry-test',
      run: (providedTx) => confirmWalletTopupWithLedgerInTx({
        tx: providedTx,
        confirmation: confirmationInput,
        userId: 'user-1',
        paymentIntentCurrency: 'aud',
        createdBy: 'user-1',
      }),
    })).rejects.toMatchObject({ code })

    expect(db.$transaction).toHaveBeenCalledTimes(2)
    expect(mocks.inspectWalletTopupReplay).toHaveBeenCalledTimes(2)
    expect(mocks.confirmWalletTopupInTx).toHaveBeenCalledTimes(1)
    expect(mocks.recordWalletCredit).toHaveBeenCalledTimes(1)
  })

  it('converges concurrent browser and webhook confirmations on the first committed expiry and fee snapshot', async () => {
    let authoritative: any = null
    let transactionQueue = Promise.resolve()
    const tx = { transaction: 'shared-transaction', $queryRaw: vi.fn(async () => []) } as any
    const db = {
      $transaction: vi.fn(async (callback: (providedTx: any) => Promise<unknown>) => {
        const previous = transactionQueue
        let release!: () => void
        transactionQueue = new Promise<void>((resolve) => { release = resolve })
        await previous
        try {
          return await callback(tx)
        } finally {
          release()
        }
      }),
    } as any
    const authoritativeCredit = {
      id: 'credit-1', amount: 100, expiresAt: new Date(1_832_918_400_000),
      metadata: { paymentSucceededAt: 'first-verified-success', walletCreditValidityMonths: 12 },
    }

    mocks.inspectWalletTopupReplay.mockImplementation(async () => authoritative
      ? { kind: 'EXACT', walletTransaction: authoritative, feeTransaction: { id: 'fee-1', amount: 5 } }
      : { kind: 'NONE' })
    mocks.confirmWalletTopupInTx.mockImplementation(async (_providedTx, input) => {
      authoritative = {
        ...authoritativeCredit,
        expiresAt: calculateWalletCreditExpiry(input.paymentSucceededAt, await input.getValidityMonths()),
        metadata: {
          paymentSucceededAt: input.paymentSucceededAt.toISOString(),
          walletCreditValidityMonths: await input.getValidityMonths(),
        },
      }
      return {
        walletTxId: 'credit-1', creditAmount: 100, feeTxId: 'fee-1', feeAmount: 5,
        wasAlreadyConfirmed: false,
      }
    })
    mocks.recordWalletCredit.mockResolvedValue({ success: true })
    mocks.appendLedgerEntry.mockResolvedValue(undefined)
    mocks.incrementLedger.mockResolvedValue(undefined)

    const firstVerifiedAt = new Date(1_800_000_001_000)
    const laterVerifiedAt = new Date(1_800_000_011_000)
    const confirm = (paymentSucceededAt: Date) => withWalletTopupSerializableTransaction({
      db,
      operationName: 'wallet-topup-concurrent-convergence',
      run: (providedTx) => confirmWalletTopupWithLedgerInTx({
        tx: providedTx,
        confirmation: { ...confirmationInput, paymentSucceededAt },
        userId: 'user-1',
        paymentIntentCurrency: 'aud',
        createdBy: 'STRIPE_WEBHOOK',
      }),
    })

    const [first, second] = await Promise.all([confirm(firstVerifiedAt), confirm(laterVerifiedAt)])

    expect([first.exactReplay, second.exactReplay].sort()).toEqual([false, true])
    expect(mocks.confirmWalletTopupInTx).toHaveBeenCalledTimes(1)
    expect(mocks.recordWalletCredit).toHaveBeenCalledTimes(1)
    expect(mocks.appendLedgerEntry).toHaveBeenCalledTimes(1)
    expect(mocks.incrementLedger).toHaveBeenCalledTimes(1)
    expect(authoritative.metadata).toEqual({
      paymentSucceededAt: firstVerifiedAt.toISOString(),
      walletCreditValidityMonths: 12,
    })
    expect(authoritative.expiresAt).toEqual(calculateWalletCreditExpiry(firstVerifiedAt, 12))
    expect(mocks.inspectWalletTopupReplay).toHaveBeenCalledTimes(2)
  })
})
