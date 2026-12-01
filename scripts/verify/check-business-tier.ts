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
  // The PREMIUM provider's business
  const provider = await (prisma as any).provider.findUnique({
    where: { id: 'cmp8bq7s70001qby7fceboaoo' },
    select: { businessId: true, subscriptionTier: true, name: true }
  });

  console.log(`Provider: ${provider.name}  tier=${provider.subscriptionTier}  businessId=${provider.businessId}`);

  if (!provider.businessId) {
    console.log('No businessId on provider');
    return;
  }

  const biz = await (prisma as any).business.findUnique({
    where: { id: provider.businessId },
    select: { id: true, name: true, subscriptionTier: true, createdAt: true }
  });

  console.log(`\nBusiness: ${biz?.name}`);
  console.log(`  Business.subscriptionTier: ${biz?.subscriptionTier ?? 'null'}`);
  console.log(`  Created: ${biz?.createdAt?.toISOString().split('T')[0]}`);

  // Now what does getBusinessConfig return?
  const { getBusinessConfig } = await import('../../lib/core/business-config');
  const config = await getBusinessConfig({ providerId: 'cmp8bq7s70001qby7fceboaoo' });
  console.log(`\ngetBusinessConfig subscriptionTier: ${config.subscriptionTier}`);
  console.log(`  (This is what /api/business returns → what the Business Setup domain page uses for the Studio+ gate)`);
}

main().catch(console.error).finally(() => prisma.$disconnect());
