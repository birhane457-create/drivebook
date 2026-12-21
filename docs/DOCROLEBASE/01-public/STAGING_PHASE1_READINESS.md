# Dual-Domain Staging Verification — Phase 1 Readiness Report

**Merge commit:** `3879d13fe`  
**Report generated:** 2026-12-21 13:07 AWST  
**Status:** PARTIALLY COMPLETE — three evidence items outstanding  
**Authorised scope:** Deployment and environment readiness only. No DNS changes. No production domain attachment. No middleware modifications. No Phase 2 acceptance testing.

---

## Phase 1 completion status

| Item | Status | Evidence |
|---|---|---|
| Merge commit verified on main | ✅ Done | `3879d13fe` — 75 files, 8151 insertions |
| Required env vars identified | ✅ Done | Section 1.2 |
| Build-time `NEXT_PUBLIC_*` constraint documented | ✅ Done | Section 1.1 |
| Host-override limitation documented | ✅ Done | Section 2 |
| Pre-existing failures assessed (DD relevance) | ✅ Done | Section 3 |
| WLA-013 classified as separate workstream | ✅ Done | Section 3 — not folded into this workstream |
| Option B (middleware modification) ruled out | ✅ Done | Section 2.3 |
| **Vercel preview build successful, env vars pre-set** | ❌ **Outstanding** | Requires Vercel project access |
| **Staging database isolation confirmed** | ❌ **Outstanding** | Requires Vercel project access — see section 1.4 |
| **Marketplace baseline captured (unblocked source)** | ❌ **Outstanding** | Blocked from this machine — see section 4 |

Phase 1 closes when all three outstanding items have recorded evidence. Option A and Phase 2 require separate approval.

---

## 1. Build and deployment readiness

### 1.1 Vercel deployment approach

Deploy commit `3879d13fe` as a **Vercel preview deployment** with the dual-domain environment variables set before the build runs. No `drivebook.au` domain attachment is required or authorised for Phase 1.

**Critical requirement: environment variables must be set before the build triggers.**

`NEXT_PUBLIC_TRADIE_ROOT_DOMAIN` and `NEXT_PUBLIC_ROOT_DOMAIN` are prefixed `NEXT_PUBLIC_`, which means the Next.js bundler inlines them at build time into both the browser bundle and the Edge Runtime middleware bundle. Setting them in Vercel's environment settings after a build has no effect — a redeploy is required. This is confirmed by the module-level constant in `lib/utils/host-classification.ts`:

```typescript
export const TRADIE_ROOT_DOMAIN = normalizeHostname(
  process.env.NEXT_PUBLIC_TRADIE_ROOT_DOMAIN || 'drivebook.au'
)
```

The default `'drivebook.au'` means the application will route correctly even without the variable set, but it must be configured explicitly to confirm the staging deployment matches production intent and to prevent the default from hiding a configuration gap.

### 1.2 Required environment variables

The following must be set in Vercel project settings (Preview environment) **before the deployment build runs**:

| Variable | Required value | Notes |
|---|---|---|
| `NEXT_PUBLIC_TRADIE_ROOT_DOMAIN` | `drivebook.au` | Baked at build — controls tradie host routing |
| `NEXT_PUBLIC_ROOT_DOMAIN` | `drivebook.com.au` | Baked at build — controls marketplace routing |
| `NEXTAUTH_URL` | `https://drivebook.com.au` | Canonical auth host — must remain marketplace origin |
| `NEXTAUTH_SECRET` | Staging secret (≥32 chars) | Must NOT be production secret |
| `DATABASE_URL` | Staging DB connection string | Must NOT be production database — see section 1.4 |
| `NEXT_PUBLIC_SUPABASE_URL` | Staging Supabase project URL | Must NOT be production project |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Staging key | Must NOT be production key |
| `STRIPE_SECRET_KEY` | `sk_test_...` staging key | Must be test-mode key |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_test_...` staging key | Must be test-mode key |
| `STRIPE_WEBHOOK_SECRET` | Staging webhook secret | From staging Stripe dashboard |

The `instrumentation.ts` startup validator will hard-fail the deployment if `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `DATABASE_URL`, `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, or `STRIPE_WEBHOOK_SECRET` are missing or malformed. A build log that completes without a startup validation error is not sufficient evidence — the validator runs at server startup, not build time.

### 1.3 Stop condition: production data

If `DATABASE_URL` connects to the production Supabase instance, this workstream stops immediately. The registration path (`POST /api/register/tradies`) writes a Provider record. That write must go to staging data only.

### 1.4 Staging database isolation — verification procedure

The verification must establish that the configured database target is not the production Supabase project, **without exposing the connection string or credentials**.

Acceptable verification methods:

1. **Supabase project ID comparison.** A Supabase connection string contains the project reference in the host segment: `db.<project-ref>.supabase.co`. The project reference for the staging database can be compared against the known production project reference. If they differ, isolation is confirmed. No password or full URL needs to be disclosed — only the project reference suffix is needed.

2. **Vercel environment variable environment label.** Confirm in the Vercel project settings that `DATABASE_URL` is configured under the **Preview** environment only, not the Production environment. A screenshot of the Vercel variable settings with the value masked is acceptable evidence that the variable exists and is scoped correctly.

3. **Deployment log probe.** After the preview deployment starts, the application writes a startup log entry. Any log entry that references the Supabase project (e.g. in a connection error or health check) will show the project reference but not credentials.

Evidence to record: the staging Supabase project reference (not the full URL), confirmation it differs from the production project reference, and the Vercel environment label under which `DATABASE_URL` is set.

---

## 2. Host-header override limitation

### How the application classifies hosts

`middleware.ts` reads the host from `req.headers.get('host')`. It does not read `x-forwarded-host`. The middleware classification path is:

```
req.headers.get('host')
  → normalizeHostname()
  → classifyPlatformHost()
  → decideTradieRouting() / isOwnDomain() / extractSubdomain()
