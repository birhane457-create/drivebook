# Dual-Domain Architecture — Marketplace and Tradies Landing

## Domain responsibilities

| Domain | Role |
|---|---|
| `drivebook.com.au` | Consumer marketplace, canonical authentication host, canonical registration host for BOTH account families |
| `drivebook.au` | DriveBook for Tradies marketing landing — SaaS positioning for trade and service businesses |

One Next.js application, one Prisma database, one authentication infrastructure, one provider dashboard. `drivebook.au` serves marketing content only; every account action links to the canonical marketplace origin.

## Host classification

`lib/utils/host-classification.ts` is the single classifier.

- Marketplace root and its subdomains classify `MARKETPLACE_ROOT`; provider slug semantics continue to derive only from this root.
- `NEXT_PUBLIC_TRADIE_ROOT_DOMAIN` (default `drivebook.au`) defines the tradie root. Bare classifies `TRADIE_ROOT`, `www.` classifies `TRADIE_WWW`, and every other label ending in `.<tradie root>` — including nested labels such as `foo.bar.drivebook.au` — classifies `TRADIE_UNSUPPORTED`.
- `localhost`, `.localhost`, `vercel.app` and its subdomains classify as platform infrastructure hosts.
- Everything else classifies `CUSTOM` and continues to resolve only verified provider/BusinessDomain tenants via `/custom-domain`. Spoof-resistant boundary checks apply to both roots: `evil-drivebook.au`, `drivebook.au.evil.com`, `evil-drivebook.com.au` and `drivebook.com.au.evil.com` are all `CUSTOM`.

## Middleware routing (drivebook.au family)

`lib/utils/tradie-routing.ts` holds the pure decision function `decideTradieRouting(host, method, pathname)`; middleware only executes its verdicts.

| Host | Method | Path | Action |
|---|---|---|---|
| `www.drivebook.au` | GET/HEAD | any | 308 → `https://drivebook.au` + path/query |
| `www.drivebook.au` | other | any | 405, `Allow: GET, HEAD` |
| bare | GET/HEAD | `/` | rewrite → `/tradie-home` |
| bare | other | `/` | 405, `Allow: GET, HEAD` |
| bare | GET/HEAD | allow-listed artefacts (`/_next/*`, `/static/*`, `/favicon.ico`, `/favicon.svg`, `/manifest.webmanifest`, `/sitemap.xml`, `/robots.txt`) | pass-through |
| bare | GET/HEAD | any other path | 308 → marketplace canonical origin + path/query |
| bare | POST/PUT/PATCH/DELETE/OPTIONS | non-landing | direct 404 — never forwarded |
| unsupported label (incl. nested) | GET/HEAD | any | rewrite → `/unsupported-host` (status-owning 404 route, `no-store`, `noindex`) |
| unsupported label | other | any | direct 404 — no rewrite, no downstream execution |

The tradie host is never an alternate API host: non-GET requests die at the edge. Static-asset coverage is deliberate: the middleware matcher is widened to also match Next chunk/image paths and public asset extensions, so unsupported `.au` labels return the deterministic 404 even for images (e.g. `/og-image.png`) and `www` asset requests still 308 to the bare root. The marketplace root passes assets through unchanged, and verified custom domains keep serving their assets through an explicit asset-skip branch — no broad public-path bypass weakens auth, custom-domain or maintenance controls.

## Request-header sanitisation

The spoofed `x-custom-domain` request-header strip (WLA-017) runs for EVERY host immediately after the maintenance gate and CONTINUES the middleware decision tree — removal never terminates processing. Tradie routing, custom-domain rewriting, marketplace slug extraction and edge auth all still execute when the forged header is present, and the cleaned header set is forwarded on every next()/rewrite() response. Middleware-execution tests assert this against the real middleware function for the tradie root, a marketplace protected path, a marketplace slug host and a verified custom domain.

Host authority: classification and routing read the request `Host` header only. `X-Forwarded-Host` is never consulted, so forged values cannot change classification or routing.

## Registration

Canonical surfaces, both on `drivebook.com.au`: page `/register/tradies`; API `POST /api/register/tradies`.

