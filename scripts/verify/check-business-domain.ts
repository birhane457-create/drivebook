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
const DOMAIN = 'book.blacklioncarrents.com';

async function main() {
  // Check BusinessDomain table
  const bd = await (prisma as any).businessDomain.findFirst({
    where: { host: DOMAIN },
    include: {
      business: {
        select: {
          id: true, name: true, subscriptionTier: true, isActive: true,
          branding: true,
          website: { select: { seoTitle: true, seoDesc: true, publishedAt: true } },
          providers: {
            select: { id: true, name: true, subscriptionTier: true, subscriptionStatus: true }
          }
        }
      }
    }
  });

  if (!bd) {
    console.log(`No BusinessDomain record for: ${DOMAIN}`);
    return;
  }

  console.log(`\n━━━ BusinessDomain: ${DOMAIN} ━━━\n`);
  console.log(`  verified:  ${bd.verified}`);
  console.log(`  businessId: ${bd.businessId}`);
  console.log(`  Business name: ${bd.business?.name}`);
  console.log(`  Business tier: ${bd.business?.subscriptionTier}`);
  console.log(`  Business active: ${bd.business?.isActive}`);
  console.log(`  Website seoTitle: ${bd.business?.website?.seoTitle ?? 'null'}`);
  console.log(`  Website publishedAt: ${bd.business?.website?.publishedAt ?? 'null'}`);
  if (bd.business?.branding) {
    const b = bd.business.branding;
    console.log(`  Branding primaryColour: ${b.primaryColour}`);
    console.log(`  Branding showPlatformBranding: ${b.showPlatformBranding}`);
    console.log(`  Branding logo: ${b.logo ?? 'null'}`);
  }
  console.log(`  Providers (${bd.business?.providers?.length ?? 0}):`);
  for (const p of (bd.business?.providers ?? []) as any[]) {
    console.log(`    ${p.name} (${p.subscriptionTier}/${p.subscriptionStatus})`);
  }

  // Run getBusinessConfig through the business path
  const { getBusinessConfig } = await import('../../lib/core/business-config');
  const config = await getBusinessConfig({ businessId: bd.businessId });
  console.log(`\n  BusinessConfig:`);
  console.log(`    branding.primaryColour: ${config.branding.primaryColour}`);
  console.log(`    branding.showPlatformBranding: ${config.branding.showPlatformBranding}`);
  console.log(`    name: ${config.name}`);
  console.log(`    terminology.provider: ${config.terminology.provider}`);
  console.log(`    terminology.booking: ${config.terminology.booking}`);
  console.log(`    services: ${config.services.length}`);
  config.services.forEach((s: any) => console.log(`      - ${s.name}`));
}

main().catch(console.error).finally(() => prisma.$disconnect());
