/**
 * WLA-013: Custom-domain metadata isolation tests.
 *
 * Tests two aspects:
 * 1. Source inspection: root layout conditionally renders DriveBook scripts
 *    using classifyPlatformHost to gate on MARKETPLACE_ROOT, LOCALHOST,
 *    VERCEL and TRADIE_ROOT; custom and unsupported hosts are excluded.
 * 2. Source inspection: custom-domain page has generateMetadata that resolves
 *    tenant-specific metadata without falling back to DriveBook branding.
 * 3. Unit tests: isOwnDomain and classifyPlatformHost correctly classify hosts.
 *
 * B03 and B06 use structural block extraction rather than position-only checks
 * or full rendering. The test extracts the content inside the
 * `{showPlatformScripts && (...)}` JSX block and asserts that Organization and
 * WebSite JSON-LD appear (or don't appear) within that block. This proves
 * nesting, not merely order. It also asserts the host-class logic directly
 * via classifyPlatformHost to confirm that the conditional gates correctly.
 *
 * The layout cannot be rendered in the bare Vitest Node environment because
 * it imports next/font/google and ./globals.css at module level, which require
 * the Next.js runtime. Structural source extraction is the appropriate
 * alternative when rendering is impractical without excessive stubs.
 *
 * Note: Full Next.js server-rendered HTML verification (checking actual
 * <script> tags in the response) requires a running Next.js server and is
 * documented as a Phase 2 acceptance-testing requirement.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { isOwnDomain, classifyPlatformHost } from '@/lib/utils/host-classification';

const ROOT = 'drivebook.com.au';

// ── Source files ──────────────────────────────────────────────────────────────

const layoutSource = readFileSync(
  resolve(process.cwd(), 'app/layout.tsx'),
  'utf-8'
);

const customDomainSource = readFileSync(
  resolve(process.cwd(), 'app/custom-domain/page.tsx'),
  'utf-8'
);

/**
 * Extract the content of the JSX block opened by `{showPlatformScripts && (`
 * in the layout source. Finds the opening, then walks forward counting JSX
 * brace depth until the matching `)}` closes it.
 *
 * Returns the string content between the opening marker and its closing `)}`,
 * exclusive of both. Returns null if the marker is not found.
 */
function extractShowPlatformScriptsBlock(source: string): string | null {
  const marker = '{showPlatformScripts && ('
  const start = source.indexOf(marker)
  if (start === -1) return null
  // Walk forward from the opening paren, counting JSX expression braces
  let depth = 1
  let i = start + marker.length
  while (i < source.length && depth > 0) {
    if (source[i] === '(') depth++
    else if (source[i] === ')') depth--
    i++
  }
  return source.slice(start + marker.length, i - 1)
}

// ── Part B: Root layout conditional scripts ───────────────────────────────────

