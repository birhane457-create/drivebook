import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()

const BIZ_ID = 'biz_cmp8bq7s70001qby7fceboaoo'
const PROVIDER_ID = 'cmp8bq7s70001qby7fceboaoo'

const existing = await prisma.business?.findUnique({ where: { id: BIZ_ID } })
if (!existing) {
  await prisma.business?.create({
    data: {
      id: BIZ_ID,
      name: 'BV Test Business',
      supportEmail: 'bv@biztest.com',
      timezone: 'Australia/Perth',
    },
  })
  console.log('Created business record:', BIZ_ID)
} else {
  console.log('Business record exists:', existing.id, existing.name)
}
await prisma.$disconnect()

