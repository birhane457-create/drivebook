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
    where: { user: { email: { contains: 'birhane4571' } } },
    select: {
      id: true, name: true, subscriptionStatus: true, subscriptionTier: true,
      user: { select: { email: true } },
      subscriptions: {
        orderBy: { createdAt: 'asc' },
        select: { id: true, status: true, tier: true, stripeSubscriptionId: true }
      }
    }
  });

  for (const p of providers as any[]) {
    console.log(`\nID: ${p.id}`);
    console.log(`Name: ${p.name}  Email: ${p.user?.email}`);
    console.log(`Status: ${p.subscriptionStatus}/${p.subscriptionTier}`);
    for (const r of p.subscriptions) {
      console.log(`  Sub: ${r.id}  ${r.tier}/${r.status}  stripe=${r.stripeSubscriptionId ?? 'none'}`);
    }
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
