/**
 * WLA-013 test setup: temporarily set a verified custom domain on the
 * PREMIUM test provider (birhane457) so the custom-domain renderer can be
 * exercised via a spoofed Host header against the local dev server.
 *
 * Mode: setup  — sets customDomain/domainVerified
 *       revert — restores null/false
 */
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
const PROVIDER_ID = 'cmp8bq7s70001qby7fceboaoo';
const TEST_DOMAIN = 'testbrand.example.com';

async function main() {
  const mode = process.argv[2] ?? 'setup';

  if (mode === 'setup') {
    await (prisma as any).provider.update({
      where: { id: PROVIDER_ID },
      data: {
        customDomain: TEST_DOMAIN,
        domainVerified: true,
        domainVerifiedAt: new Date(),
      },
    });
    console.log(`✅ Set customDomain=${TEST_DOMAIN}, domainVerified=true on provider ${PROVIDER_ID}`);
  } else if (mode === 'revert') {
    await (prisma as any).provider.update({
      where: { id: PROVIDER_ID },
      data: {
        customDomain: null,
        domainVerified: false,
        domainVerifiedAt: null,
      },
    });
    console.log(`✅ Reverted customDomain/domainVerified on provider ${PROVIDER_ID}`);
  } else {
    console.log('Usage: wla013-setup-test-domain.ts [setup|revert]');
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
