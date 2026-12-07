import { PrismaClient } from '@prisma/client'
const prisma = new PrismaClient()
const deb = await prisma.user.findUnique({ where: { email: 'deb080993@gmail.com' }, select: { id: true, email: true, role: true } })
const birhane = await prisma.user.findUnique({ where: { email: 'birhane457@gmail.com' }, select: { id: true, email: true, role: true } })
const adminDrive = await prisma.user.findUnique({ where: { email: 'admin@drivebook.com.au' }, select: { id: true, email: true, role: true } })
const instrDrive = await prisma.user.findUnique({ where: { email: 'instructor@drivebook.com.au' }, select: { id: true, email: true, role: true } })
console.log(JSON.stringify({ deb, birhane, adminDrive, instrDrive }, null, 2))
await prisma.$disconnect()
