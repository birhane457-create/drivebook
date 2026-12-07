/**
 * Seeds the Japan (test) DB with minimal data for BV-10/BV-11 verification.
 * Safe to re-run â€” uses upsert throughout.
 *
 * Run with:
 *   TEST_DATABASE_URL="postgresql://..." node scripts/verify/bv-seed-japan.mjs
 */
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'

const prisma = new PrismaClient()

const INSTRUCTOR_ID      = 'cmp8bq7s70001qby7fceboaoo'
const INSTRUCTOR_USER_ID = 'cmp8bq7s70000qby7c9q5iapo'
const INSTRUCTOR_EMAIL   = 'birhane457@gmail.com'
const ADMIN_ID           = 'cmsofexoa0002sdkre5xhh5kt'
const ADMIN_EMAIL        = 'deb080993@gmail.com'
const CUSTOMER_ID        = 'cmq9rqe4200014d30jgzxz8km'
const CLIENT_USER_ID     = 'cmo05j7070000jrhdqz9fz4di'  // used as customer's userId
const PDA_CONFIG_ID      = 'cmxbjv2v00005k7uuevz79kgz'
const CENTRE_ACTIVE_ID   = 'cmo02a1990005ul0trwo7cr5h'
const CENTRE_MORLEY_ID   = 'cmo029x3y0001ul0t5u7relp6'
const CENTRE_JOONDALUP_ID = 'cmo029w4y0000ul0t9q1v1zjc'
const INACTIVE_PROVIDER_ID = 'cmo064n9n0001f90fsu8p7szk'
const PENDING_PROVIDER_ID  = 'cmqoutw97000156u9wc0g5dtd'

const hash = (pw) => bcrypt.hashSync(pw, 10)

async function main() {
  console.log('Seeding Japan DB for BV-10/BV-11...')

  // Users
  await prisma.user.upsert({ where: { id: INSTRUCTOR_USER_ID }, update: {}, create: { id: INSTRUCTOR_USER_ID, email: INSTRUCTOR_EMAIL, password: hash('Provider123!'), role: 'provider', name: 'Birhane Test' } })
  await prisma.user.upsert({ where: { id: ADMIN_ID }, update: {}, create: { id: ADMIN_ID, email: ADMIN_EMAIL, password: hash('Admin123!'), role: 'ADMIN', name: 'Admin Test' } })
  await prisma.user.upsert({ where: { id: CLIENT_USER_ID }, update: {}, create: { id: CLIENT_USER_ID, email: 'bv11client@test.com', password: hash('Client123!'), role: 'CLIENT', name: 'BV Client' } })

  // Providers
  const providerBase = {
    name: 'BV Test Instructor',
    phone: '+61400000001',
    approvalStatus: 'APPROVED',
    isActive: true,
    acceptingBookings: true,
    subscriptionStatus: 'ACTIVE',
    subscriptionTier: 'PRO',
    hourlyRate: 75,
    userId: INSTRUCTOR_USER_ID,
    businessModel: 'MARKETPLACE',
    paymentMode: 'PLATFORM',
  }
  await prisma.provider.upsert({ where: { id: INSTRUCTOR_ID }, update: { isActive: true, approvalStatus: 'APPROVED', acceptingBookings: true, subscriptionStatus: 'ACTIVE' }, create: { ...providerBase, id: INSTRUCTOR_ID } })
  // For inactive/pending providers, use different user IDs to avoid unique constraint on userId
  const inactiveUserId = 'bv11-inactive-user-0001'
  const pendingUserId  = 'bv11-pending-user-00001'
  await prisma.user.upsert({ where: { id: inactiveUserId }, update: {}, create: { id: inactiveUserId, email: 'bv11inactive@test.com', password: hash('x'), role: 'provider', name: 'Inactive' } })
  await prisma.user.upsert({ where: { id: pendingUserId }, update: {}, create: { id: pendingUserId, email: 'bv11pending@test.com', password: hash('x'), role: 'provider', name: 'Pending' } })
  await prisma.provider.upsert({ where: { id: INACTIVE_PROVIDER_ID }, update: {}, create: { ...providerBase, id: INACTIVE_PROVIDER_ID, userId: inactiveUserId, name: 'Inactive Instructor', isActive: false } })
  await prisma.provider.upsert({ where: { id: PENDING_PROVIDER_ID }, update: {}, create: { ...providerBase, id: PENDING_PROVIDER_ID, userId: pendingUserId, name: 'Pending Instructor', approvalStatus: 'PENDING' } })

  // Test centres
  await prisma.testCentre.upsert({ where: { id: CENTRE_ACTIVE_ID }, update: {}, create: { id: CENTRE_ACTIVE_ID, name: 'Cannington DVS', address: '1 Test St', suburb: 'Cannington', state: 'WA', isActive: true } })
  await prisma.testCentre.upsert({ where: { id: CENTRE_MORLEY_ID }, update: {}, create: { id: CENTRE_MORLEY_ID, name: 'Morley DVS', address: '2 Test St', suburb: 'Morley', state: 'WA', isActive: false } })
  await prisma.testCentre.upsert({ where: { id: CENTRE_JOONDALUP_ID }, update: {}, create: { id: CENTRE_JOONDALUP_ID, name: 'Joondalup DVS', address: '3 Test St', suburb: 'Joondalup', state: 'WA', isActive: true } })

  // PDA config
  await (prisma.pDATestConfig.upsert({ where: { id: PDA_CONFIG_ID }, update: {}, create: { id: PDA_CONFIG_ID, providerId: INSTRUCTOR_ID, name: 'PDA test', price: 225, discountPercent: 5, durationMinutes: 180, isActive: true } }))

  // Link centre to config
  await (prisma.pDAConfigTestCentre.upsert({ where: { pdaConfigId_testCentreId: { pdaConfigId: PDA_CONFIG_ID, testCentreId: CENTRE_ACTIVE_ID } }, update: {}, create: { pdaConfigId: PDA_CONFIG_ID, testCentreId: CENTRE_ACTIVE_ID } }))

  // Customer + wallet
  await prisma.customer.upsert({ where: { id: CUSTOMER_ID }, update: {}, create: { id: CUSTOMER_ID, name: 'BV Test Client', email: 'bv11client@test.com', phone: '+61400000002', preferredProviderId: INSTRUCTOR_ID, userId: CLIENT_USER_ID } })
  const wallet = await prisma.clientWallet.upsert({ where: { userId: CLIENT_USER_ID }, update: {}, create: { userId: CLIENT_USER_ID, balance: 0 } })
  console.log('Wallet:', wallet.id)

  // Admin RBAC (staff member)
  try {
    await (prisma.staffMember.upsert({ where: { userId: ADMIN_ID }, update: {}, create: { userId: ADMIN_ID, name: 'Admin Test', email: ADMIN_EMAIL, permissions: ['operations.bookings.view', 'operations.bookings.cancel', 'finance.payouts.process', 'platform.settings.view', 'platform.settings.manage'] } }))
  } catch (e) {
    console.log('StaffMember upsert skipped (may already exist):', e.message?.slice(0, 60))
  }

  console.log('âœ… Seed complete')
}

main().catch(e => { console.error('Seed failed:', e.message); process.exit(1) }).finally(() => prisma.$disconnect())

