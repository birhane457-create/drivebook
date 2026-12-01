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
  const { resolveProviderBranding, resolveBusinessId } = await import('../../lib/branding/resolution');

  const providerId = 'cmp8bq7s70001qby7fceboaoo';

  const bizId = await resolveBusinessId(providerId);
  console.log(`resolveBusinessId: ${bizId}`);

  const branding = await resolveProviderBranding(providerId);
  console.log(`resolveProviderBranding:`);
  console.log(JSON.stringify(branding, null, 2));
}

main().catch(console.error);
