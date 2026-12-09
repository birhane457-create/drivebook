/**
 * Minimal seed for GP-6.4 local test.
 * All PlatformSettings fields have schema defaults — just upsert the key.
 */
import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()
try {
  await prisma.platformSettings.upsert({ where: { key: 'default' }, update: {}, create: { key: 'default' } })
  console.log('PlatformSettings seeded')

  await prisma.platformLedger.upsert({ where: { key: 'default' }, update: {}, create: { key: 'default' } })
  console.log('PlatformLedger seeded')

  const user = await prisma.user.upsert({
    where: { email: 'gp64-test@drivebook.test' },
    update: {},
    create: { email: 'gp64-test@drivebook.test', name: 'GP64 Test Provider', role: 'provider', password: 'x' },
  })
  console.log('User seeded:', user.id)

  const provider = await prisma.provider.upsert({
    where: { userId: user.id },
    update: { payoutMethod: 'bank_transfer', withholdingTaxRate: 0, payoutHold: false },
    create: {
      userId: user.id, name: 'GP64 Test Provider', phone: '0400000000', state: 'WA',
      subscriptionTier: 'BASIC', approvalStatus: 'APPROVED', isActive: true,
      payoutMethod: 'bank_transfer', withholdingTaxRate: 0, payoutHold: false,
      hourlyRate: 75, acceptingBookings: true,
    },
  })
  console.log('Provider seeded:', provider.id)

  // Seed admin user (for buildPayout adminUserId param)
  const admin = await prisma.user.upsert({
    where: { email: 'gp64-admin@drivebook.test' },
    update: {},
    create: { email: 'gp64-admin@drivebook.test', name: 'GP64 Test Admin', role: 'ADMIN', password: 'x' },
  })
  console.log('Admin seeded:', admin.id)

  console.log('\nAdd to GP-6.4 test file:')
  console.log(`const PROVIDER_ID = '${provider.id}'`)
  console.log(`const ADMIN_ID = '${admin.id}'`)
} catch (e) {
  console.error('Seed error:', e.message.slice(0, 500))
  process.exit(1)
} finally {
  await prisma.$disconnect()
}
