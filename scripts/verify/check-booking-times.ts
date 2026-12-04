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
  const bs = await (prisma as any).booking.findMany({
    where: { providerId: 'cmp8bq7s70001qby7fceboaoo', status: 'CONFIRMED' },
    orderBy: { createdAt: 'desc' },
    take: 3,
    select: {
      id: true, startTime: true, endTime: true, createdAt: true,
      customerEmail: true, createdBy: true, bookingType: true,
      source: true, isPaid: true, paymentIntentId: true,
    },
  });

  for (const b of bs as any[]) {
    console.log('id:      ', b.id);
    console.log('start:   ', b.startTime?.toISOString(), ' (= ' + new Date(b.startTime).toLocaleString('en-AU', { timeZone: 'Australia/Perth' }) + ' Perth)');
    console.log('end:     ', b.endTime?.toISOString());
    console.log('created: ', b.createdAt?.toISOString());
    console.log('createdBy:', b.createdBy ?? 'null');
    console.log('bookingType:', b.bookingType ?? 'null');
    console.log('source:  ', b.source ?? 'null');
    console.log('isPaid:  ', b.isPaid, '  paymentIntentId:', b.paymentIntentId ?? 'none');
    console.log('');
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
