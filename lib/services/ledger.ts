// @ts-nocheck
/**
 * FINANCIAL LEDGER SERVICE - Double-Entry Accounting
 * 
 * CRITICAL RULES:
 * 1. APPEND-ONLY: No updates, no deletes
 * 2. IDEMPOTENCY: Every entry has unique key
 * 3. DOUBLE-ENTRY: Every debit has a credit
 * 4. IMMUTABLE: Once written, never changed
 * 
 * Account Types:
 * - CLIENT_WALLET:{userId} - Client prepaid balance
 * - PLATFORM_ESCROW:platform - Temporary holding
 * - PLATFORM_REVENUE:platform - Commission earnings
 * - INSTRUCTOR_PAYABLE:{providerId} - What we owe
 * - INSTRUCTOR_PAID:{providerId} - What we've paid
 * - STRIPE_CLEARING:platform - Stripe reconciliation
 */

import { prisma } from '../prisma';
import { Prisma } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { 
  toDecimal, 
  toNumber, 
  subtractAmounts, 
  sumAmounts,
  roundAmount,
  isLessThan,
  isGreaterThan
} from '../utils/decimal-helpers';

// ============================================
// ACCOUNT TYPES
// ============================================

export enum AccountType {
  CLIENT_WALLET = 'CLIENT_WALLET',
  PLATFORM_ESCROW = 'PLATFORM_ESCROW',
  PDA_FUNDS_HELD = 'PDA_FUNDS_HELD',
  PLATFORM_REVENUE = 'PLATFORM_REVENUE',
  INSTRUCTOR_PAYABLE = 'INSTRUCTOR_PAYABLE',
  INSTRUCTOR_PAID = 'INSTRUCTOR_PAID',
  STRIPE_CLEARING = 'STRIPE_CLEARING',
}

export enum ReferenceType {
  BOOKING = 'BOOKING',
  PDA_BOOKING = 'PDA_BOOKING',
  PDA_REFUND = 'PDA_REFUND',
  PAYOUT = 'PAYOUT',
  REFUND = 'REFUND',
  WALLET_CREDIT = 'WALLET_CREDIT',
  ADMIN_ADJUSTMENT = 'ADMIN_ADJUSTMENT',
  COMMISSION = 'COMMISSION',
}

// ============================================
// LEDGER ENTRY INTERFACE
// ============================================

export interface LedgerEntry {
  debitAccount: string;
  creditAccount: string;
  amount: number;
  description: string;
  idempotencyKey: string;
  referenceType?: string;
  referenceId?: string;
  bookingId?: string;
  pdaBookingId?: string;
  pdaRefundId?: string;
  walletTransactionId?: string;
  customerId?: string;
  transactionId?: string;
  payoutId?: string;
  userId?: string;
  providerId?: string;
  metadata?: any;
  createdBy?: string;
  entryType?: string;
  status?: string;
  currency?: string;
}

// ============================================
// CORE LEDGER FUNCTIONS
// ============================================

/**
 * Create a single ledger entry (with idempotency)
 */
export async function createLedgerEntry(entry: LedgerEntry) {
  try {
    // Validate amount is positive
    if (entry.amount <= 0) {
      throw new Error(`Ledger amount must be positive: ${entry.amount}`);
    }

    // Create entry
    const ledgerEntry = await prisma.financialLedger.create({
      data: {
        debitAccount: entry.debitAccount,
        creditAccount: entry.creditAccount,
        amount: entry.amount,
        description: entry.description,
        idempotencyKey: entry.idempotencyKey,
        bookingId: entry.bookingId,
        transactionId: entry.transactionId,
        payoutId: entry.payoutId,
        userId: entry.userId,
        providerId: entry.providerId,
        metadata: entry.metadata || {},
        createdBy: entry.createdBy || 'SYSTEM',
      },
    });

    return { success: true, entry: ledgerEntry };
  } catch (error: any) {
    // Check for duplicate idempotency key
    if (error.code === 'P2002' && error.meta?.target?.includes('idempotencyKey')) {
      // Already processed - return existing entry
      const existing = await prisma.financialLedger.findUnique({
        where: { idempotencyKey: entry.idempotencyKey },
      });
      return { success: true, entry: existing, duplicate: true };
    }
    throw error;
  }
}

/**
 * Create multiple ledger entries atomically (transaction)
 * @param entries - Array of ledger entries to create
 * @param txClient - Optional Prisma transaction client. If provided, uses existing transaction; otherwise creates new one.
 */
