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
  // ALL subscription rows for the two providers regardless of status
  const providerIds = [
    'cmsfje2hp000hv997n9nh7t83',  // birhane4457
    'cmt09fg3u0003l94t8rpc4han',  // debesay0304
  ];

  for (const pid of providerIds) {
    const rows = await (prisma as any).subscription.findMany({
      where: { providerId: pid },
      orderBy: { createdAt: 'desc' },
    });
    const provider = await (prisma as any).provider.findUnique({
      where: { id: pid },
      select: { name: true, subscriptionStatus: true, subscriptionTier: true, stripeCustomerId: true, stripeSubscriptionId: true }
    });

    console.log(`\n━━━ ${provider?.name} (${pid}) ━━━`);
    console.log(`  Provider: ${provider?.subscriptionStatus} ${provider?.subscriptionTier}`);
    console.log(`  stripeCustomerId:     ${provider?.stripeCustomerId ?? 'null'}`);
    console.log(`  stripeSubscriptionId: ${provider?.stripeSubscriptionId ?? 'null'}`);
    console.log(`  All subscription rows (${rows.length}):`);
    for (const r of rows) {
      console.log(`    id=${r.id}`);
      console.log(`    ${r.tier} ${r.status}  stripe=${r.stripeSubscriptionId ?? 'none'}  created=${r.createdAt?.toISOString().split('T')[0]}`);
    }
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
