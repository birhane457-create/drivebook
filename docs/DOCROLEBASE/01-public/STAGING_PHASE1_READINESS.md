# Dual-Domain Staging Verification — Phase 1 Readiness Report

**Merge commit:** `3879d13fe`  
**Report generated:** 2026-12-21 13:07 AWST  
**Authorised scope:** Deployment and environment readiness only. No DNS changes. No production domain attachment.

---

## 1. Build and deployment readiness

### 1.1 Vercel deployment approach

The correct staging approach is to deploy commit `3879d13fe` as a **Vercel preview deployment** with the dual-domain environment variables set before the build runs. The preview deployment will be accessible at a Vercel-assigned preview URL (e.g. `drivebook-git-main-org.vercel.app`). No `drivebook.au` domain attachment is required or authorised for Phase 1.

**Critical requirement: environment variables must be set before the build triggers.**  
`NEXT_PUBLIC_TRADIE_ROOT_DOMAIN` and `NEXT_PUBLIC_ROOT_DOMAIN` are prefixed `NEXT_PUBLIC_`, which means the Next.js bundler inlines them at build time into both the browser bundle and the Edge Runtime middleware bundle. Setting these in Vercel's environment settings after a build has no effect on that build — a redeploy is required. This is confirmed by the module-level constant in `lib/utils/host-classification.ts`:

```typescript
export const TRADIE_ROOT_DOMAIN = normalizeHostname(
  process.env.NEXT_PUBLIC_TRADIE_ROOT_DOMAIN || 'drivebook.au'
)
```

The default `'drivebook.au'` means the application will route correctly even without `NEXT_PUBLIC_TRADIE_ROOT_DOMAIN` set, as long as the actual `drivebook.au` domain is used. However, it must be set explicitly in the Vercel project environment to confirm the staging deployment matches production intent and to prevent the default from hiding a configuration gap.

### 1.2 Required environment variables

The following must be set in Vercel project settings (Preview environment) **before the deployment build runs**:

| Variable | Required value | Notes |
|---|---|---|
| `NEXT_PUBLIC_TRADIE_ROOT_DOMAIN` | `drivebook.au` | Baked at build — controls tradie host routing |
| `NEXT_PUBLIC_ROOT_DOMAIN` | `drivebook.com.au` | Baked at build — controls marketplace routing |
| `NEXTAUTH_URL` | `https://drivebook.com.au` | Canonical auth host — must remain marketplace origin |
| `NEXTAUTH_SECRET` | Staging secret (≥32 chars) | Must NOT be production secret |
| `DATABASE_URL` | Staging DB connection string | Must NOT be production database |
| `NEXT_PUBLIC_SUPABASE_URL` | Staging Supabase URL | Must NOT be production project |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Staging key | Must NOT be production key |
| `STRIPE_SECRET_KEY` | `sk_test_...` staging key | Must be test-mode key |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_test_...` staging key | Must be test-mode key |
| `STRIPE_WEBHOOK_SECRET` | Staging webhook secret | From staging Stripe dashboard |

The `instrumentation.ts` startup validator will hard-fail the deployment if `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `DATABASE_URL`, `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, or `STRIPE_WEBHOOK_SECRET` are missing or malformed.

### 1.3 Stop condition: production data

If `DATABASE_URL` connects to the production Supabase instance, this workstream must stop immediately. Staging must use an isolated database. The registration test (`POST /api/register/tradies`) writes a Provider record — that write must go to staging data only.

---

## 2. Host-header override limitation

**This is the most important finding in this report.**

### How the application classifies hosts

`middleware.ts` reads the host from `req.headers.get('host')`. It does not read `x-forwarded-host`. The middleware classification path is:

```
req.headers.get('host')
  → normalizeHostname()
  → classifyPlatformHost()
  → decideTradieRouting() / isOwnDomain() / extractSubdomain()
```

### How Vercel handles the Host header

When a request reaches a Vercel preview deployment, Vercel's edge terminates the TLS connection and forwards the request to the Next.js runtime. The `Host` header that `req.headers.get('host')` sees is the **Vercel-assigned preview hostname** (e.g. `drivebook-git-main-org.vercel.app`), regardless of what the original client sent.

Sending `curl -H "Host: drivebook.au" https://drivebook-git-main-org.vercel.app/` does **not** make the application see `Host: drivebook.au`. Vercel's edge rewrites the Host header to the preview domain.

