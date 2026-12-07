import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

async function main() {
  const [provCount, bookCount, pdaConfigCount, testCentreCount, adminCount] = await Promise.all([
    prisma.provider.count(),
    prisma.booking.count(),
    prisma.pDATestConfig.count(),
    prisma.testCentre.count(),
    prisma.user.count({ where: { role: 'ADMIN' } }),
  ])

  // Find an approved provider with a PDA config for use in tests
  const providerWithConfig = await prisma.provider.findFirst({
    where: { approvalStatus: 'APPROVED', isActive: true },
    include: {
      pdaConfigs: {
        where: { isActive: true },
        include: { testCentres: { include: { testCentre: true } } },
        take: 1,
      },
      user: { select: { email: true } },
    },
  })

  // Find a client with wallet balance > $200
  const fundedWallet = await prisma.clientWallet.findFirst({
    where: { balance: { gt: 200 } },
    include: {
      user: { select: { email: true, id: true } },
      transactions: { where: { status: 'CONFIRMED' }, select: { type: true, amount: true } },
    },
  })

  console.log(JSON.stringify({
    counts: { providers: provCount, bookings: bookCount, pdaConfigs: pdaConfigCount, testCentres: testCentreCount, admins: adminCount },
    providerWithConfig: providerWithConfig ? {
      id: providerWithConfig.id,
      name: providerWithConfig.name,
      email: providerWithConfig.user?.email,
      approvalStatus: providerWithConfig.approvalStatus,
      acceptingBookings: providerWithConfig.acceptingBookings,
      pdaConfig: providerWithConfig.pdaConfigs[0] ? {
        id: providerWithConfig.pdaConfigs[0].id,
        name: providerWithConfig.pdaConfigs[0].name,
        price: String(providerWithConfig.pdaConfigs[0].price),
        discountPercent: providerWithConfig.pdaConfigs[0].discountPercent ? String(providerWithConfig.pdaConfigs[0].discountPercent) : null,
        durationMinutes: providerWithConfig.pdaConfigs[0].durationMinutes,
        centres: providerWithConfig.pdaConfigs[0].testCentres.map(j => ({
          id: j.testCentre.id,
          name: j.testCentre.name,
          isActive: j.testCentre.isActive,
        })),
      } : null,
    } : null,
    fundedWallet: fundedWallet ? {
      walletId: fundedWallet.id,
      userId: fundedWallet.userId,
      email: fundedWallet.user?.email,
      storedBalance: String(fundedWallet.balance),
      ledgerCredits: fundedWallet.transactions.filter(t => t.type === 'CREDIT').reduce((s, t) => s + Number(t.amount), 0),
      ledgerDebits: fundedWallet.transactions.filter(t => t.type === 'DEBIT').reduce((s, t) => s + Number(t.amount), 0),
    } : null,
  }, null, 2))
}

main()
  .catch(e => { console.error('DB check failed:', e.message); process.exit(1) })
  .finally(() => prisma.$disconnect())
