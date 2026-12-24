# DriveBook State Tracker

Single authoritative record. Every workstream is tracked on three dimensions:
implementation (code written), verification (behaviour passed), integration
(accepted into canonical main). No item is complete until Integration says so,
regardless of which agent implemented it.

Legend: Done / Partial / None for each dimension; Evidence names the gate or
artefact that supports the claim.

## Baseline

- Canonical baseline: `main` @ `cec66f9c3` — Stage 6 merged, AI lifecycle-proof verification closed (DB-1..DB-5 PASS), 598/0 test baseline.
- Deployed production commit: unknown (Vercel account blocked).

## Tracker

| Item | Implementation | Verification | Integration | Evidence |
|---|---|---|---|---|
| Dual-domain marketplace + tradie platform | Done | Done (local route/content, 612-test suite, build 549/549) | Done — merged `3879d13fe` | main history; LOCAL_PREVERIFICATION_NOTES.md |
| Tradie sitemap all-eight capability listing | Done | Done (19 source-level tests) | Done — `ec543a87e` | sitemap-host-separation.test.ts |
| WLA-013 / WLA-014 / INT-M-PKG-01 test alignments | Done | Done (suite 598/0 after fix) | Done — `ae3dc33f7`, `578163995` | baseline diffs |
| act() dropdown test hygiene | Done | Done (78/78, warnings 1→0, TS 0, suite clean) | Pending — PR #19 open, merge blocked pending Vercel status explanation | PR #19 @ `652f5938b` |
| AI avatar voice-guide knowledge (tiers) | Done | Partial (manual transcript evidence; no automated guide tests) | Pending — branch `feat/avatar-guide-knowledge` pushed | avatar repo branch `36a5482` |
| Codex AI-receptionist donor snapshot | Done (frozen) | Source/mocked level only | Rejected as baseline; preserved read-only donor | branch `wip/codex-ai-receptionist-review` @ `3e49243c2` |
| Voice-line ownership architecture | Partial (main: ProviderVoiceLine model, inventory, service, assistant-request) | Partial (voice-line integration tests on main) | Partial — merged model/service; assignment cutover unimplemented | main schema/service |
| December 8 voice_callback_inbox migration | Candidate SQL recovered, hash-verified | None (no DB checksum comparison; provenance unconfirmed) | Parked — excluded from executable chain by Stage 6 tests | candidate SHA-256 BBE0834F…FE76FE20; Stage 6 exclusion test |
| Stage 6 schema reconciliation (saas flag, businessId index, minAdvance 2, Customer converge) | Done | Done (14 targeted tests; TS 0; build 549/549; Database B 8/8; V3 case-sensitive `-cnotcontains`) | Done — merged `8ef156b8e` | stage6-schema-reconciliation.test.ts (14/14); database-b-bootstrap.ps1 (8/8) |
| Clean-bootstrap database validation (C3-0E Database B) | Done — `scripts/database-b-bootstrap.ps1` stub-and-swap procedure | Done — PostgreSQL 14.25, 8/8 checks passed; exact-column-set assertion on Customer (case-sensitive); 62/62 migrations | Done — merged with Stage 6 `8ef156b8e` | Database B: all 8 points PASS |
| C3-0E closure | Partial (plan complete) | Partial | Open | Stage 6 report |
| AI receptionist schema reconstruction | Done — `feat/ai-receptionist-integration` @ `8338008fc` | Done (prisma validate PASS, prisma generate PASS, all 6 model delegates confirmed; Scenario B 13/13 PASS) | Pending review — do not deploy migrations | Integration workspace `e:\DOC\flowstate-wms\drivebook-ai-integration` |
| Migration Scenario B verification | Done | Done — PostgreSQL 14.25; Stage 6 applied (62); lifecycle applied as sole pending (63); Stage 6 not re-applied | Closed | scripts/scenario-b-migration-test.ps1 |
| AI implementation extraction (Priority 2) | Done — 32 files, 0 TSC errors | Done (phone safety policy, Vapi hardening, lifecycle proofs, OTP, wallet reconciliation) | Pending review | feat/ai-receptionist-integration @ 8338008fc |
| AI lifecycle proof database verification (DB-1..DB-5) | Done — Prisma delegate adapter + fixture corrections | Done — PostgreSQL 14.25; DB-1 catalog PASS; DB-2 rollback PASS; DB-3 concurrent PASS; DB-4 expiry+index PASS; DB-5 exact retry PASS | **Closed** | feat/ai-receptionist-integration @ 8338008fc |
| Vitest toolchain assessment | Done — root cause isolated | Done — Vitest 5.1.2 fixes IPC; Windows E: drive path bug blocks upgrade branch; C: NODE_PATH workaround confirmed | Pending upstream Windows fix | docs/VITEST_TOOLCHAIN_ASSESSMENT.md; fix/vitest-5-upgrade @ 086e79c31 |
| Network-guard test setup | Existing failure (pre-existing) | 20/21 Gate N tests PASS; network-guard setup not loaded in C:-runner config | Open — does not invalidate never-issued-token results | booking-lifecycle-proof-routes.test.ts |
| CRIT-1 Authorization concurrency | Contract revision 2 submitted (docs/CRIT1_LOCKING_CONTRACT.md @ 767064f0a): 12 writers, hashtextextended 64-bit keys, null-businessId fail-closed, biz_id reconciled, 6 test scenarios T1-T6, writer count corrected | Not verified | Pending reviewer re-approval before implementation — required before phone mutations | docs/AUTHORIZATION_CONCURRENCY_PROTOCOL.md |
| CRIT-2 Durable refund recovery | Design complete (docs/REFUND_INTENT_OUTBOX.md) | Not verified | Not started — required before production cancellation | docs/REFUND_INTENT_OUTBOX.md |
| OTP challenge security port | Done — `lib/otp/challenges.ts`, `lib/otp/rate-limit.ts` | Extracted, 0 TSC errors | Pending tests | feat/ai-receptionist-integration |
| Booking lifecycle-proof port | Done — `lib/booking/lifecycle-proofs.ts` + 2 files | Extracted, 0 TSC errors | Pending tests | feat/ai-receptionist-integration |
| Wallet reconciliation port | Done — 7 wallet service files | Extracted, 0 TSC errors | Pending tests + wallet uniqueness migration approval | feat/ai-receptionist-integration |
| Core phone-flow endpoints (proposals/keypad/execute/callbacks) | None | None | Not started — to be built on main contracts | Stage 6/next-step plan |
| Live Vapi verification | None | None | Blocked — deployment + runtime checks required | — |
| Phone mutations enablement | None | None | Disabled by policy until WP12 + Vapi gates pass | — |
| Callback persistence | None | None | Blocked on privacy/retention decision | — |
| Phase 1 staging evidence (A preview build / B DB isolation / C marketplace baseline) | None | None | Blocked on Vercel availability | STAGING_PHASE1_READINESS.md |
| WLA-012 suite (33 pending) | Existing tests | Blocked by fixture duplicate-email isolation | Open — separate workstream | suite pending status |
| Production deployment | N/A | N/A | Blocked — Vercel account restoration required | — |

## Ownership split

- Codex: Core architecture, database/migrations, AI receptionist, Vapi.
- Kiro: tradie surfaces, marketplace UI/frontend, extraction branches,
  independent evidence review.
- Integration review: evidence-based acceptance before any adoption into main.