describe('WLA-013 Part B: Root layout — conditional platform scripts', () => {
  it('B01 — root layout imports classifyPlatformHost and normalizeHostname from host-classification', () => {
    // Stage 2 replaced isOwnDomain with classifyPlatformHost for dual-domain support.
    expect(layoutSource).toContain('host-classification');
    expect(layoutSource).toContain('classifyPlatformHost');
    expect(layoutSource).toContain('normalizeHostname');
  });

  it('B02 — root layout reads host header and computes showPlatformScripts via classifyPlatformHost', () => {
    expect(layoutSource).toContain('headersList.get("host")');
    expect(layoutSource).toContain('showPlatformScripts');
    expect(layoutSource).toContain('classifyPlatformHost(hostname)');
    // showPlatformScripts includes both first-party roots
    expect(layoutSource).toContain('"MARKETPLACE_ROOT"');
    expect(layoutSource).toContain('"TRADIE_ROOT"');
    // Custom and unsupported hosts are excluded (not in the allowlist)
    const spBlock = layoutSource.slice(
      layoutSource.indexOf('const showPlatformScripts'),
      layoutSource.indexOf('const base = canonicalBaseForHost')
    )
    expect(spBlock).not.toContain('"CUSTOM"')
    expect(spBlock).not.toContain('"TRADIE_UNSUPPORTED"')
  });

  it('B03 — Organization JSON-LD is structurally inside the showPlatformScripts block', () => {
    const block = extractShowPlatformScriptsBlock(layoutSource)
    expect(block).not.toBeNull()
    // Organization JSON-LD must appear within the block
    expect(block!).toContain('"@type": "Organization"')
    // The block is present on both MARKETPLACE_ROOT and TRADIE_ROOT hosts
    expect(classifyPlatformHost('drivebook.com.au')).toBe('MARKETPLACE_ROOT')
    expect(classifyPlatformHost('drivebook.au')).toBe('TRADIE_ROOT')
    // Custom hosts are CUSTOM — excluded from showPlatformScripts
    expect(classifyPlatformHost('provider-site.com.au')).toBe('CUSTOM')
  });

  it('B04 — Google Ads tracking is inside showPlatformScripts conditional', () => {
    expect(layoutSource).toContain('AW-18353082328');
    const condStart = layoutSource.indexOf('showPlatformScripts &&');
    const adsTag = layoutSource.indexOf('AW-18353082328');
    expect(adsTag).toBeGreaterThan(condStart);
  });

  it('B05 — RSS feed link is inside showPlatformScripts conditional', () => {
    expect(layoutSource).toContain('application/rss+xml');
    const condStart = layoutSource.indexOf('showPlatformScripts &&');
    const rssTag = layoutSource.indexOf('application/rss+xml');
    expect(rssTag).toBeGreaterThan(condStart);
  });

  it('B06 — WebSite JSON-LD is structurally inside showPlatformScripts AND gated on !isTradieHost', () => {
    const block = extractShowPlatformScriptsBlock(layoutSource)
    expect(block).not.toBeNull()
    // WebSite JSON-LD must appear within the block (proves it is under showPlatformScripts)
    expect(block!).toContain('"@type": "WebSite"')
    // It must also be inside a !isTradieHost guard within the block
    // Find the !isTradieHost sub-block that contains WebSite
    const tradieGuard = '!isTradieHost && ('
    const guardPos = block!.indexOf(tradieGuard)
    expect(guardPos).toBeGreaterThan(-1)
    const webSitePos = block!.indexOf('"@type": "WebSite"')
    expect(webSitePos).toBeGreaterThan(guardPos)
    // Confirm the host class logic: TRADIE_ROOT is in showPlatformScripts (gets Organization)
    // but isTradieHost check prevents WebSite from rendering on the tradie host
    expect(layoutSource).toContain('const isTradieHost = hostClass === "TRADIE_ROOT"')
  });
});

// ── Part A: Custom-domain generateMetadata ───────────────────────────────────

describe('WLA-013 Part A: Custom-domain page — generateMetadata', () => {
  it('A01 — custom-domain page exports generateMetadata', () => {
    expect(customDomainSource).toContain('export async function generateMetadata');
  });

  it('A02 — generateMetadata resolves Provider with verified customDomain', () => {
    expect(customDomainSource).toContain('customDomain,');
    expect(customDomainSource).toContain('domainVerified: true');
    expect(customDomainSource).toContain("STUDIO");
    expect(customDomainSource).toContain("PREMIUM");
  });

  it('A03 — generateMetadata resolves verified BusinessDomain as fallback', () => {
    expect(customDomainSource).toContain('resolveBusinessDomain');
  });

  it('A04 — generateMetadata returns absolute title to prevent root template', () => {
    // Must use { absolute: title } not a bare string to prevent "%s | DriveBook"
    expect(customDomainSource).toContain('title: { absolute: title }');
    // The noTenantMetadata fallback also uses absolute
    expect(customDomainSource).toContain("title: { absolute: 'Website' }");
    // Must NOT use bare string title at top-level that would allow template appending
    // The source should not have: return { title: `...` } without absolute
  });

  it('A05 — generateMetadata sets canonical to the custom domain', () => {
    expect(customDomainSource).toContain('canonical');
    expect(customDomainSource).toContain('https://${customDomain}');
  });

  it('A06 — generateMetadata returns OpenGraph with tenant siteName', () => {
    expect(customDomainSource).toContain('openGraph');
    expect(customDomainSource).toContain('siteName');
  });

  it('A07 — generateMetadata neutralises inherited DriveBook keywords', () => {
    // keywords: null explicitly overrides the root layout DriveBook keywords
    expect(customDomainSource).toContain('keywords: null');
  });

  it('A08 — generateMetadata neutralises inherited DriveBook identity fields', () => {
    // authors/creator/publisher must be null to prevent DriveBook identity leakage
    expect(customDomainSource).toContain('authors: null');
    expect(customDomainSource).toContain('creator: null');
    expect(customDomainSource).toContain('publisher: null');
  });

  it('A09 — generateMetadata sets metadataBase to custom domain (not drivebook.com.au)', () => {
    // metadataBase must be the custom domain so relative image URLs resolve correctly
    expect(customDomainSource).toContain('metadataBase: tenantBase');
    expect(customDomainSource).toContain("new URL(`https://${customDomain}`)");
    // Must NOT use BASE_URL (DriveBook) as metadataBase
    expect(customDomainSource).not.toContain('metadataBase: new URL(BASE_URL)');
  });

  it('A10 — generateMetadata suppresses DriveBook favicon inheritance', () => {
    // icons: null prevents the root layout favicon from inheriting
    expect(customDomainSource).toContain('icons: null');
  });

  it('A11 — noTenantMetadata helper overrides ALL inherited DriveBook fields', () => {
    // The noTenantMetadata helper must neutralise every inherited DriveBook field
    // to prevent leakage when the domain is unresolved or unknown.
    // All fields verified as null-accepting per Next.js Metadata type.
    expect(customDomainSource).toContain('function noTenantMetadata');
    expect(customDomainSource).toContain("title: { absolute: 'Website' }");
    // description: null (not undefined — undefined is not a reliable override)
    expect(customDomainSource).toContain('description: null');
    expect(customDomainSource).toContain('keywords: null');
    expect(customDomainSource).toContain('authors: null');
    expect(customDomainSource).toContain('icons: null');
    // openGraph: null — prevents DriveBook OG site name/image/title inheriting
    expect(customDomainSource).toContain('openGraph: null');
    // twitter: null — prevents DriveBook Twitter card/image/title inheriting
    expect(customDomainSource).toContain('twitter: null');
    // alternates: null — prevents DriveBook canonical URL inheriting
    expect(customDomainSource).toContain('alternates: null');
    // Must NOT use description: undefined (not a reliable override)
    const noTenantBlock = customDomainSource.slice(
      customDomainSource.indexOf('function noTenantMetadata'),
      customDomainSource.indexOf('function noTenantMetadata') + 400
    );
    expect(noTenantBlock).not.toContain('description: undefined');
  });

  it('A12 — generateMetadata checks isOwnDomain defensively', () => {
    expect(customDomainSource).toContain('isOwnDomain(customDomain, rootDomain)');
  });

  it('A13 — generateMetadata only uses verified domain records', () => {
    expect(customDomainSource).toContain('domainVerified: true');
    expect(customDomainSource).toContain('resolveBusinessDomain');
  });
});