- Shared pipeline: `lib/registration/perform-registration.ts`, entered with validated input. It carries duplicate-email pre-write checks, bcrypt hashing, verification-token creation, template existence gates, derivation, the 30-second User/Provider/link/trial transaction, non-fatal template creation and email dispatch — behaviour parity with the previous inline route.
- Shared rate limit: `lib/registration/rate-limit.ts` runs before body parsing in both endpoints against ONE `'register'` namespace keyed by IP. Alternating endpoints cannot multiply attempts, and malformed bodies still consume admitted attempts (the sixth admitted request after five receives 429).
- Server-selected model: the tradie route's schema omits `businessModel`, so a client-supplied `"businessModel":"MARKETPLACE"` parses and is never read — deliberate discard. The route invokes `performRegistration(data, { forceBusinessModel: 'SAAS' })`; persisted Providers are `businessModel=SAAS`, `paymentMode=PLATFORM`, `industry` from the tradie enum.
- Industry allow-list: exactly `plumber`, `electrician`, `beauty`, `tax`. `driving`, `builder`, `handyman`, `cleaner` and unknown values are rejected pre-write with no partial records.
- Attribution (`src`, referer, origin) never influences model selection.

### SaaS terms consent contract

`lib/config/registration-constants.ts` is the sole publication authority (`SAAS_TERMS_PUBLISHED`, `SAAS_TERMS_VERSION`); browsers never supply versions.

| Publication state | User acceptance | Result |
|---|---|---|
| Published with valid version | `saasTermsAccepted: true` | Provider records `SAAS_TERMS` / `ACCEPTED` / server version / timestamp |
| Published with valid version | missing or false | 400 pre-write (`SAAS_TERMS_REQUIRED`) |
| Published without a version | any | fail-closed pre-write rejection — an ACCEPTED record without a version never persists |
| Unpublished | missing or false | no acceptance recorded; `commercialAgreementStatus` remains `PENDING` |

Privacy consent (`privacyAccepted`, server `PRIVACY_POLICY_VERSION`) is recorded independently and never substitutes for contractual acceptance. Marketplace Instructor Terms handling is unchanged.

### Post-registration SaaS acceptance

The authenticated later-acceptance flow is `POST /api/instructor/saas-terms`, surfaced by the dashboard acceptance action for PENDING SaaS providers (`components/dashboard/SaasTermsAcceptance.tsx`). The component shows the published terms link with its server version, requires an explicit checkbox tick, and posts the affirmative `{ accepted: true }` signal the route demands. Authentication alone is never consent: any request lacking that affirmative body — missing body, `accepted:false`, malformed JSON — returns 400 `ACCEPTANCE_REQUIRED` with zero writes, asserted by integration tests alongside the 401/403/409/503 contracts. Ownership remains structural: the route reads no provider identifier from the request; the acting provider derives solely from the session, so a caller can only accept for their own account. Marketplace providers are refused 403 `NOT_SAAS`, leaving Instructor-Terms acceptance untouched. The underlying primitive `recordSaasTermsAcceptance(providerId)` refuses while terms are unpublished (409) or versionless (503), always records the SERVER version, is idempotent for same-version ACCEPTED providers, and writes only the agreement columns — activation, subscription and access controls are unaffected, so PENDING can never be mistaken for acceptance. The full journey (PENDING provider → publication flip → server-version ACCEPTED, plus consent-less, unauthenticated and Marketplace refusals) is covered by `__tests__/integration/registration/saas-terms-acceptance.test.ts`.

## Landing, SEO and structured data

