/**
 * Read-only: fetch a specific Stripe subscription and show its status/metadata.
 */
import Stripe from 'stripe';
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

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2024-11-20.acacia' as any });

async function main() {
  const subId = process.argv[2] || 'sub_1UhWZlPFqwsHwRMqnfPJ5ZEq';

  console.log(`\nFetching Stripe subscription: ${subId}\n`);

  const sub = await stripe.subscriptions.retrieve(subId, {
    expand: ['items.data.price', 'customer'],
  }) as any;

  console.log('  Status:         ', sub.status);
  console.log('  Customer:       ', typeof sub.customer === 'string' ? sub.customer : sub.customer?.id);
  console.log('  Current period: ', new Date(sub.current_period_start * 1000).toISOString().split('T')[0],
    '→', new Date(sub.current_period_end * 1000).toISOString().split('T')[0]);
  console.log('  Price ID:       ', sub.items?.data?.[0]?.price?.id);
  console.log('  Amount:         ', (sub.items?.data?.[0]?.price?.unit_amount ?? 0) / 100, sub.currency?.toUpperCase());
  console.log('  Interval:       ', sub.items?.data?.[0]?.price?.recurring?.interval);
  console.log('  Metadata:       ', JSON.stringify(sub.metadata));
  console.log('  Cancel at end:  ', sub.cancel_at_period_end);
  console.log('  Trial end:      ', sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : 'none');

  // Also list all active subs for customer cus_ViyVIcuoLNfjt2
  console.log('\n━━━ All active subs for cus_ViyVIcuoLNfjt2 ━━━');
  const list = await stripe.subscriptions.list({
    customer: 'cus_ViyVIcuoLNfjt2',
    limit: 5,
  });
  for (const s of list.data) {
    console.log(`  ${s.id}  status=${s.status}  created=${new Date(s.created * 1000).toISOString().split('T')[0]}`);
  }

  console.log('\n━━━ All active subs for cus_Viz8q4sbJg2E4I ━━━');
  const list2 = await stripe.subscriptions.list({
    customer: 'cus_Viz8q4sbJg2E4I',
    limit: 5,
  });
  for (const s of list2.data) {
    console.log(`  ${s.id}  status=${s.status}  created=${new Date(s.created * 1000).toISOString().split('T')[0]}`);
  }
}

main().catch(console.error);
