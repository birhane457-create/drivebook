import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()

async function main() {
  // All providers with their approval/active status
  const providers = await prisma.provider.findMany({
    select: {
      id: true, name: true, approvalStatus: true, isActive: true,
      acceptingBookings: true, subscriptionStatus: true, subscriptionTier: true,
      user: { select: { email: true } },
    },
    orderBy: { createdAt: 'desc' },
  })

  // All PDA configs
  const pdaConfigs = await prisma.pDATestConfig.findMany({
    select: {
      id: true, name: true, price: true, discountPercent: true,
      durationMinutes: true, isActive: true, providerId: true,
      testCentres: { include: { testCentre: { select: { id: true, name: true, isActive: true } } } },
    },
  })

  // All test centres
  const centres = await prisma.testCentre.findMany({
    select: { id: true, name: true, state: true, isActive: true },
  })

  // All wallets (non-zero balance)
  const wallets = await prisma.clientWallet.findMany({
    where: { balance: { gt: 0 } },
    select: {
      id: true, balance: true,
      user: { select: { id: true, email: true } },
    },
  })

  // All customers
  const customers = await prisma.customer.findMany({
    select: { id: true, name: true, email: true, preferredProviderId: true, userId: true },
    take: 10,
  })

  // Admin user
  const admin = await prisma.user.findFirst({
    where: { role: 'ADMIN' },
    select: { id: true, email: true },
  })

  console.log(JSON.stringify({
    providers: providers.map(p => ({
      id: p.id, name: p.name, approval: p.approvalStatus,
      active: p.isActive, accepting: p.acceptingBookings,
      sub: p.subscriptionStatus, tier: p.subscriptionTier,
      email: p.user?.email,
    })),
    pdaConfigs: pdaConfigs.map(c => ({
      id: c.id, name: c.name, price: String(c.price),
      discount: c.discountPercent ? String(c.discountPercent) : null,
      duration: c.durationMinutes, active: c.isActive, providerId: c.providerId,
      centres: c.testCentres.map(j => ({ id: j.testCentre.id, name: j.testCentre.name, active: j.testCentre.isActive })),
    })),
    centres: centres.map(c => ({ id: c.id, name: c.name, state: c.state, active: c.isActive })),
    wallets: wallets.map(w => ({ id: w.id, balance: String(w.balance), userId: w.user?.id, email: w.user?.email })),
    customers: customers.map(c => ({ id: c.id, name: c.name, email: c.email, preferredProvider: c.preferredProviderId, hasUser: !!c.userId })),
    admin,
  }, null, 2))
}

main().catch(e => { console.error(e.message); process.exit(1) }).finally(() => prisma.$disconnect())