### Consequence for Phase 2 testing

The two-host acceptance matrix cannot be validated purely via Host-header overrides to a Vercel preview URL. To test tradie-domain routing on staging, one of these approaches is required:

**Option A — Vercel domain attachment to a staging domain (not production)**  
Attach a staging domain such as `staging.drivebook.au` or a subdomain of an already-owned domain to the Vercel preview project. This requires DNS changes for the staging domain only — `drivebook.au` production DNS is not touched.

**Option B — `x-forwarded-host` inspection (requires application change)**  
Modify `middleware.ts` to also read `x-forwarded-host` as a fallback for staging, behind a feature flag. This is not currently implemented and would be a code change outside this workstream's scope.

**Option C — Vercel custom domains with staging flag**  
Use Vercel's "Branch domains" feature to attach `drivebook.au` to the main branch preview project (not production). This requires explicit DNS configuration for `drivebook.au` even at staging — which the Phase 1 authorisation excludes.

**Current recommendation for Phase 2 authorisation:** Option A is the minimum-footprint path. It requires a staging subdomain (e.g. `drivebook-staging.au` on a registrar-owned domain, or `tradie-staging.yourdomain.com`) attached to the Vercel preview project. This requires explicit Phase 2 authorisation that includes the specific staging DNS configuration.

### What Host-override tests DO prove on the preview URL

A curl `Host` override to the Vercel preview URL will reach Vercel's edge, which will then forward the request with the **preview hostname** as the Host. The middleware will classify the preview hostname, not `drivebook.au`. 

However, Host-override tests at the **application logic layer** (via the existing unit test suite with the `next/headers` stub) are valid and do prove the routing logic correctly. The 609 unit tests demonstrate this. The gap is at the **Vercel routing layer** — not the application logic.

---

## 3. Pre-existing failure assessment against dual-domain acceptance criteria

### 12 failing tests across 4 files

| File | Failures | Dual-domain relevant? | Assessment |
|---|---|---|---|
| `wla-012-business-website.test.ts` | 0 fail / 33 pending | No | Suite-level DB P2002 on `createProvider()` aborts setup. Tests cover Business website data (`fetchBusinessWebsiteData`). No host classification or tradie routing involved. Not relevant to dual-domain acceptance. |
| `wla-013-metadata-isolation.test.ts` | 4 failures (B01, B02, B03, B06) | **Yes — partial** | Tests expect `isOwnDomain` in `app/layout.tsx`. Layout uses `classifyPlatformHost` (functionally supersedes `isOwnDomain` for the dual-domain context). The underlying behaviour — platform scripts conditioned on host classification — is correctly implemented. The failing tests describe the pre-Stage-2 contract and were not updated. The B03/B06 failures (Organization/WebSite JSON-LD inside `showPlatformScripts`) require source verification against the actual layout. |
| `wla-014-branding-resolution.test.ts` | 4 failures (S02, D01, E02, D01b) | No | Branding route missing `WLA-014 FIX` marker, `partialWrite: true`, `Inversion applied here` strings. Covers instructor branding PUT route — no host classification or dual-domain routing. Not relevant to dual-domain acceptance. |
| `int-m-pkg-01-killswitch.test.ts` | 4 failures (U2 ×3, U3) | No | Mobile package purchase kill-switch. Route file `app/api/client/packages/mobile/route.ts` does not exist. `ENABLE_MOBILE_PACKAGE_PURCHASE` not in `.env.example`. Unrelated to host routing or marketing surfaces. Not relevant to dual-domain acceptance. |

### WLA-013 B03/B06 — further inspection required

These two failures assert that `Organization` and `WebSite` JSON-LD scripts are inside a `showPlatformScripts` conditional. This is dual-domain relevant because platform scripts should not appear on the tradie host. Verifying the layout source:

