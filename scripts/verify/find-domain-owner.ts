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
  console.log(`\n━━━ Searching all tables for: ${DOMAIN} ━━━\n`);

  const p = await (prisma as any).provider.findFirst({ where: { customDomain: DOMAIN }, select: { id: true, name: true, domainVerified: true, customDomain: true } });
  console.log(`Provider.customDomain:        ${p ? `${p.name} (id=${p.id}, verified=${p.domainVerified})` : 'NOT FOUND'}`);

  const bd = await (prisma as any).businessDomain.findFirst({ where: { host: DOMAIN }, select: { id: true, businessId: true, verified: true, type: true } });
  console.log(`BusinessDomain.host:          ${bd ? JSON.stringify(bd) : 'NOT FOUND'}`);

  // Any provider with ANY custom domain?
  const anyDomain = await (prisma as any).provider.findMany({ where: { customDomain: { not: null } }, select: { id: true, name: true, customDomain: true, domainVerified: true, subscriptionTier: true } });
  console.log(`\nProviders with ANY customDomain:`);
  for (const r of anyDomain as any[]) {
    console.log(`  ${r.name}  domain=${r.customDomain}  verified=${r.domainVerified}  tier=${r.subscriptionTier}`);
  }
  if (anyDomain.length === 0) console.log('  (none)');

  // Any BusinessDomain rows at all?
  const anyBD = await (prisma as any).businessDomain.findMany({ select: { host: true, verified: true, businessId: true, type: true } });
  console.log(`\nAll BusinessDomain rows (${anyBD.length}):`);
  for (const r of anyBD as any[]) {
    console.log(`  ${r.host}  verified=${r.verified}  type=${r.type}  biz=${r.businessId}`);
  }
  if (anyBD.length === 0) console.log('  (none)');

  // Business with 'blacklion' in the name
  const biz = await (prisma as any).business.findMany({ where: { name: { contains: 'blacklion', mode: 'insensitive' } }, select: { id: true, name: true, subscriptionTier: true, providers: { select: { id: true, name: true, subscriptionTier: true, customDomain: true } } } });
  console.log(`\nBusinesses matching 'blacklion':`);
  for (const b of biz as any[]) {
    console.log(`  ${b.name} (id=${b.id}, tier=${b.subscriptionTier})`);
    for (const pr of b.providers ?? []) {
      console.log(`    provider: ${pr.name}  domain=${pr.customDomain ?? 'null'}  tier=${pr.subscriptionTier}`);
    }
  }
  if (biz.length === 0) console.log('  (none)');

  // Providers with businessName containing blacklion
  const provs = await (prisma as any).provider.findMany({ where: { businessName: { contains: 'blacklion', mode: 'insensitive' } }, select: { id: true, name: true, businessName: true, customDomain: true, domainVerified: true, subscriptionTier: true, user: { select: { email: true } } } });
  console.log(`\nProviders with businessName ~ blacklion:`);
  for (const r of provs as any[]) {
    console.log(`  ${r.name} (biz=${r.businessName})  domain=${r.customDomain ?? 'null'} verified=${r.domainVerified}  tier=${r.subscriptionTier}  email=${r.user?.email}`);
  }
  if (provs.length === 0) console.log('  (none)');
}

main().catch(console.error).finally(() => prisma.$disconnect());