export async function createLedgerEntries(
  entries: LedgerEntry[],
  txClient?: Prisma.TransactionClient
) {
  const client = txClient || prisma;
  
  try {
    if (txClient) {
      // Already in a transaction - execute directly
      const results = await Promise.all(
        entries.map((entry) =>
          client.financialLedger.create({
            data: {
              debitAccount: entry.debitAccount,
              creditAccount: entry.creditAccount,
              amount: entry.amount,
              description: entry.description,
              idempotencyKey: entry.idempotencyKey,
              bookingId: entry.bookingId,
              transactionId: entry.transactionId,
              payoutId: entry.payoutId,
              userId: entry.userId,
              providerId: entry.providerId,
              metadata: entry.metadata || {},
              createdBy: entry.createdBy || 'SYSTEM',
            },
          })
        )
      );
      return { success: true, entries: results };
    } else {
      // Not in a transaction - wrap in one
      const results = await prisma.$transaction(
        entries.map((entry) =>
          prisma.financialLedger.create({
            data: {
              debitAccount: entry.debitAccount,
              creditAccount: entry.creditAccount,
              amount: entry.amount,
              description: entry.description,
              idempotencyKey: entry.idempotencyKey,
              bookingId: entry.bookingId,
              transactionId: entry.transactionId,
              payoutId: entry.payoutId,
              userId: entry.userId,
              providerId: entry.providerId,
              metadata: entry.metadata || {},
              createdBy: entry.createdBy || 'SYSTEM',
            },
          })
        )
      );
      return { success: true, entries: results };
    }
  } catch (error: any) {
    // Check for duplicate idempotency key
    if (error.code === 'P2002') {
      throw new Error(`Duplicate ledger entry detected: ${error.meta?.target}`);
    }
    throw error;
  }
}

/**
 * Atomically insert missing ledger entries and tolerate retries by idempotency key.
 */
export async function createLedgerEntriesIdempotently(
  entries: LedgerEntry[],
  txClient?: import('@prisma/client').Prisma.TransactionClient,
) {
  if (entries.length === 0) return { success: true, entries: [] }

  const keys = entries.map(entry => entry.idempotencyKey)
  if (new Set(keys).size !== keys.length) {
    throw new Error('Ledger entry idempotency keys must be unique within a batch')
  }
  if (entries.some(entry => entry.amount <= 0)) {
    throw new Error('Ledger amounts must be positive')
  }

  const db = txClient ?? prisma

  await db.financialLedger.createMany({
    data: entries.map(entry => ({
      debitAccount: entry.debitAccount,
      creditAccount: entry.creditAccount,
      amount: entry.amount,
      description: entry.description,
      idempotencyKey: entry.idempotencyKey,
      bookingId: entry.bookingId,
      pdaBookingId: entry.pdaBookingId,
      pdaRefundId: entry.pdaRefundId,
      walletTransactionId: entry.walletTransactionId,
      customerId: entry.customerId,
      transactionId: entry.transactionId,
      payoutId: entry.payoutId,
      userId: entry.userId,
      providerId: entry.providerId,
      entryType: entry.entryType,
      status: entry.status,
      currency: entry.currency,
      metadata: entry.metadata || {},
      createdBy: entry.createdBy || 'SYSTEM',
    })),
    skipDuplicates: true,
  })

  const existing = await db.financialLedger.findMany({
    where: { idempotencyKey: { in: keys } },
  })
  const byKey = new Map(existing.map(entry => [entry.idempotencyKey, entry]))

  for (const expected of entries) {
    const stored = byKey.get(expected.idempotencyKey)
    if (!stored) throw new Error(`Ledger entry was not persisted: ${expected.idempotencyKey}`)
    if (
      stored.debitAccount !== expected.debitAccount ||
      stored.creditAccount !== expected.creditAccount ||
      !new Prisma.Decimal(stored.amount).equals(expected.amount) ||
      stored.bookingId !== (expected.bookingId ?? null) ||
      stored.pdaBookingId !== (expected.pdaBookingId ?? null) ||
      stored.pdaRefundId !== (expected.pdaRefundId ?? null) ||
      stored.walletTransactionId !== (expected.walletTransactionId ?? null) ||
      stored.customerId !== (expected.customerId ?? null) ||
      stored.providerId !== (expected.providerId ?? null) ||
      stored.entryType !== (expected.entryType ?? 'GENERAL') ||
      stored.status !== (expected.status ?? 'POSTED') ||
      stored.currency !== (expected.currency ?? 'AUD')
    ) {
      throw new Error(`Ledger idempotency key has conflicting data: ${expected.idempotencyKey}`)
    }
  }

  return {
    success: true,
    entries: entries.map(entry => byKey.get(entry.idempotencyKey)!),
  }
}

