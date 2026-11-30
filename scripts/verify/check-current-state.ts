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
  // Check the two test accounts
  const emails = ['debesay0304@gmail.com', 'birhane4457@gmail.com'];

  for (const email of emails) {
    const user = await prisma.user.findUnique({
      where: { email },
      include: {
        provider: {
          include: {
            subscriptions: {
              orderBy: { createdAt: 'desc' },
              take: 3,
            }
          }
        }
      }
    });

    if (!user?.provider) { console.log(`\n${email}: no provider`); continue; }
    const p = user.provider as any;

    console.log(`\n━━━ ${email} ━━━`);
    console.log(`  Provider.subscriptionStatus: ${p.subscriptionStatus}`);
    console.log(`  Provider.subscriptionTier:   ${p.subscriptionTier}`);
    console.log(`  Provider.stripeCustomerId:   ${p.stripeCustomerId ?? 'null'}`);
    console.log(`  Provider.stripeSubscriptionId: ${p.stripeSubscriptionId ?? 'null'}`);
    console.log(`  Subscriptions (${p.subscriptions.length}):`);
    for (const s of p.subscriptions) {
      console.log(`    ${s.tier} ${s.status} stripe=${s.stripeSubscriptionId ?? 'none'} customer=${s.stripeCustomerId ?? 'none'} created=${s.createdAt?.toISOString().split('T')[0]}`);
    }
  }
}

main().catch(console.error).finally(() => prisma.$disconnect());