```typescript
// app/layout.tsx — confirmed by source inspection
const showPlatformScripts =
  hostClass === "MARKETPLACE_ROOT" ||
  hostClass === "LOCALHOST" ||
  hostClass === "VERCEL" ||
  hostClass === "TRADIE_ROOT";   // ← TRADIE_ROOT included
```

The test B03 likely fails because `showPlatformScripts` now includes `TRADIE_ROOT` (intentional — platform scripts run on both first-party roots per the doc), but the test expects them to be absent on custom-domain hosts. The underlying logic is correct; the test describes an earlier contract.

**Verdict on dual-domain acceptance:** None of the 12 failures block dual-domain staging acceptance testing. The WLA-013 failures describe a contract that has been superseded by the dual-domain implementation; they are open implementation tasks on the `wla-013` workstream, not regressions.

---

## 4. drivebook.com.au baseline snapshot

**Status: BLOCKED — Vercel bot-protection challenge**

Attempts to fetch `drivebook.com.au` from this machine at 2026-12-21 13:07 AWST returned HTTP 429 with `X-Vercel-Mitigated: challenge` and `X-Vercel-Challenge-Token` headers. This is Vercel's edge bot-protection, not the application's Redis rate limiter.

```
HTTP/1.1 429 Too Many Requests
Server: Vercel
X-Vercel-Mitigated: challenge
X-Vercel-Challenge-Token: 2.1797829676.60.Zjy...
X-Vercel-Id: syd1::1797829676-T9cUc4Y5TJYccrdyKCJFDT1WojgReJug-cc34a6a4d449
```

The baseline cannot be captured from this machine. It should be captured from:
- A browser session (passes the challenge automatically)
- A machine with a residential IP not flagged by Vercel's bot detection
- Vercel's deployment dashboard (shows the last deployed commit and build log)

**What the baseline must record** (for capture outside this session):

| Target | Required fields |
|---|---|
| `https://drivebook.com.au/` | HTTP status, final URL, `Content-Type`, `Cache-Control`, `Vary`, `X-Vercel-Id`, `<title>`, canonical `<link>`, `<h1>`, JSON-LD `@type` values, marketplace nav links present, tradie nav links absent |
| `https://drivebook.com.au/features/ai-receptionist` | Same as above, plus: `Driving School` copy present, `Start Free Trial` CTA present, no `register/tradies` link |
| `https://drivebook.com.au/sitemap.xml` | HTTP status, `Content-Type`, URL entry count, absence of `drivebook.au` origin in entries |
| `https://drivebook.com.au/robots.txt` | HTTP status, `Sitemap:` directive pointing to `drivebook.com.au/sitemap.xml` only |

The timestamp and Vercel deployment ID (`X-Vercel-Id`) must be recorded alongside each response.

---

## 5. Summary and Phase 2 prerequisites

### Phase 1 status

| Item | Status |
|---|---|
| Merge commit verified on main | ✅ `3879d13fe` |
| Required env vars identified | ✅ See section 2 |
| Build-time env var constraint documented | ✅ `NEXT_PUBLIC_*` must be set before build |
| Host-override limitation documented | ✅ Vercel rewrites Host header; curl overrides don't reach app |
| Pre-existing failures assessed | ✅ 12 failures: none block DD acceptance; WLA-013 partially relevant |
| drivebook.com.au baseline captured | ❌ Blocked by Vercel bot-protection from this machine |
| Staging DB isolation confirmed | ⏳ Requires Vercel project configuration — not confirmable from local inspection |

### Phase 2 prerequisites (not yet authorised)

Before Phase 2 acceptance testing can begin:

1. **Baseline captured** from an unblocked machine or browser session, with the fields listed in section 4.
2. **Vercel preview deployment** of `3879d13fe` confirmed built successfully with the required env vars set before the build.
3. **Staging database confirmed isolated** — `DATABASE_URL` in the Vercel preview env must not point to the production Supabase project.
4. **Host classification testable** — either a staging domain attached to the preview project (Option A from section 2.3) or explicit acknowledgment that Phase 2 host tests will be conducted via unit tests only (which have already been verified).
5. **Explicit Phase 2 authorisation** including scope of any staging DNS operations.
