// One-off data hygiene for the local test database.
// Deletes DrivingProviderProfile rows whose provider no longer exists,
// so the voice_line_inventory_extension backfill satisfies its FK.
// DATABASE_URL must point at the test database before running.
import { PrismaClient } from '@prisma/client'

const url = process.env.DATABASE_URL ?? ''
if (!url.includes('drivebook_test')) {
  throw new Error(`SAFETY: DATABASE_URL must target drivebook_test. Got: ${url.slice(0, 60)}`)
}

const prisma = new PrismaClient()

const before = await prisma.$queryRaw`
  SELECT count(*)::int AS n FROM "DrivingProviderProfile" dp
  WHERE NOT EXISTS (SELECT 1 FROM "Provider" p WHERE p.id = dp."providerId")
`
console.log('orphan driving profiles before:', before[0].n)

await prisma.$executeRaw`
  DELETE FROM "DrivingProviderProfile" dp
  WHERE NOT EXISTS (SELECT 1 FROM "Provider" p WHERE p.id = dp."providerId")
`

// Clear pool assignment references whose provider no longer exists.
await prisma.$executeRaw`
  UPDATE "TwilioPhoneNumber" t
  SET "assignedTo" = NULL, "assignedAt" = NULL, "assignedBy" = NULL,
      "status" = 'AVAILABLE', "releasedAt" = NOW()
  WHERE "assignedTo" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "Provider" p WHERE p.id = t."assignedTo")
`

const after = await prisma.$queryRaw`
  SELECT count(*)::int AS n FROM "DrivingProviderProfile" dp
  WHERE NOT EXISTS (SELECT 1 FROM "Provider" p WHERE p.id = dp."providerId")
`
console.log('orphan driving profiles after:', after[0].n)

await prisma.$disconnect()
