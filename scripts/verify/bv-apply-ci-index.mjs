import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()

async function main() {
  // Normalise existing names
  const r1 = await prisma.$executeRawUnsafe(
    `UPDATE "BusinessService" SET "name" = LOWER(TRIM("name")) WHERE "name" IS DISTINCT FROM LOWER(TRIM("name"))`
  )
  console.log('Names normalised:', r1)

  // Create the case-insensitive unique index
  const r2 = await prisma.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS "BusinessService_businessId_name_ci_key" ON "BusinessService" ("businessId", LOWER("name"))`
  )
  console.log('CI index created (0 = already existed):', r2)

  // Verify
  const idx = await prisma.$queryRawUnsafe(
    `SELECT indexname FROM pg_indexes WHERE tablename = 'BusinessService'`
  )
  console.log('Indexes:', idx.map(i => i.indexname))
}

main().catch(e => { console.error(e.message); process.exit(1) }).finally(() => prisma.$disconnect())
