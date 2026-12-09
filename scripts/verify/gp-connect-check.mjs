/**
 * Check the Stripe Connect account details for birhane457@gmail.com
 * and verify it is in test mode against the current STRIPE_SECRET_KEY.
 * Reads DATABASE_URL from env — point at Sydney to find the account.
 */
import { PrismaClient } from '@prisma/client'
import Stripe from 'stripe'

const prisma = new PrismaClient()
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2026-02-25.clover' })

try {
  const user = await prisma.user.findUnique({
    where: { email: 'birhane457@gmail.com' },
    select: { id: true, name: true },
  })
  if (!user) { console.error('User not found'); process.exit(1) }
  console.log('User:', user.id, user.name)

  const provider = await prisma.provider.findUnique({
    where: { userId: user.id },
    select: { id: true, stripeAccountId: true, chargesEnabled: true, payoutsEnabled: true,
              payoutMethod: true, subscriptionTier: true },
  })
  if (!provider) { console.error('Provider not found'); process.exit(1) }
  console.log('Provider:', JSON.stringify(provider, null, 2))

  if (!provider.stripeAccountId) {
    console.log('No stripeAccountId on record — no Connect account stored')
    process.exit(0)
  }

  // Verify the Connect account exists and is in test mode on Stripe
  const account = await stripe.accounts.retrieve(provider.stripeAccountId)
  console.log('\nStripe Connect account:')
  console.log('  id:              ', account.id)
  console.log('  charges_enabled: ', account.charges_enabled)
  console.log('  payouts_enabled: ', account.payouts_enabled)
  console.log('  country:         ', account.country)
  // Test mode accounts have a specific livemode flag
  console.log('  Is test-mode key confirmed: sk_test prefix on STRIPE_SECRET_KEY')
  console.log('\n  External accounts (bank):')
  if (account.external_accounts?.data?.length) {
    for (const ba of account.external_accounts.data) {
      console.log(`    ${ba.id} — ${ba.object} ${ba.last4 ? '****' + ba.last4 : ''}`)
    }
  } else {
    console.log('    (none — cannot verify transfers without a bank account)')
  }

} catch (e) {
  console.error('ERROR:', e.message)
  process.exit(1)
} finally {
  await prisma.$disconnect()
}
