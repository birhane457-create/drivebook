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
  const all = await (prisma as any).provider.findMany({
    select: {
      id: true,
      name: true,
      approvalStatus: true,
      isActive: true,
      subscriptionStatus: true,
      subscriptionTier: true,
      stripeCustomerId: true,
      user: { select: { email: true } },
      subscriptions: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: { status: true, tier: true, stripeSubscriptionId: true }
      }
    },
    orderBy: { name: 'asc' }
  });

  console.log(`\nTotal providers: ${all.length}\n`);

  console.log('━━━ Every provider: approval / subscription / Stripe evidence ━━━\n');
  for (const p of all as any[]) {
    const sub = p.subscriptions[0];
    const stripeEvidence = sub?.stripeSubscriptionId ? sub.stripeSubscriptionId : 'NONE';
    console.log(`${p.approvalStatus === 'APPROVED' ? '✓' : '•'} ${p.name}  (${p.user?.email})`);
    console.log(`    approval=${p.approvalStatus}  subStatus=${p.subscriptionStatus}  tier=${p.subscriptionTier}  stripeSub=${stripeEvidence}`);
  }

  console.log('\n━━━ THE PATTERN YOU SPOTTED: APPROVED + ACTIVE without any Stripe sub row ━━━\n');
  const bad = (all as any[]).filter(p =>
    p.approvalStatus === 'APPROVED' &&
    p.subscriptionStatus === 'ACTIVE' &&
    !p.subscriptions.some((s: any) => s?.stripeSubscriptionId)
  );
  console.log(`Count: ${bad.length}`);
  for (const p of bad) {
    console.log(`  ${p.name} (${p.user?.email})  tier=${p.subscriptionTier}  stripeCustomer=${p.stripeCustomerId ?? 'none'}`);
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
