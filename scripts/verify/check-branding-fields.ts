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
      name: true, businessName: true, subscriptionTier: true, customSlug: true,
      brandLogo: true, brandColorPrimary: true, brandColorSecondary: true,
      showBrandingOnBookingPage: true,
      user: { select: { email: true } },
    },
  });

  console.log('\n━━━ Provider branding fields ━━━\n');
  console.log(`Name:            ${p?.name}`);
  console.log(`businessName:    ${p?.businessName ?? 'null'}`);
  console.log(`Tier:            ${p?.subscriptionTier}   slug=${p?.customSlug}`);
  console.log(`brandLogo:       ${p?.brandLogo ?? 'null'}`);
  console.log(`brandColorPrimary:   ${p?.brandColorPrimary ?? 'null'}`);
  console.log(`brandColorSecondary: ${p?.brandColorSecondary ?? 'null'}`);
  console.log(`showBrandingOnBookingPage: ${p?.showBrandingOnBookingPage}`);

  // Also check BusinessBranding canonical store (keyed by businessId)
  const biz = await (prisma as any).provider.findUnique({
    where: { id: 'cmp8bq7s70001qby7fceboaoo' },
    select: { businessId: true },
  });
  console.log(`\nProvider businessId: ${biz?.businessId ?? 'null'}`);
  const bb = biz?.businessId
    ? await (prisma as any).businessBranding.findFirst({
        where: { businessId: biz.businessId },
      })
    : null;
  console.log('\n━━━ BusinessBranding canonical store ━━━\n');
  if (!bb) {
    console.log('No BusinessBranding record — falls back to Provider fields');
  } else {
    console.log(JSON.stringify(bb, (k, v) => (v instanceof Date ? v.toISOString() : v), 2).slice(0, 800));
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
