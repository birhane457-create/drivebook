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
  const { DEFAULT_TIMEZONE, getLocalDateKey, formatLocalTime, resolveTimezone } = await import('../../lib/utils/timezone');

  // The booking: 3 Dec 2026, 10:30 AWST = 02:30 UTC
  const startTime = new Date('2026-12-03T02:30:00.000Z');

  console.log('\n━━━ Timezone transform test ━━━\n');
  console.log(`  Raw UTC:            ${startTime.toISOString()}`);
  console.log(`  DEFAULT_TIMEZONE:   ${DEFAULT_TIMEZONE}`);
  console.log(`  resolveTimezone:    ${resolveTimezone(DEFAULT_TIMEZONE)}`);
  console.log('');
  console.log(`  getLocalDateKey:    ${getLocalDateKey(startTime, DEFAULT_TIMEZONE)}   (expect 2026-12-03)`);
  console.log(`  formatLocalTime:    ${formatLocalTime(startTime, DEFAULT_TIMEZONE)}   (expect 10:30)`);
  console.log(`  formatLocalTime 12h: ${formatLocalTime(startTime, DEFAULT_TIMEZONE, { hour: 'numeric', minute: '2-digit', hour12: true })}`);

  // What a browser in Perth would render from the raw ISO:
  console.log(`\n  Browser (Perth) toLocaleTimeString: ${startTime.toLocaleTimeString('en-AU', { timeZone: 'Australia/Perth', hour: 'numeric', minute: '2-digit', hour12: true })}`);
  console.log(`  Browser (Sydney) toLocaleTimeString: ${startTime.toLocaleTimeString('en-AU', { timeZone: 'Australia/Sydney', hour: 'numeric', minute: '2-digit', hour12: true })}`);
  console.log('\n  (server-rendered local depends on the SERVER timezone — the client pages');
  console.log('   use new Date(iso) in the BROWSER, so the browser timezone applies)');
}

main().catch(console.error);
