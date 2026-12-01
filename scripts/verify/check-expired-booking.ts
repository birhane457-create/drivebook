import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const env = readFileSync(join(__dirname, '../../.env.local'), 'utf-8');
env.split('\n').forEach(line => {
  const eqIdx = line.indexOf('=');
  if (eqIdx > 0) {
    const k = line.slice(0, eqIdx).trim();
    let v = line.slice(eqIdx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (k) process.env[k] = v;
  }
});

const prisma = new PrismaClient();

async function main() {
  // All bookings for the provider, recent, any status
  const bookings = await (prisma as any).booking.findMany({
    where: { providerId: 'cmp8bq7s70001qby7fceboaoo' },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: {
      id: true, status: true, customerName: true, customerEmail: true,
      customerPhone: true,
      startTime: true, endTime: true,
      price: true, isPaid: true, source: true,
      paymentIntentId: true,
      createdAt: true, updatedAt: true,
      bookingType: true, createdBy: true,
      paidAt: true, paymentCaptured: true,
    },
  });

  console.log(`\n━━━ Recent bookings for provider (latest ${bookings.length}) ━━━\n`);
  for (const b of bookings as any[]) {
    console.log(`[${b.status}] ${b.startTime?.toISOString?.() ?? b.startTime}`);
    console.log(`  id=${b.id}`);
    console.log(`  client=${b.customerName} <${b.customerEmail ?? 'none'}> ph=${b.customerPhone ?? 'none'}`);
    console.log(`  created=${b.createdAt?.toISOString?.() ?? b.createdAt}  updated=${b.updatedAt?.toISOString?.() ?? b.updatedAt}`);
    console.log(`  price=$${b.price} paid=${b.isPaid} source=${b.source ?? 'n/a'} payStatus=${b.paymentStatus ?? 'n/a'}`);
    console.log(`  stripePI=${b.stripePaymentIntentId ?? 'none'}`);
    if (b.expiresAt) console.log(`  expiresAt=${b.expiresAt}`);
    console.log('');
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
