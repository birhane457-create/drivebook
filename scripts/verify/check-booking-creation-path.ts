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
  const b = await (prisma as any).booking.findUnique({
    where: { id: 'cmx4wvw1p00076fyblafrqmif' },
    select: {
      id: true, startTime: true, createdAt: true, createdBy: true,
      bookingType: true, source: true, isPaid: true,
      paymentIntentId: true, idempotencyKey: true, notes: true,
    }
  });

  console.log('\n━━━ Booking creation audit ━━━\n');
  console.log('  id:            ', b.id);
  console.log('  startTime:     ', b.startTime?.toISOString(), '(10:30Z = stored WITHOUT tz conversion)');
  console.log('  createdAt:     ', b.createdAt?.toISOString());
  console.log('  createdBy:     ', b.createdBy);
  console.log('  bookingType:   ', b.bookingType);
  console.log('  source:        ', b.source);
  console.log('  isPaid:        ', b.isPaid);
  console.log('  paymentIntentId:', b.paymentIntentId ?? 'none');
  console.log('  idempotencyKey:', b.idempotencyKey ?? 'none');
  console.log('  notes:         ', b.notes ?? 'none');

  // Look for audit logs on this booking
  const logs = await (prisma as any).auditLog.findMany({
    where: { targetId: b.id },
    orderBy: { createdAt: 'asc' },
    take: 5,
    select: { action: true, actorRole: true, targetType: true, createdAt: true, metadata: true }
  });
  console.log('\n  Audit logs:');
  for (const l of logs) {
    console.log(`    ${l.action} by ${l.actorRole} at ${l.createdAt?.toISOString()}`);
  }
  if (logs.length === 0) console.log('    (none)');

  // Check if there is a web hook event for this booking
  const wh = await (prisma as any).webhookEvent.findMany({
    where: { metadata: { path: ['bookingId'], equals: b.id } },
    orderBy: { createdAt: 'asc' },
    take: 3,
    select: { eventType: true, createdAt: true }
  });
  console.log('\n  Webhook events:');
  for (const w of wh) console.log(`    ${w.eventType} at ${w.createdAt?.toISOString()}`);
  if (wh.length === 0) console.log('    (none)');
}

main().catch(console.error).finally(() => prisma.$disconnect());
