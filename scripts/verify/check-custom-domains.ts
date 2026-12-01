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
  const providers = await (prisma as any).provider.findMany({
    where: { customDomain: { not: null } },
    select: {
      id: true, name: true, customDomain: true, domainVerified: true,
      customSlug: true, subscriptionTier: true,
      user: { select: { email: true } },
    }
  });

  console.log(`\n━━━ Providers with custom domain (${providers.length}) ━━━\n`);
  for (const p of providers as any[]) {
    console.log(`  ${p.name} (${p.user?.email})`);
    console.log(`  domain=${p.customDomain}  verified=${p.domainVerified}  tier=${p.subscriptionTier}  slug=${p.customSlug ?? 'none'}`);
    console.log('');
  }

  // Also check custom slugs (subdomain path)
  const slugged = await (prisma as any).provider.findMany({
    where: { customSlug: { not: null } },
    select: { id: true, name: true, customSlug: true, subscriptionTier: true },
    take: 5,
  });
  console.log(`\n━━━ Providers with custom slug (${slugged.length} shown) ━━━\n`);
  for (const p of slugged as any[]) {
    console.log(`  ${p.name}  slug=${p.customSlug}  tier=${p.subscriptionTier}`);
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
