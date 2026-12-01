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

async function main() {
  const { getBusinessConfig } = await import('../../lib/core/business-config');

  const providerId = 'cmp8bq7s70001qby7fceboaoo'; // birhane457

  const config = await getBusinessConfig({ providerId });

  console.log('\n━━━ BusinessConfig for birhane457 ━━━\n');
  console.log('  branding.primaryColour:  ', config.branding.primaryColour);
  console.log('  branding.secondaryColour:', config.branding.secondaryColour);
  console.log('  branding.showPlatformBranding:', config.branding.showPlatformBranding);
  console.log('  terminology.provider:    ', config.terminology.provider);
  console.log('  terminology.booking:     ', config.terminology.booking);
  console.log('  services count:          ', config.services.length);
  config.services.forEach((s: any, i: number) => console.log(`    [${i}] ${s.name}`));

  console.log('\n  isCustomised (custom-domain logic):',
    config.terminology.provider !== 'provider' ||
    config.terminology.booking !== 'Lesson');

  console.log('  isCustomised (subdomain logic):    ',
    config.terminology.provider !== 'provider' ||
    config.terminology.booking !== 'Lesson' ||
    (config.services.length > 0 && config.services.some((s: any) => !s.name.toLowerCase().includes('lesson'))));
}

main().catch(console.error);
