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
  const p = await (prisma as any).provider.findUnique({
    where: { id: 'cmp8bq7s70001qby7fceboaoo' },
    select: { name: true, timezone: true, state: true, subscriptionTier: true }
  });
  console.log('Provider:', p?.name);
  console.log('  timezone:', p?.timezone ?? 'null — will use state fallback');
  console.log('  state:', p?.state ?? 'null');

  const { resolveTimezone, timezoneFromState, DEFAULT_TIMEZONE } = await import('../../lib/utils/timezone');
  const tz = p?.timezone
    ? resolveTimezone(p.timezone)
    : (p?.state ? resolveTimezone(p.state) : DEFAULT_TIMEZONE);
  console.log('  resolved timezone used in create-bulk:', tz);

  // Simulate what localDateTimeToUTC('2026-12-03', '10:30', tz) returns
  const { localDateTimeToUTC } = await import('../../lib/utils/timezone');
  const converted = localDateTimeToUTC('2026-12-03', '10:30', tz);
  console.log('\n  localDateTimeToUTC("2026-12-03", "10:30",', tz + '):');
  console.log('  →', converted.toISOString(), '(expect 02:30Z for Perth)');

  // Show what was actually stored
  const booking = await (prisma as any).booking.findFirst({
    where: { id: 'cmx4wvw1p00076fyblafrqmif' },
    select: { startTime: true }
  });
  console.log('\n  Actual stored startTime:', booking?.startTime?.toISOString());
  console.log('  Matches 02:30Z?', booking?.startTime?.toISOString() === '2026-12-03T02:30:00.000Z');
  console.log('  Stored as 10:30Z?', booking?.startTime?.toISOString() === '2026-12-03T10:30:00.000Z');
}

main().catch(console.error).finally(() => prisma.$disconnect());
