# Dual-Domain Local Pre-Verification Notes

**Workstream:** Local pre-verification only — NOT Phase 2  
**Commit under test:** `ad0e42466` (main)  
**Start timestamp:** 2026-12-21 15:37:40 AWST  
**End timestamp:** 2026-12-21 16:18:15 AWST  
**Environment:** Local dev server (`next dev`) and local build, `localhost:3000`  
**Database:** No production database — `.env.local` placeholder credentials only

> **Important limitation:** All results in this document establish application-level behaviour only.
> They do not prove Vercel edge routing, cache separation between hostnames, real authentication
> flows, or redirect chains under real network requests. Phase 1 (requirements A, B, C)
> remains open and is not satisfied by any result in this document.

---

## 1. Test suite — commit `ad0e42466`

**Command:** `npx vitest run __tests__/unit --reporter=json`

| Metric | JSON reporter | Standard reporter |
|---|---|---|
| Total tests | 612 | 612 |
| Passed | 600 | 567 |
| Failed | 12 | 12 |
| Pending | 0 (33 counted as passed by JSON reporter) | 33 (wla-012 suite-level DB error) |

> The discrepancy between JSON (600) and standard (567) is explained by the JSON reporter
> counting wla-012's 33 pending tests as passed. The standard reporter excludes them.
> Authoritative display: **12 failed | 567 passed (612 total)**.

**Comparison against established baseline (609 total, 12 failed, 33 pending):**  
Count increased by 3 (609 → 612). This is accounted for: the tab-navigation commit
(`edd114709`) added 1 test to `desktop-dropdown-interactions.test.tsx` (33 → 34), and the
`mobile-nav-interactions.test.tsx` fixture reorganisation adjusted the per-audience count.
No unexpected regressions. 12 failures and 33 pending are identical to the documented baseline.

**Per-file breakdown:**

| File | Pass | Fail | Pending |
|---|---|---|---|
| desktop-dropdown-interactions.test.tsx | 34 | 0 | 0 |
| domain-config.test.ts | 14 | 0 | 0 |
| feature-metadata.test.ts | 6 | 0 | 0 |
| feature-nav.test.ts | 32 | 0 | 0 |
| feature-nav-rendered.test.ts | 36 | 0 | 0 |
| feature-pages-marketplace-parity.test.ts | 121 | 0 | 0 |
| features-overview.test.ts | 21 | 0 | 0 |
| gp-financial-fixes.test.ts | 23 | 0 | 0 |
| host-classification.tradie.test.ts | 4 | 0 | 0 |
| int-m-pkg-01-killswitch.test.ts | 6 | 4 | 0 |
| middleware-execution.test.ts | 12 | 0 | 0 |
| middleware-tradie-routing.test.ts | 11 | 0 | 0 |
| mobile-nav-interactions.test.tsx | 44 | 0 | 0 |
| px-01-subscription-page-model.test.ts | 13 | 0 | 0 |
| px-04-analytics-model.test.ts | 13 | 0 | 0 |
| px-05-payout-page-model.test.ts | 14 | 0 | 0 |
| tradie-routing-stage2.test.ts | 7 | 0 | 0 |
| tradies-form.test.ts | 5 | 0 | 0 |
| wla-011-host-classification.test.ts | 54 | 0 | 0 |
| wla-012-business-website.test.ts | 0 | 0 | 33 |
| wla-013-metadata-isolation.test.ts | 24 | 4 | 0 |
| wla-014-branding-resolution.test.ts | 27 | 4 | 0 |
| wla-014-slug.test.ts | 26 | 0 | 0 |
| wla-015-sender-identity.test.ts | 20 | 0 | 0 |

**Pre-existing failure details (unchanged from baseline):**