- `/tradie-home` renders the tradie landing (`components/tradies/*`): four register CTAs; Builder, Handyman and Cleaner are labelled Coming soon with waitlist links to `/contact` — never industry substitution. The contact page does not read query parameters, so waitlist context lives in visible link copy.
- Structured data on the tradie host is `Organization` + `SoftwareApplication` only. `LocalBusiness` is omitted — the page markets software, not a physical local business. Marketplace Organization/WebSite/OfferCatalog JSON-LD and the RSS link remain marketplace-only. Platform scripts — including the shared Google Ads conversion tag — intentionally render on BOTH first-party roots so tradie landing conversions are tracked; per-domain Ads configuration remains a deployment-time decision.
- Canonical/OG/JSON-LD bases resolve per host (`app/layout.tsx`): marketplace keeps the `NEXTAUTH_URL` base byte-for-byte; the tradie root is self-canonical on its origin.
- Sitemaps and robots are host-aware (`app/sitemap.ts`, `app/robots.ts`): the tradie host emits a tradie-only sitemap covering the landing origin, the four active industry pages, the `/features` capability overview and all eight shared feature routes (`ai-receptionist`, `online-booking`, `payments`, `calendar`, `client-management`, `custom-domain`, `analytics`, `marketing`), each self-canonical on the tradie origin; the marketplace host keeps the full existing output. Marketplace-exclusive feature paths (`/features/student-progress`, `/features/multi-instructor`) and the noindex registration page are excluded from both sitemaps. `sitemap-host-separation.test.ts` enforces this split at source level. The marketplace host keeps the full existing output and its own robots sitemap pointer; host-classification runtime behaviour on Vercel is verified under the Phase 1 staging gate, not by these source-level tests.

## Deployed-cache verification gate

Unit tests cannot establish deployed CDN behaviour. Before production cutover, on the two real hostnames: fetch `/` and `/sitemap.xml` alternately at least five rounds with client caching disabled; assert each host's canonical/OG/JSON-LD absolute URLs and sitemap sets stay host-correct every round and that an edge purge between rounds does not flip either host's payload. `x-host-family` diagnostics may be emitted but are not a mitigation. Production deployment requires this gate plus separate approval.

## Rate-limit IP provenance and fallback limitation

The limiter reads `x-forwarded-for` with a shared `'unknown'` fallback — identical to the pre-existing marketplace posture. Deployed proxy verification must confirm the header is edge-injected and not client-rotatable; until verified, treat bypass-by-forged-forwarded-IP as an open operational risk. Absent a usable IP, all such requests share the single `'unknown'` bucket and can mutually block. Changing the trust model is out of scope for this phase.

## Deployment and rollback

Deploy: merge the branch, set `NEXT_PUBLIC_TRADIE_ROOT_DOMAIN`, attach `drivebook.au` (+ www→bare) in Vercel, point DNS, run the routing smoke matrix and the cache gate above, then submit `https://drivebook.au/sitemap.xml` to its own Search Console property.

Rollback: revert the branch's commits, redeploy, optionally detach the Vercel domain and remove the env var. No database, Stripe, NextAuth or tenant state changes are involved.

## Change surface

Sources: `lib/utils/host-classification.ts`, `lib/utils/tradie-routing.ts`, `middleware.ts`, `app/layout.tsx`, `app/sitemap.ts`, `app/robots.ts`, `app/tradie-home/page.tsx`, `app/unsupported-host/route.ts`, `app/register/tradies/page.tsx`, `app/api/register/route.ts`, `app/api/register/tradies/route.ts`, `lib/registration/schema.ts`, `lib/registration/rate-limit.ts`, `lib/registration/perform-registration.ts`, `lib/registration/accept-saas-terms.ts`, `components/tradies/*`, `.env.example`.

Tests: `__tests__/unit/host-classification.tradie.test.ts`, `__tests__/unit/middleware-tradie-routing.test.ts`, `__tests__/integration/registration/{tradies-endpoint,marketplace-parity,concurrent-duplicate,rate-limit-shared-bucket}.test.ts`, `__tests__/integration/security/tradie-host-header.test.ts`.

## Isolated test-database alignment procedure

Database-backed registration suites run against the local isolated test database after two additive steps: `npx prisma migrate deploy` for tracked migrations, then `scripts/test-db-drift-alignment.sql` via `prisma db execute`. The alignment file carries schema columns that exist in production and in `prisma/schema.prisma` but were created historically outside tracked migrations (`User.ownershipOtp*`, `Provider.minAdvanceHours`); without them the generated client's User/Provider selects fail with P2022 before any registration logic executes. The file is additive-only and is NEVER executed against production.
