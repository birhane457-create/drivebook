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
  const dp = await (prisma as any).drivingProviderProfile.findFirst({
    where: { providerId: 'cmp8bq7s70001qby7fceboaoo' },
  });

  if (!dp) {
    console.log('\nNo DrivingProviderProfile record exists for this provider.\n');
    console.log('vehicleTypes comes from DrivingProviderProfile — the record needs to be created.');
    return;
  }

  console.log('\n━━━ DrivingProviderProfile ━━━\n');
  console.log('  vehicleTypes:    ', dp.vehicleTypes ?? 'null');
  console.log('  carMake:         ', dp.carMake ?? 'null');
  console.log('  carModel:        ', dp.carModel ?? 'null');
  console.log('  carYear:         ', dp.carYear ?? 'null');
  console.log('  licenseNumber:   ', dp.licenseNumber ?? 'null');
  console.log('  licenseExpiry:   ', dp.licenseExpiry ?? 'null');
}

main().catch(console.error).finally(() => prisma.$disconnect());