| File | Failures | Root cause |
|---|---|---|
| wla-012 (33 pending) | Suite-level DB P2002 on `createProvider()` aborts setup | DB not running locally |
| wla-013 (4 failures: B01,B02,B03,B06) | Test expects `isOwnDomain` in layout; layout uses `classifyPlatformHost` | WLA-013 separate workstream |
| wla-014 (4 failures: S02,D01,E02,D01b) | Branding route missing `WLA-014 FIX` / `partialWrite` / `Inversion applied here` strings | WLA-014 separate workstream |
| int-m-pkg-01 (4 failures: U2×3,U3) | Route file doesn't exist; `ENABLE_MOBILE_PACKAGE_PURCHASE` not in `.env.example` | Separate workstream |

---

## 2. TypeScript check

**Command:** `npx tsc --noEmit`  
**Result:** 0 errors

---

## 3. Clean production build

**Command (via cmd.exe, no incremental cache):**
```
cd /d e:\DOC\flowstate-wms\drivebook-s2
npx next build
```

**Pre-build state:** `.next/` deleted, `tsconfig.tsbuildinfo` deleted  
**Environment:** `.env.local` placeholder values (no production secrets, no production database)  
**Exit code:** 0  
**Static pages generated:** `✓ Generating static pages (549/549)`  
**Stderr failure signatures** (`Build error`, `Type error`, `MODULE_NOT_FOUND`, `unhandledRejection`): 0  
**Build completed at:** 2026-12-21 15:49:39 AWST

Expected historical count was 549/549. Result matches.

---

## 4. Application-level host classification checks

**Server:** `next dev` on `localhost:3000`  
**Method:** `curl` with `-H "Host: <hostname>"` override  
**Limitation:** These checks prove application-level routing logic only. On Vercel, the
edge rewrites the `Host` header to the preview domain before the request reaches the
application. These results do not prove Vercel edge behaviour, real network redirects,
or CDN cache separation.

### Status codes

| Label | Host header | Path | Expected | Actual | Result |
|---|---|---|---|---|---|
| MP home | drivebook.com.au | / | 200 | 200 | PASS |
| MP feature page | drivebook.com.au | /features/ai-receptionist | 200 | 200 | PASS |
| MP industry redirect | drivebook.com.au | /industries/plumber | 307 | 307 | PASS |
| MP exclusive feature | drivebook.com.au | /features/student-progress | 200 | 200 | PASS |
| MP tradie register | drivebook.com.au | /register/tradies | 200 | 200 | PASS |
| MP sitemap | drivebook.com.au | /sitemap.xml | 200 | 200 | PASS |
| MP robots | drivebook.com.au | /robots.txt | 200 | 200 | PASS |
| TR home | drivebook.au | / | 200 | 200 | PASS |
| TR features overview | drivebook.au | /features | 200 | 200 | PASS |
| TR shared feature | drivebook.au | /features/ai-receptionist | 200 | 200 | PASS |
| TR exclusive 308 | drivebook.au | /features/student-progress | 308 | 308 | PASS |
| TR exclusive 308 | drivebook.au | /features/multi-instructor | 308 | 308 | PASS |
| TR industry | drivebook.au | /industries/plumber | 200 | 200 | PASS |
| TR sitemap | drivebook.au | /sitemap.xml | 200 | 200 | PASS |
| TR robots | drivebook.au | /robots.txt | 200 | 200 | PASS |
| TR auth-path 308 | drivebook.au | /dashboard | 308 | 308 | PASS |
| CUSTOM host (no DB) | evil-drivebook.au | / | 500 | 500 | PASS (note) |
| TRADIE_UNSUPPORTED | foo.drivebook.au | / | 404 | 404 | PASS |

**Note on `evil-drivebook.au` → 500:** `evil-drivebook.au` does not end in `.drivebook.au`
so `classifyPlatformHost` returns `CUSTOM` (not `TRADIE_UNSUPPORTED`). Middleware correctly
rewrites to `/custom-domain`. That route calls `prisma.provider.findFirst()` which fails
with authentication error because there is no local database. The 500 is a local-DB-absent
artifact, not a routing error. `foo.drivebook.au` ends in `.drivebook.au` → `TRADIE_UNSUPPORTED`
→ `/unsupported-host` → 404, correctly.

---

## 5. Content audience-separation checks

