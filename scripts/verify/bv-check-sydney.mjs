import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()
const providers = await prisma.provider.count()
const bookings = await prisma.booking.count()
const services = await prisma.businessService.count()
console.log(JSON.stringify({ ok: true, providers, bookings, services }))
await prisma.$disconnect()
