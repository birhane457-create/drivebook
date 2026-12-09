import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()
const PROVIDER_ID = 'cmp8bq7s70001qby7fceboaoo'
const bufferCutoff = new Date(Date.now() - 48 * 60 * 60 * 1000)
try {
  const txs = await prisma.transaction.findMany({ where: { providerId: PROVIDER_ID, status: { in: ['SETTLED','COMPLETED'] }, type: 'BOOKING_PAYMENT', booking: { status: 'COMPLETED', checkOutTime: { not: null, lte: bufferCutoff }, deletedAt: null, source: { not: 'offline' } } }, take: 3, select: { id: true } })
  console.log('eligible txs:', txs.length)
  const prov = await prisma.provider.findUnique({ where: { id: PROVIDER_ID }, select: { payoutMethod: true, payoutHold: true, withholdingTaxRate: true, stripeAccountId: true, chargesEnabled: true, payoutsEnabled: true } })
  console.log('provider:', JSON.stringify(prov))
  const settings = await prisma.platformSettings.findFirst({ select: { key: true, lateCancellationWindowHours: true } })
  console.log('platformSettings:', JSON.stringify(settings))
  const ledgerCount = await prisma.ledgerEntry.count()
  console.log('ledgerEntry count:', ledgerCount)
  const ledger = await prisma.platformLedger.findFirst()
  console.log('platformLedger:', JSON.stringify(ledger))
} catch(e) { console.error('ERROR:', e.message.slice(0,400)) } finally { await prisma.$disconnect() }