**Method:** HTML body extracted by curl, checked for presence/absence of audience markers.  
**Limitation:** Same as section 4 — application-level only.

### MP `/features/ai-receptionist`

| Check | Result |
|---|---|
| `Driving School` present | PASS |
| `Start Free Trial` present | PASS |
| `teach-with-drivebook` CTA present | PASS |
| `Trade Business` absent | PASS |
| `register/tradies` absent | PASS |
| `For Instructors` nav link present (`href="/for-instructors"`) | PASS |
| `SoftwareApplication` JSON-LD | PASS |
| `FAQPage` JSON-LD | PASS |
| `BreadcrumbList` JSON-LD | PASS |

### TR `/features/ai-receptionist`

| Check | Result |
|---|---|
| `Trade Business` present | PASS |
| `register/tradies` CTA present | PASS |
| `Driving School` absent | PASS |
| `For Instructors` nav link absent | PASS |
| Features dropdown trigger (`aria-expanded=`) present | PASS |
| No `aria-haspopup` (Disclosure Navigation pattern) | PASS |

### TR `/` (tradie landing)

| Check | Result |
|---|---|
| `Register your trade business` CTA | PASS |
| `Industries` nav (`href="/industries/plumber"`) present | PASS |
| Mobile hamburger (`md:hidden`) present | PASS |
| No `For Instructors` link | PASS |
| No `Start Free Trial` | PASS |
| Features nav trigger (`aria-controls="features-dropdown-panel"`) present | PASS |

> Note: `href="/features"` does not appear as a literal anchor in the nav row because the
> Features item renders as a `<button>` (DesktopDropdown trigger, Disclosure Navigation
> pattern). The `/features` overview is reachable as the overview link inside the panel.
> This is correct — the check was updated to verify `aria-controls="features-dropdown-panel"`
> instead, which passes.

### TR `/features` (overview)

| Check | Result |
|---|---|
| All 8 capability card links (`/features/<slug>`) present | PASS |
| `/features/student-progress` card absent | PASS |
| `/features/multi-instructor` card absent | PASS |
| `register/tradies` CTA present | PASS |
| Features nav trigger (`aria-expanded=`) present | PASS |
| Industries nav (`href="/industries/plumber"`) present | PASS |

---

## 6. Host-spoofing protection

**Verification method:** Source code inspection and unit test suite.

`middleware.ts` reads `req.headers.get('host')` only. `x-forwarded-host` is never
consulted. The `forwardedHeadersWithoutSpoofedCustomDomain()` function strips
`x-custom-domain` from forwarded headers on every request (Section 2 of
`DUAL_DOMAIN_LANDING.md`).

The `middleware-execution.test.ts` suite (12 tests, all passing) exercises these paths
against the real middleware function, including:
- Spoofed `x-custom-domain` present: stripped from forwarded headers, routing continues
- Tradie host with spoofed `x-custom-domain`: tradie routing runs, header still stripped
- Marketplace slug host with spoofed header: subdomain rewrite runs, header stripped

Vercel edge-level host-spoofing behaviour is not testable locally and is out of scope for
this pre-verification workstream.

---

## 7. Summary

| Check | Result |
|---|---|
| Test suite (12 failed baseline preserved) | ✅ 12 failed, 567 passed, 33 pending — matches baseline |
| TypeScript | ✅ 0 errors |
| Clean production build | ✅ Exit 0, 549/549, 0 failure signatures |
| Route classification — 17 routes | ✅ 17/17 correct (500 on CUSTOM host is expected without local DB) |
| Content audience separation — 26 checks | ✅ 26/26 (corrected note on Features nav trigger) |
| Host-spoofing protection | ✅ Verified by source + unit tests |

**No code changes were made. No production systems were contacted. No credentials were
used beyond the `.env.local` placeholder values.**

---

## 8. What this document does not establish

- A: Vercel preview build, deployment ID, startup-validator pass
- B: Staging database isolation
- C: Live `drivebook.com.au` baseline

Phase 1 remains open. These results are pre-verification notes and cannot substitute
for requirements A, B, or C.
