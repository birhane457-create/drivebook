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
const email = process.argv[2] || 'birhane457@gmail.com';

async function main() {
  const p = await (prisma as any).provider.findFirst({
    where: { user: { email } },
    select: {
      id: true, name: true, subscriptionStatus: true, subscriptionTier: true,
      stripeCustomerId: true,
      user: { select: { email: true } },
      subscriptions: {
        orderBy: { createdAt: 'asc' },
        select: { id: true, status: true, tier: true, stripeSubscriptionId: true, createdAt: true }
      }
    }
  });

  if (!p) { console.log(`No provider found for ${email}`); return; }

  console.log(`\nID: ${p.id}`);
  console.log(`Name: ${p.name}  Email: ${p.user?.email}`);
  console.log(`Provider: ${p.subscriptionStatus}/${p.subscriptionTier}  customer=${p.stripeCustomerId ?? 'null'}`);
  console.log(`Subscription rows (${p.subscriptions.length}):`);
  for (const r of p.subscriptions as any[]) {
    console.log(`  ${r.id}  ${r.tier}/${r.status}  stripe=${r.stripeSubscriptionId ?? 'none'}  created=${r.createdAt?.toISOString().split('T')[0]}`);
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
