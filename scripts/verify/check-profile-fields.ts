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
    select: {
      name: true, businessName: true, bio: true, languages: true,
      specialties: true, videoUrl: true, yearsExperience: true,
      serviceAreas: true, baseAddress: true,
    }
  });

  const profile = await (prisma as any).drivingProviderProfile.findFirst({
    where: { providerId: 'cmp8bq7s70001qby7fceboaoo' },
    select: { vehicleTypes: true, licenceClasses: true, transmission: true }
  }).catch(() => null);

  console.log('\n━━━ Provider profile fields (DB) ━━━\n');
  console.log('  languages:       ', JSON.stringify(p?.languages));
  console.log('  specialties:     ', JSON.stringify(p?.specialties));
  console.log('  videoUrl:        ', JSON.stringify(p?.videoUrl));
  console.log('  yearsExperience: ', JSON.stringify(p?.yearsExperience));
  console.log('  serviceAreas:    ', JSON.stringify(p?.serviceAreas));
  console.log('  baseAddress:     ', JSON.stringify(p?.baseAddress));
  console.log('\n  DrivingProviderProfile:');
  console.log('  vehicleTypes:    ', JSON.stringify(profile?.vehicleTypes));
  console.log('  transmission:    ', JSON.stringify(profile?.transmission));
  console.log('  licenceClasses:  ', JSON.stringify(profile?.licenceClasses));
}

main().catch(console.error).finally(() => prisma.$disconnect());