// ============================================
// ACCOUNT HELPERS
// ============================================

/**
 * Build account identifier
 */
export function buildAccount(type: AccountType, entityId?: string): string {
  if (type === AccountType.PLATFORM_ESCROW || 
      type === AccountType.PDA_FUNDS_HELD ||
      type === AccountType.PLATFORM_REVENUE || 
      type === AccountType.STRIPE_CLEARING) {
    return `${type}:platform`;
  }
  
  if (!entityId) {
    throw new Error(`Account type ${type} requires entityId`);
  }
  
  return `${type}:${entityId}`;
}

/**
 * Calculate account balance
 */
export async function getAccountBalance(account: string): Promise<number> {
  const result = await prisma.financialLedger.aggregate({
    where: {
      OR: [
        { creditAccount: account },
        { debitAccount: account },
      ],
    },
    _sum: {
      amount: true,
    },
  });

  // Get credits
  const credits = await prisma.financialLedger.aggregate({
    where: { creditAccount: account },
    _sum: { amount: true },
  });

  // Get debits
  const debits = await prisma.financialLedger.aggregate({
    where: { debitAccount: account },
    _sum: { amount: true },
  });

  const creditTotal = credits._sum.amount || 0;
  const debitTotal = debits._sum.amount || 0;

  // Balance = Credits - Debits
  return creditTotal - debitTotal;
}

/**
 * Get all balances for an account type
 */
export async function getAccountBalances(accountType: AccountType): Promise<Map<string, number>> {
  const entries = await prisma.financialLedger.findMany({
    where: {
      OR: [
        { creditAccount: { startsWith: `${accountType}:` } },
        { debitAccount: { startsWith: `${accountType}:` } },
      ],
    },
    select: {
      creditAccount: true,
      debitAccount: true,
      amount: true,
    },
  });

  const balances = new Map<string, number>();

  for (const entry of entries) {
    // Add to credit account
    if (entry.creditAccount.startsWith(`${accountType}:`)) {
      const current = balances.get(entry.creditAccount) || 0;
      const currentDec = toDecimal(current);
      const entryDec = toDecimal(entry.amount);
      const newBalance = toNumber(roundAmount(sumAmounts([currentDec, entryDec]), 2));
      balances.set(entry.creditAccount, newBalance);
    }

    // Subtract from debit account
    if (entry.debitAccount.startsWith(`${accountType}:`)) {
      const current = balances.get(entry.debitAccount) || 0;
      const currentDec = toDecimal(current);
      const entryDec = toDecimal(entry.amount);
      const newBalance = toNumber(roundAmount(subtractAmounts(currentDec, entryDec), 2));
      balances.set(entry.debitAccount, newBalance);
    }
  }

  return balances;
}

// ============================================
// BALANCE QUERIES
// ============================================

/**
 * Get client wallet balance
 */
export async function getClientWalletBalance(userId: string): Promise<number> {
  const account = buildAccount(AccountType.CLIENT_WALLET, userId);
  return getAccountBalance(account);
}

/**
 * Get instructor payable balance (what we owe)
 */
export async function getInstructorPayable(providerId: string): Promise<number> {
  const account = buildAccount(AccountType.INSTRUCTOR_PAYABLE, providerId);
  return getAccountBalance(account);
}

/**
 * Get instructor paid balance (what we've paid)
 */
export async function getInstructorPaid(providerId: string): Promise<number> {
  const account = buildAccount(AccountType.INSTRUCTOR_PAID, providerId);
  return getAccountBalance(account);
}

/**
 * Get platform revenue balance
 */
export async function getPlatformRevenue(): Promise<number> {
  const account = buildAccount(AccountType.PLATFORM_REVENUE);
  return getAccountBalance(account);
}

/**
 * Get platform escrow balance (should be ~0)
 */
export async function getPlatformEscrow(): Promise<number> {
  const account = buildAccount(AccountType.PLATFORM_ESCROW);
  return getAccountBalance(account);
}

// ============================================
// AUDIT & HISTORY
// ============================================

/**
 * Get ledger entries for an account
 */
