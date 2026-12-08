// Test concurrent service submissions against the Japan DB
// Verifies the unique constraint + upsert prevents duplicates
import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()

const BIZ_ID = 'biz_cmp8bq7s70001qby7fceboaoo'

async function main() {
  // Clean slate â€” remove any test services first
  await prisma.businessService.deleteMany({
    where: { businessId: BIZ_ID, name: { startsWith: 'test lesson' } },
  }).catch(e => console.log('cleanup (no prior):', e.message?.slice(0, 40)))

  console.log('\n=== Test: concurrent same-name submissions ===')
  
  const svcData = {
    name: 'Test Lesson 60min',
    duration: 60,
    price: 75,
    bookingMode: 'appointment',
    locationMode: 'provider_travels',
    aiCanBook: true,
    aiCanQuote: false,
    payOnBooking: true,
    payOnCompletion: false,
    quoteRequired: false,
    freeCancellationHours: 48,
    refundPercent: 100,
    minAdvanceHours: 2,
    maxAdvanceDays: 60,
    providerRequired: true,
    sortOrder: 0,
  }

  // 5 concurrent attempts to create the same service
  const attempts = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      prisma.businessService.upsert({
        where: { businessId_name: { businessId: BIZ_ID, name: 'test lesson 60min' } },
        update: { ...svcData, name: 'test lesson 60min' },
        create: { businessId: BIZ_ID, ...svcData, name: 'test lesson 60min' },
      })
    )
  )

  const succeeded = attempts.filter(a => a.status === 'fulfilled').length
  const failed = attempts.filter(a => a.status === 'rejected').map(a => a.reason?.code)

  console.log(`Succeeded: ${succeeded}, Failed: ${failed.length}`)
  if (failed.length > 0) console.log('Failure codes:', failed)

  // Check how many records exist
  const count = await prisma.businessService.count({
    where: { businessId: BIZ_ID, name: 'test lesson 60min' },
  })
  console.log(`Records with name 'test lesson 60min': ${count}`)
  console.log(count === 1 ? 'âœ… PASS: exactly one record created' : `âŒ FAIL: expected 1, got ${count}`)

  // === Test: case-insensitive uniqueness ===
  console.log('\n=== Test: case-insensitive uniqueness ===')
  try {
    await prisma.businessService.create({
      data: { businessId: BIZ_ID, ...svcData, name: 'TEST LESSON 60MIN' },
    })
    const countAfter = await prisma.businessService.count({
      where: { businessId: BIZ_ID },
    })
    console.log(`âŒ FAIL: case-variant created â€” total records: ${countAfter}`)
  } catch (e) {
    if (e?.code === 'P2002') {
      console.log('âœ… PASS: case-variant rejected by unique constraint')
    } else {
      console.log(`â“ Unexpected error: ${e?.message?.slice(0, 80)}`)
    }
  }

  // === Test: update existing (upsert) ===
  console.log('\n=== Test: upsert updates existing record ===')
  const updated = await prisma.businessService.upsert({
    where: { businessId_name: { businessId: BIZ_ID, name: 'test lesson 60min' } },
    update: { price: 80 },
    create: { businessId: BIZ_ID, ...svcData, name: 'test lesson 60min' },
  })
  const reCount = await prisma.businessService.count({
    where: { businessId: BIZ_ID, name: 'test lesson 60min' },
  })
  console.log(`Price updated to ${updated.price}, record count: ${reCount}`)
  console.log(reCount === 1 && Number(updated.price) === 80 ? 'âœ… PASS: updated, still one record' : 'âŒ FAIL')

  // Cleanup
  await prisma.businessService.deleteMany({
    where: { businessId: BIZ_ID, name: 'test lesson 60min' },
  })
  console.log('\nCleanup done')
}

main().catch(e => { console.error('Test failed:', e.message); process.exit(1) }).finally(() => prisma.$disconnect())