```

### How Vercel handles the Host header on preview URLs

When a request reaches a Vercel preview deployment, Vercel's edge terminates TLS and forwards the request to the Next.js runtime. The `Host` header the middleware sees is the **Vercel-assigned preview hostname** (e.g. `drivebook-git-main-org.vercel.app`), regardless of what the client sent.

`curl -H "Host: drivebook.au" https://drivebook-git-main-org.vercel.app/` does **not** make the middleware see `Host: drivebook.au`. Vercel's edge rewrites the Host header.

### What the 609 unit tests prove — and what they do not

The unit tests use a `next/headers` stub that returns a controllable host value. They prove the **application-level classification logic** is correct — the routing decisions, audience resolution, nav content, and structured data are all correct for any given host value.

They do not prove:
- That Vercel's edge forwards the Host header correctly to the middleware
- Cache separation between hostnames at the CDN layer
- Redirect chains and canonical URLs under real network requests
- Middleware behaviour with the actual Edge Runtime on Vercel's infrastructure

This gap is a **Phase 2 concern**, not a Phase 1 blocker.

### Options for two-host Phase 2 testing (not yet authorised)

**Option A — staging domain attachment (recommended)**  
Attach a staging domain to the Vercel preview project. DNS changes apply to the staging domain only — `drivebook.au` production DNS is not touched. Testing on a staging hostname proves edge behaviour for that hostname; it does not by itself prove `drivebook.au` will be configured identically in production. Requires explicit Phase 2 authorisation including the specific staging DNS operation.

**Option B — middleware modification** — ruled out. Changing middleware to accommodate a preview-testing limitation introduces code changes into a merged, reviewed implementation without a functional justification.

**Option C — Vercel branch domain for `drivebook.au`** — excluded. Requires production DNS changes for `drivebook.au`, which are explicitly outside the authorised scope.

---

## 3. Pre-existing failures — dual-domain relevance

WLA-013 is a separate workstream. Its failures are not folded into this workstream and are not a prerequisite for dual-domain staging acceptance.

| File | Fail / Pending | DD-relevant | Assessment |
|---|---|---|---|
| `wla-012-business-website.test.ts` | 0 / 33 pending | No | Suite-level DB P2002 on `createProvider()`. Covers `fetchBusinessWebsiteData`. No host classification or tradie routing. |
| `wla-013-metadata-isolation.test.ts` | 4 / 0 | Partial | B01/B02 expect `isOwnDomain` in `app/layout.tsx`; layout uses `classifyPlatformHost` instead. The underlying behaviour (platform scripts conditioned on host class) is correct. Test contract predates Stage 2 and was not updated. B03/B06 assert JSON-LD is inside `showPlatformScripts` — the layout does gate JSON-LD on `showPlatformScripts`, but `showPlatformScripts` now includes `TRADIE_ROOT` (intentional per the dual-domain design), and the tests were written to a narrower contract. Open WLA-013 workstream item. |
| `wla-014-branding-resolution.test.ts` | 4 / 0 | No | Branding route source-string checks. No host routing. |
| `int-m-pkg-01-killswitch.test.ts` | 4 / 0 | No | Mobile package kill-switch. Route file does not exist. |