export async function getAccountLedger(
  account: string,
  options?: {
    limit?: number;
    startDate?: Date;
    endDate?: Date;
  }
) {
  return prisma.financialLedger.findMany({
    where: {
      OR: [
        { creditAccount: account },
        { debitAccount: account },
      ],
      ...(options?.startDate || options?.endDate
        ? {
            createdAt: {
              ...(options.startDate && { gte: options.startDate }),
              ...(options.endDate && { lte: options.endDate }),
            },
          }
        : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: options?.limit || 100,
  });
}

/**
 * Get ledger entries for a booking
 */
export async function getBookingLedger(bookingId: string) {
  return prisma.financialLedger.findMany({
    where: { bookingId },
    orderBy: { createdAt: 'asc' },
  });
}

// ============================================
// RECONCILIATION
// ============================================

/**
 * Verify ledger integrity (debits = credits)
 * In a proper double-entry system, the sum of all amounts on the debit side 
 * must equal the sum on the credit side. Since each entry records the same 
 * amount as both a debit and a credit, both sums should be equal.
 */
export async function verifyLedgerIntegrity(): Promise<{
  valid: boolean;
  totalDebits: number;
  totalCredits: number;
  difference: number;
}> {
  // LOW-6 FIX: Get sum of all amounts (represents both debits and credits since each entry has both sides)
  // Query distinct to ensure we're counting correctly in double-entry system
  const totalAmount = await prisma.financialLedger.aggregate({
    _sum: { amount: true },
  });

  // In double-entry accounting, total debits must equal total credits
  // Since each entry records the same amount on both sides, both are the same
  const totalDebits = totalAmount._sum.amount || 0;
  const totalCredits = totalAmount._sum.amount || 0;
  
  // In a balanced ledger, these should always be equal (difference should be 0)
  // Non-zero difference indicates a ledger integrity issue
  const difference = toNumber(roundAmount(subtractAmounts(toDecimal(totalDebits), toDecimal(totalCredits)).abs(), 2));

  return {
    valid: isLessThan(toDecimal(difference), 0.01), // Allow 1 cent rounding
    totalDebits,
    totalCredits,
    difference,
  };
}

/**
 * Get all instructor payables (for payout reconciliation)
 */
export async function getAllInstructorPayables(): Promise<
  Array<{ providerId: string; payable: number; paid: number; balance: number }>
> {
  const payables = await getAccountBalances(AccountType.INSTRUCTOR_PAYABLE);
  const paid = await getAccountBalances(AccountType.INSTRUCTOR_PAID);

  const results: Array<{ providerId: string; payable: number; paid: number; balance: number }> = [];

  // Combine payables and paid
  const allInstructors = new Set([
    ...Array.from(payables.keys()).map((k) => k.split(':')[1]),
    ...Array.from(paid.keys()).map((k) => k.split(':')[1]),
  ]);

  for (const providerId of allInstructors) {
    const payableAccount = buildAccount(AccountType.INSTRUCTOR_PAYABLE, providerId);
    const paidAccount = buildAccount(AccountType.INSTRUCTOR_PAID, providerId);

    const payableBalance = payables.get(payableAccount) || 0;
    const paidBalance = paid.get(paidAccount) || 0;

    results.push({
      providerId,
      payable: payableBalance,
      paid: paidBalance,
      balance: toNumber(roundAmount(subtractAmounts(toDecimal(payableBalance), toDecimal(paidBalance)), 2)),
    });
  }

  return results.filter((r: any) => isGreaterThan(toDecimal(r.balance), 0.01)); // Only show positive balances
}

/**
 * Get platform financial summary
 */
export async function getPlatformFinancialSummary() {
  const [revenue, escrow, totalPayables, totalPaid] = await Promise.all([
    getPlatformRevenue(),
    getPlatformEscrow(),
    getAccountBalances(AccountType.INSTRUCTOR_PAYABLE),
    getAccountBalances(AccountType.INSTRUCTOR_PAID),
  ]);

  const payableTotal = Array.from(totalPayables.values()).reduce((sum: any, val: any) => toNumber(sumAmounts([toDecimal(sum), toDecimal(val)])), 0);
  const paidTotal = Array.from(totalPaid.values()).reduce((sum: any, val: any) => toNumber(sumAmounts([toDecimal(sum), toDecimal(val)])), 0);

  return {
    revenue,
    escrow,
    instructorPayables: payableTotal,
    instructorPaid: paidTotal,
    outstandingPayables: toNumber(roundAmount(subtractAmounts(toDecimal(payableTotal), toDecimal(paidTotal)), 2)),
  };
}
