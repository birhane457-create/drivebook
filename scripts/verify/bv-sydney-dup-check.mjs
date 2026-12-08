import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()

// 1. Duplicate service names after normalisation
const dups = await prisma.$queryRawUnsafe(`
  SELECT "businessId", LOWER(TRIM("name")) as norm_name, COUNT(*)::int as c
  FROM "BusinessService"
  GROUP BY 1, 2
  HAVING COUNT(*) > 1
`)
console.log('Duplicate normalised names:', JSON.stringify(dups))

// 2. All services (inspect before migration)
const all = await prisma.businessService.findMany({
  select: { id: true, businessId: true, name: true, price: true, createdAt: true },
  orderBy: [{ businessId: 'asc' }, { name: 'asc' }],
})
console.log('\nAll services:')
for (const s of all) {
  console.log(`  ${s.name} | $${s.price} | biz=${s.businessId.slice(-8)} | created=${s.createdAt.toISOString().slice(0, 10)}`)
}

// 3. Existing migration history
const hist = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int as c FROM "_prisma_migrations"`)
console.log(`\nMigration history records: ${hist[0].c}`)

// 4. Existing constraints/indexes on BusinessService
const idx = await prisma.$queryRawUnsafe(`SELECT indexname FROM pg_indexes WHERE tablename = 'BusinessService'`)
console.log('Existing indexes:', idx.map(i => i.indexname).join(', '))

await prisma.$disconnect()
