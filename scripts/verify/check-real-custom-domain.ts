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
  const domain = 'book.blacklioncarrents.com';

  const provider = await (prisma as any).provider.findFirst({
    where: { customDomain: domain },
    select: {
      id: true, name: true, businessName: true,
      subscriptionTier: true, subscriptionStatus: true,
      customDomain: true, domainVerified: true,
      customSlug: true,
      brandColorPrimary: true, brandColorSecondary: true,
      businessId: true,
      user: { select: { email: true } },
    }
  });

  if (!provider) {
    console.log(`No provider found for domain: ${domain}`);
    return;
  }

  console.log(`\n━━━ Provider for ${domain} ━━━\n`);
  console.log(`  ID:              ${provider.id}`);
  console.log(`  Name:            ${provider.name}`);
  console.log(`  businessName:    ${provider.businessName ?? 'null'}`);
  console.log(`  Email:           ${provider.user?.email}`);
  console.log(`  Tier:            ${provider.subscriptionTier}`);
  console.log(`  Status:          ${provider.subscriptionStatus}`);
  console.log(`  customDomain:    ${provider.customDomain}`);
  console.log(`  domainVerified:  ${provider.domainVerified}`);
  console.log(`  customSlug:      ${provider.customSlug ?? 'null'}`);
  console.log(`  businessId:      ${provider.businessId ?? 'null'}`);
  console.log(`  brandColorPrimary: ${provider.brandColorPrimary ?? 'null'}`);

  // Check BusinessBranding
  if (provider.businessId) {
    const bb = await (prisma as any).businessBranding.findFirst({
      where: { businessId: provider.businessId }
    });
    if (bb) {
      console.log(`\n  BusinessBranding:`);
      console.log(`    primaryColour:        ${bb.primaryColour}`);
      console.log(`    secondaryColour:      ${bb.secondaryColour ?? 'null'}`);
      console.log(`    showPlatformBranding: ${bb.showPlatformBranding}`);
      console.log(`    logo:                 ${bb.logo ?? 'null'}`);
    } else {
      console.log(`\n  No BusinessBranding record`);
    }
  }

  // BusinessConfig
  const { getBusinessConfig } = await import('../../lib/core/business-config');
  const config = await getBusinessConfig({ providerId: provider.id });
  console.log(`\n  BusinessConfig:`);
  console.log(`    branding.primaryColour:  ${config.branding.primaryColour}`);
  console.log(`    showPlatformBranding:    ${config.branding.showPlatformBranding}`);
  console.log(`    terminology.provider:    ${config.terminology.provider}`);
  console.log(`    terminology.booking:     ${config.terminology.booking}`);
  console.log(`    services:                ${config.services.length}`);
  config.services.forEach((s: any) => console.log(`      - ${s.name}`));

  const isCustomisedCDomain =
    config.terminology.provider !== 'provider' ||
    config.terminology.booking !== 'Lesson';
  const isCustomisedSubdomain =
    config.terminology.provider !== 'provider' ||
    config.terminology.booking !== 'Lesson' ||
    (config.services.length > 0 && config.services.some((s: any) => !s.name.toLowerCase().includes('lesson')));

  console.log(`\n  isCustomised (custom-domain): ${isCustomisedCDomain} → routes to ${isCustomisedCDomain ? 'BusinessWebsitePage' : 'driving-specific page'}`);
  console.log(`  isCustomised (subdomain):     ${isCustomisedSubdomain} → routes to ${isCustomisedSubdomain ? 'BusinessWebsitePage' : 'driving-specific page'}`);
}

main().catch(console.error).finally(() => prisma.$disconnect());