None of the 12 failures block dual-domain staging acceptance testing.

---

## 4. Marketplace baseline — capture procedure and status

### Status: OUTSTANDING

This machine received HTTP 429 `X-Vercel-Mitigated: challenge` from all four targets at 2026-12-21 13:07 AWST. The challenge response is diagnostic evidence (Vercel bot-protection is active on this IP), not a valid marketplace baseline. It is recorded here as a diagnostic artefact — it must not be treated as the baseline.

```
Diagnostic only — not the baseline:
HTTP/1.1 429 Too Many Requests
Server: Vercel
X-Vercel-Mitigated: challenge
X-Vercel-Id: syd1::1797829676-T9cUc4Y5TJYccrdyKCJFDT1WojgReJug-cc34a6a4d449
Captured: 2026-12-21 13:07:35 AWST
```

### Capture procedure

Capture from an unblocked browser or machine. The baseline is an **immutable artefact** — record it once and preserve it. If `drivebook.com.au` changes independently after the baseline is captured, record that change separately rather than replacing the baseline.

For each of the four targets, record:

**`https://drivebook.com.au/`**
- HTTP status and any redirect chain (record each hop)
- Response headers: `Content-Type`, `Cache-Control`, `Vary`, `X-Vercel-Id`, `Server`
- Extracted from HTML: `<title>` exact text, canonical `<link href>`, first `<h1>` text
- JSON-LD `@type` values present (e.g. `Organization`, `WebSite`, `SoftwareApplication`)
- Nav markers: at least one marketplace nav link present (e.g. `href="/for-instructors"`); no tradie nav link present (e.g. `href="/industries/plumber"` absent)
- Capture timestamp and Vercel deployment ID from `X-Vercel-Id`

**`https://drivebook.com.au/features/ai-receptionist`**
- Same header fields as above
- `<title>` exact text, canonical `<link href>`, first `<h1>`
- JSON-LD `@type` values
- Audience markers: `Driving School` present in HTML body; `Start Free Trial` present; `register/tradies` absent

**`https://drivebook.com.au/sitemap.xml`**
- HTTP status
- `Content-Type` (must be `application/xml` or `text/xml`)
- URL entry count (number of `<loc>` elements)
- `drivebook.au` absent from all `<loc>` values
- Capture timestamp and `X-Vercel-Id`

**`https://drivebook.com.au/robots.txt`**
- HTTP status
- Full body text (robots.txt is small)
- `Sitemap:` directive present, pointing to `drivebook.com.au/sitemap.xml`
- `drivebook.au` absent
- Capture timestamp and `X-Vercel-Id`

---

## 5. Phase 1 closure requirements

Phase 1 is complete when **all three** of the following have recorded evidence:

### Requirement A — Vercel preview build

Evidence required:
- Vercel deployment ID and URL
- Build log confirmation: build succeeded without errors
- Confirmation that `NEXT_PUBLIC_TRADIE_ROOT_DOMAIN=drivebook.au` and `NEXT_PUBLIC_ROOT_DOMAIN=drivebook.com.au` were set in the Vercel Preview environment before the build ran (Vercel environment settings screenshot with values masked is acceptable)
- Server startup confirmation that `instrumentation.ts` validator passed (no startup validation error in deployment logs)

### Requirement B — Staging database isolation

Evidence required:
- Staging Supabase project reference (not full URL, not password)
- Confirmation it differs from the production project reference
- Vercel environment label under which `DATABASE_URL` is configured (must be Preview, not Production)

### Requirement C — Marketplace baseline

Evidence required:
- The four captured targets with all fields listed in section 4
- Each target timestamped and tagged with `X-Vercel-Id`
- Captured from an unblocked browser or machine
- Stored as an immutable artefact — if `drivebook.com.au` changes after capture, the change is recorded separately, not as a replacement

---

## 6. Authorisation boundaries in force

| Activity | Status |
|---|---|
| DNS changes | ❌ Not authorised |
| Vercel domain attachment (any domain) | ❌ Not authorised |
| Production configuration changes | ❌ Not authorised |
| Middleware modifications | ❌ Not authorised |
| Phase 2 acceptance testing | ❌ Not authorised |
| Option A (staging DNS) | ❌ Requires separate approval |
| Option B (middleware modification) | ❌ Ruled out |
| Capturing marketplace baseline | ✅ Authorised (read-only, unblocked source) |
| Vercel preview deployment setup | ✅ Authorised (staging env only) |
| Staging DB isolation verification | ✅ Authorised (non-credential verification) |
