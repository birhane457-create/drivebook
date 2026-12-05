import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import dns from 'dns/promises';
// WLA-006 FIX: extracted to lib/services/vercel-domains.ts for testability
import { addDomainToVercel, removeDomainFromVercel } from '@/lib/services/vercel-domains';

export const dynamic = 'force-dynamic';

// Accepts both Vercel CNAME forms:
//   - the generic shared target we instruct providers to use
//   - the per-domain recommended target Vercel shows in its dashboard
//     (e.g. a19f0656a2e55ca3.vercel-dns-017.com)
// V-02 security note: this is still exact-shape validation, not substring
// matching — an attacker domain like 'attacker-vercel.example.com' or
// 'fake.vercel-dns.com.evil.io' does not match this pattern.
const VERCEL_CNAME_TARGET = 'cname.vercel-dns.com';
const VERCEL_CNAME_PATTERN = /^[a-z0-9][a-z0-9-]*\.vercel-dns(-[0-9]+)?\.com$/;

function isVercelCname(value: string): boolean {
  const v = value.toLowerCase().replace(/\.$/, '');  // tolerate trailing dot
  return v === VERCEL_CNAME_TARGET || VERCEL_CNAME_PATTERN.test(v);
}

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user || session!.user!.role !== 'provider') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const instructor = await prisma.provider.findFirst({
      where: session!.user!.providerId
        ? { id: session!.user!.providerId }
        : { userId: session!.user!.id },
      select: { id: true, subscriptionTier: true, subscriptionStatus: true, trialEndsAt: true, customDomain: true, domainVerified: true },
    });

    if (!instructor) {
      return NextResponse.json({ error: 'Instructor not found' }, { status: 404 });
    }

    // Feature gate: custom domain requires STUDIO+ tier (PREMIUM also qualifies)
    const tier = instructor.subscriptionTier;
    if (!['STUDIO', 'PREMIUM'].includes(tier)) {
      return NextResponse.json({ error: 'Custom domain requires Studio or Premium plan' }, { status: 403 });
    }

    // Feature gate: custom domain not available if trial expired
    if (instructor.subscriptionStatus === 'TRIAL' && instructor.trialEndsAt && new Date(instructor.trialEndsAt) < new Date()) {
      return NextResponse.json({ error: 'Your trial has expired. Upgrade to a paid plan to use custom domains.' }, { status: 403 });
    }

    const { domain } = await req.json();
    if (!domain) {
      return NextResponse.json({ error: 'Domain is required' }, { status: 400 });
    }

    const domainRegex = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;
    if (!domainRegex.test(domain)) {
      return NextResponse.json({ error: 'Invalid domain format' }, { status: 400 });
    }

    // V-01 FIX: Ownership check — reject if another provider already owns this domain.
    // Without this check any provider who can route DNS to Vercel can claim a domain
    // already verified by a different provider. The check must happen before DNS lookup
    // so a domain cannot be stolen by passing DNS validation.
    const existingOwner = await prisma.provider.findFirst({
      where: {
        customDomain: domain,
        domainVerified: true,
        NOT: { id: instructor.id },
      },
      select: { id: true },
    });
    if (existingOwner) {
      return NextResponse.json(
        { error: 'This domain is already verified by another account.' },
        { status: 409 }
      );
    }

    // DNS lookup — check CNAME or ANAME/ALIAS points to Vercel
    // ANAME/ALIAS records don't appear in CNAME lookups — they resolve as A records.
    // So we check CNAME first, then fall back to A record resolution against Vercel's IPs.
    let verified = false;
    let dnsValue = '';
    let dnsMethod = '';

    try {
      // Try CNAME first (works for subdomains and Cloudflare-flattened root domains)
      const cnameRecords = await dns.resolveCname(domain);
      dnsValue = cnameRecords[0] || '';
      dnsMethod = 'CNAME';
      // V-02 FIX: use exact match against the authoritative target constant.
      // The previous check used .includes('vercel') which accepted any CNAME
      // containing the substring (e.g. attacker-vercel.example.com would pass).
      // Exact equality against the constant prevents this.
      verified = isVercelCname(dnsValue);
    } catch {
      // CNAME not found — try A record (ANAME/ALIAS resolves this way)
      try {
        const aRecords = await dns.resolve4(domain);
        if (aRecords.length > 0) {
          // Vercel's edge network uses 76.76.21.x range
          const isVercelIP = aRecords.some(ip =>
            ip.startsWith('76.76.21.') || ip.startsWith('76.76.19.')
          );
          dnsValue = aRecords.join(', ');
          dnsMethod = 'ANAME/A';
          verified = isVercelIP;
        }
      } catch {
        verified = false;
      }
    }

    if (verified) {
      // Auto-add to Vercel project so SSL is provisioned and traffic is accepted
      const vercelResult = await addDomainToVercel(domain);

      // WLA-006 (caller gap): a domain attached to a DIFFERENT Vercel project is a
      // hard conflict — traffic would route to the other project. Verification must
      // NOT proceed: the provider's DB row must not be marked domainVerified for a
      // domain they do not control at the edge. Other Vercel failures (missing
      // config, API down) allow DNS-verified + adminActionRequired flow.
      if (vercelResult.code === 'DOMAIN_IN_USE') {
        return NextResponse.json(
          {
            verified: false,
            domain,
            dnsValue,
            dnsMethod,
            error: vercelResult.error,
            code: 'DOMAIN_IN_USE',
          },
          { status: 409 }
        );
      }

      // WLA-007 FIX: Use DB-level partial unique index to prevent concurrent claims.
      // The migration 20261027000001 creates:
      //   CREATE UNIQUE INDEX "Provider_customDomain_domainVerified_unique"
      //   ON "Provider" ("customDomain") WHERE "domainVerified" = true
      //
      // This means if another provider has already verified the same domain,
      // the update below will throw a P2002 (unique constraint violation).
      // We catch that and return 409.
      //
      // The previous code used a tautological updateMany condition that provided
      // no cross-row protection. The DB index is the only reliable race prevention
      // because the DNS lookup (100-500ms) is too long for a serializable transaction.
      try {
        await prisma.provider.update({
          where: { id: instructor.id },
          data: {
            customDomain: domain,
            domainVerified: true,
            domainVerifiedAt: new Date(),
          },
        });
      } catch (err: any) {
        // P2002 = unique constraint violation — another provider claimed this domain
        if (err?.code === 'P2002') {
          return NextResponse.json(
            { error: 'This domain was claimed by another account. Please contact support.' },
            { status: 409 }
          );
        }
        throw err;
      }

      // If this replaced a previously-verified domain, detach the old one from
      // Vercel so it stops routing to this project. Only verified domains were
      // ever added, so only verified ones need removal. Best-effort: a failure
      // leaves the old domain attached (safe) and is logged for cleanup.
      const oldDomain = instructor.customDomain;
      if (oldDomain && instructor.domainVerified && oldDomain !== domain) {
        const removeResult = await removeDomainFromVercel(oldDomain);
        if (!removeResult.success) {
          console.warn(`[domain-verify] Failed to remove replaced domain ${oldDomain} from Vercel:`, removeResult.error);
        }
      }

      return NextResponse.json({
        verified: true,
        domain,
        dnsValue,
        dnsMethod,
        vercelAdded: vercelResult.success,
        adminActionRequired: !vercelResult.success,
        message: vercelResult.success
          ? 'Domain verified and added to Vercel. SSL will be ready within a minute.'
          : `Domain DNS verified. Note: the domain could not be attached automatically (${vercelResult.error ?? 'Vercel attach failed'}) — admin must add this domain manually in the Vercel Dashboard.`,
      });
    }

    return NextResponse.json({
      verified: false,
      domain,
      dnsValue: dnsValue || null,
      message: dnsValue
        ? `DNS found (${dnsMethod}: ${dnsValue}) but not pointing to Vercel. Check your DNS record value.`
        : `No CNAME or ANAME/A record found for ${domain}. DNS may still be propagating (up to 24h).`,
    });
  } catch (error) {
    console.error('Domain verify error:', error);
    return NextResponse.json({ error: 'Verification failed' }, { status: 500 });
  }
}
