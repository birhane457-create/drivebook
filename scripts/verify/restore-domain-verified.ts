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
  const r = await (prisma as any).provider.update({
    where: { id: 'cmp8bq7s70001qby7fceboaoo' },
    data: { domainVerified: true, domainVerifiedAt: new Date() },
    select: { name: true, customDomain: true, domainVerified: true },
  });
  console.log('Updated:', JSON.stringify(r));
}

main().catch(console.error).finally(() => prisma.$disconnect());
