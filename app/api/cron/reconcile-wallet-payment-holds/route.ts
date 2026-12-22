import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { prisma } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { processWalletPaymentHoldBatch } from '@/lib/services/wallet-payment-hold-worker'
import { sendAlert } from '@/lib/services/alert-service'

export const dynamic = 'force-dynamic'

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2026-02-25.clover' })
export const RECONCILIATION_ALERT_WAIT_TIMEOUT_MS = 7_000

async function sendReconciliationAlert(payload: Parameters<typeof sendAlert>[0], context: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      sendAlert(payload),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(
          `Reconciliation alert wait timed out after ${RECONCILIATION_ALERT_WAIT_TIMEOUT_MS}ms`,
        )), RECONCILIATION_ALERT_WAIT_TIMEOUT_MS)
      }),
    ])
  } catch (alertError) {
    logger.error(context, {
      error: alertError instanceof Error ? alertError.message : String(alertError),
    })
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function GET(request: NextRequest) {
  const authorization = request.headers.get('authorization')
  if (!process.env.CRON_SECRET || authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await processWalletPaymentHoldBatch({ db: prisma, stripe, limit: 20 })
    if (result.manualReview.length > 0) {
      await sendReconciliationAlert({
        type: 'RECONCILIATION_ISSUES',
        severity: 'CRITICAL',
        message: `${result.manualReview.length} wallet payment reconciliation hold(s) require Finance/Admin review. No wallet credits were issued for unresolved payments.`,
        entityId: result.manualReview[0],
        metadata: { holdIds: result.manualReview },
      }, 'Wallet payment hold manual-review alert delivery failed')
    }
    return NextResponse.json({ success: true, ...result })
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    logger.error('Wallet payment hold reconciliation failed', {
      error: errorMessage,
    })
    await sendReconciliationAlert({
      type: 'RECONCILIATION_ISSUES',
      severity: 'CRITICAL',
      message: 'Wallet payment hold reconciliation run failed. Due holds remain unprocessed and must be retried.',
      metadata: { error: errorMessage },
    }, 'Wallet payment hold failure alert delivery failed')
    return NextResponse.json({ error: 'Wallet payment reconciliation failed' }, { status: 500 })
  }
}
