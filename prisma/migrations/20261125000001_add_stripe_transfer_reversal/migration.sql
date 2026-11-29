-- CreateTable
CREATE TABLE "StripeTransferReversal" (
    "id" TEXT NOT NULL,
    "stripeReversalId" TEXT NOT NULL,
    "stripeTransferId" TEXT NOT NULL,
    "stripeAccountId" TEXT,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'AUD',
    "reversalType" TEXT,
    "reason" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedAt" TIMESTAMP(3) NOT NULL,
    "balanceTransactionId" TEXT,
    "sourceTransactionId" TEXT,
    "payoutId" TEXT,
    "ledgerAdjustmentApplied" BOOLEAN NOT NULL DEFAULT false,
    "adminReviewed" BOOLEAN NOT NULL DEFAULT false,
    "adminReviewedBy" TEXT,
    "adminReviewedAt" TIMESTAMP(3),
    "adminNotes" TEXT,
    "metadata" JSONB,

    CONSTRAINT "StripeTransferReversal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StripeTransferReversal_stripeReversalId_key" ON "StripeTransferReversal"("stripeReversalId");

-- CreateIndex
CREATE INDEX "StripeTransferReversal_stripeTransferId_idx" ON "StripeTransferReversal"("stripeTransferId");

-- CreateIndex
CREATE INDEX "StripeTransferReversal_stripeReversalId_idx" ON "StripeTransferReversal"("stripeReversalId");

-- CreateIndex
CREATE INDEX "StripeTransferReversal_payoutId_idx" ON "StripeTransferReversal"("payoutId");

-- CreateIndex
CREATE INDEX "StripeTransferReversal_adminReviewed_idx" ON "StripeTransferReversal"("adminReviewed");

-- CreateIndex
CREATE INDEX "StripeTransferReversal_createdAt_idx" ON "StripeTransferReversal"("createdAt");