// ── isOwnDomain classification for layout conditional ─────────────────────────

describe('WLA-013: isOwnDomain classification for layout conditional', () => {
  it('C01 — main DriveBook domain is classified as own domain', () => {
    expect(isOwnDomain('drivebook.com.au', ROOT)).toBe(true);
  });

  it('C02 — DriveBook subdomain is classified as own domain', () => {
    expect(isOwnDomain('www.drivebook.com.au', ROOT)).toBe(true);
    expect(isOwnDomain('john.drivebook.com.au', ROOT)).toBe(true);
  });

  it('C03 — Vercel preview is classified as own domain', () => {
    expect(isOwnDomain('drivebook-preview.vercel.app', ROOT)).toBe(true);
  });

  it('C04 — custom domain is NOT classified as own domain', () => {
    expect(isOwnDomain('provider-site.com', ROOT)).toBe(false);
    expect(isOwnDomain('my-driving-school.com.au', ROOT)).toBe(false);
  });

  it('C05 — deceptive host is NOT classified as own domain', () => {
    expect(isOwnDomain('evil-drivebook.com.au', ROOT)).toBe(false);
    expect(isOwnDomain('drivebook.com.au.evil.com', ROOT)).toBe(false);
  });

  it('C06 — empty or malformed host is NOT classified as own domain', () => {
    expect(isOwnDomain('', ROOT)).toBe(false);
    expect(isOwnDomain('localhost', ROOT)).toBe(true); // localhost IS own domain
  });

  it('C07 — host with port is handled', () => {
    expect(isOwnDomain('drivebook.com.au:443', ROOT)).toBe(true);
    expect(isOwnDomain('provider.com:443', ROOT)).toBe(false);
  });
});

describe('WLA-013 v4: Business metadata path null safety', () => {
  it('A14 -- Business path uses null not undefined for absent description and ogImage', () => {
    // biz.website?.seoDesc ?? null prevents undefined from inheriting parent DriveBook description
    // biz.website?.seoImage ?? null prevents undefined from failing OG image resolution
    expect(customDomainSource).toContain('biz.website?.seoDesc ?? null');
    expect(customDomainSource).toContain('biz.website?.seoImage ?? null');
  });

  it('A15 -- Business path has no ?? undefined patterns', () => {
    // No field in the Business metadata path should fall back to undefined.
    // Extract the Business path section from generateMetadata to verify.
    const bizStart = customDomainSource.indexOf('const title = biz.website?.seoTitle');
    const bizEnd = customDomainSource.indexOf('function noTenantMetadata');
    const bizSection = customDomainSource.slice(bizStart, bizEnd);
    expect(bizSection).not.toContain('?? undefined');
  });
});
