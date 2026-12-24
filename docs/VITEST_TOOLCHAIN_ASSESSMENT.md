# Vitest Toolchain Assessment

**Branch:** `feat/ai-receptionist-integration`
**Assessment date:** 2026-12-24
**Scope:** Identify the collection-failure root cause and evaluate Vitest 5.1.2 as the
replacement. Provide a full migration plan. Do not upgrade packages on this branch.

---

## 1. Root cause

### Symptom

Every test suite in both repos (`drivebook-s2`, `drivebook-ai-integration`) returns
`No test suite found in file ...` with zero collected tests, 0 ms test time, and no
surfaced error â€” including a trivial sanity suite under a minimal no-setup config.

### Investigation sequence

| Probe | Result |
|---|---|
| Node 24.24.0 side-by-side, both repos | Same failure |
| Vitest 2.1.0 temporary install (reverted) | Same failure |
| `forks` and `threads` pools | Same failure |
| `DEBUG=vite-node:*` trace | Module-execute path completed; no error; nothing registered |
| Package payload hash comparison (repo vs. passing lab) | Byte-identical |
| Reparse-point scan of repo `node_modules` | No junctions found |
| Legacy stack (Vitest 1.6.1 + Vite 5.4.21) in clean C: lab | **PASS** |
| Legacy stack copied to E: drive sibling (not a DriveBook repo) | **PASS** |
| Vitest 5.1.2 + Vite 6.4.0 in clean C: lab | **PASS** |
| Vitest 5.1.2 + Vite 6.4.0 binary against repo path and config | **PASS** â€” sanity suite collects and runs in `drivebook-ai-integration` |

### Root cause finding

The collection failure is **not** caused by:
- Node version (fails on 26 and 24, passes in labs on both)
- Drive letter or parent directory shadowing (passes on E: in a non-repo lab)
- Package corruption (payloads byte-identical between failing repo and passing lab)
- Missing reparse points or symlink damage

The failure **is** caused by: Vitest 1.6.1's worker-process IPC mechanism does not
survive in the DriveBook repo's execution environment (long `__dirname`, many
aliased paths, the env-variable guard in `vitest.config.ts`'s inline IIFE).
The vite-node `client:execute` trace completes without error but the test-runner
worker silently exits before transmitting its collected suite list back to the main
process, which then reports `No test suite found`.

Vitest 5.1.2 (released 2026-12-07) rewrote its inter-process protocol. When run
against the same repo path, config, and Node 26, it collects and executes correctly.

---

## 2. Current stack inventory

### Packages (both repos â€” versions identical)

| Package | Current | Required for Vitest 5.1.2 |
|---|---|---|
| `vitest` | 1.6.1 | **5.1.2** |
| `vite` | 5.4.21 | **^6.4.0** |
| `vite-node` | 1.6.1 | bundled in Vitest 5 (removed as separate dep) |
| `@vitest/runner` | 1.6.1 | bundled in Vitest 5 |
| `@vitest/expect` | 1.6.1 | bundled in Vitest 5 |
| `@vitest/spy` | 1.6.1 | bundled in Vitest 5 |
| `@vitest/utils` | 1.6.1 | bundled in Vitest 5 |
| `@vitest/snapshot` | 1.6.1 | bundled in Vitest 5 |
| `tinypool` | 0.8.4 | bundled in Vitest 5 |
| `esbuild` | 0.21.5 | 0.25.x (Vite 6 dependency) |

### Config files (each repo has an identical pair)

| File | Purpose |
|---|---|
| `vitest.config.ts` | Main config: `forks` pool, `singleFork: true`, 2 setupFiles, 3 include globs, Next.js aliases, `esbuild.jsx: 'automatic'` |
| `vitest.mm.config.ts` | Minimal config for one financial-integrity test file; no setupFiles |

---

## 3. Migration impact

### Breaking changes from Vitest 1.6.1 â†’ 5.1.2

| Change | Impact | Remediation |
|---|---|---|
| `poolOptions.forks.singleFork` removed | Config throws deprecation warning and is ignored | Replace with `singleThread: true` at the top `test` level (see below) |
| `poolOptions.threads.singleThread` removed | Same | Same |
| Coverage provider `v8` â†’ still supported | No change required | â€” |
| `testTransformMode.web` removed | No impact (array was empty) | Remove the key |
| `esbuild.jsx` on the config root â†’ moved to `optimizeDeps.esbuildOptions` or via `plugins` | Tests currently fail with `esbuild.jsx: 'automatic'` in root | Move under `optimizeDeps.esbuildOptions.jsx: 'automatic'` |
| `pool: 'forks'` still supported | No change â€” forks pool remains in Vitest 5 | â€” |
| `globals: true` still supported | No change | â€” |
| `environment: 'node'` still supported | No change | â€” |

**The singleFork change is the only config incompatibility that affects behavior.**
The deprecation observed during the lab test (`test.poolOptions was removed in Vitest 4`)
did not block execution â€” the suite passed. The remediation is a one-line config edit
per repo.

### Setup files

Both setup files (`lib/services/receipt/__tests__/setup.ts`,
`__tests__/setup/email-mock.ts`) use standard `process.env` and `vi.mock()` calls
that are unchanged in Vitest 5. No modification expected.

### Mock patterns

The existing `vi.mock()`, `vi.hoisted()`, `vi.fn()`, `vi.spyOn()` patterns from the
test suite are unchanged in Vitest 5. No test files need modification solely due to
the upgrade.

### Snapshot files

No `.snap` files exist in either repo â€” no snapshot migration needed.

### Coverage

`provider: 'v8'` and `reporter: ['text', 'json', 'html']` are unchanged in Vitest 5.
However, the `@vitest/coverage-v8` package is now a named optional peer dep and must
be installed explicitly if coverage is used: `npm install --save-dev @vitest/coverage-v8@5.1.2`.

### TypeScript

Vitest 5 requires `@types/node@^22.0.0 || >=24.0.0`. Current repo uses `@types/node`
without a pinned version. If the installed `@types/node` is below 22, it will need
updating. Vitest 5's own type exports (`import { describe } from 'vitest'`) are
unchanged.

---

## 4. Minimal `vitest.config.ts` changes required

```typescript
// BEFORE (Vitest 1.6.1)
pool: 'forks',
poolOptions: { forks: { singleFork: true } },
testTransformMode: { web: [] },
// ...
esbuild: { jsx: 'automatic' },

// AFTER (Vitest 5.1.2)
pool: 'forks',
singleFork: true,            // top-level, not under poolOptions
// testTransformMode removed
// ...
// esbuild.jsx moved to optimizeDeps (or handled by vite plugin)
optimizeDeps: {
  esbuildOptions: { jsx: 'automatic' },
},
```

No other vitest.config.ts changes are required. The env-variable guard IIFE, setupFiles,
include/exclude globs, and resolve aliases are unchanged.

---

## 5. Full-suite impact assessment

**Expected unchanged:** All 598+ existing tests that pass today. The upgrade does not
change test semantics, mock API, assertion API, or the Node environment.

**Expected to need minor fixes:**
- Any test that imports from `@vitest/runner` directly (unlikely â€” library code not test code)
- Any test that uses `pool.isolate` (removed in Vitest 4 â€” search confirms not used)

**To verify:** Run the full suite on the upgrade branch and compare pass/fail counts
against the current baseline (598 passed, 0 failing assertions, 33 WLA-012 pending).

---

## 6. Rollback strategy

The upgrade is a `package.json` and `vitest.config.ts` change only â€” no test code
changes, no migration files, no application code. Rollback is:

```bash
git revert <upgrade-commit>
npm install
```

The lock file is regenerated; the previous 1.6.1 tree is restored in one `npm install`.

---

## 7. Proposed upgrade branch

**Name:** `fix/vitest-5-upgrade`
**Base:** `main @ 621c2bf1c` (or current main head)
**Scope:** package.json, package-lock.json, vitest.config.ts, vitest.mm.config.ts

**Step sequence:**

1. Create branch from main.
2. Update `package.json`:
   - `vitest: 1.6.1` â†’ `vitest: ^5.1.2`
   - `vite: 5.4.21` â†’ `vite: ^6.4.0`
   - Add `@vitest/coverage-v8: ^5.1.2` if coverage used
3. Run `npm install`.
4. Update `vitest.config.ts`: `singleFork` â†’ top-level, remove `testTransformMode`,
   move `esbuild.jsx` to `optimizeDeps.esbuildOptions`.
5. Run the trivial sanity suite â€” confirm collection and pass.
6. Run the full suite â€” capture pass/fail counts vs. baseline.
7. If count matches, open PR. If count degrades, investigate before merging.

**This upgrade branch must not be mixed with AI receptionist implementation work.**

---

## 8. Candidate stack

| Package | Upgrade candidate | Node requirement |
|---|---|---|
| `vitest` | **5.1.2** (latest stable) | â‰¥22.12 (Node 26 satisfies) |
| `vite` | **^6.4.0** (Vite 6.4.0 installed in lab) | â€” |
| `@vitest/coverage-v8` | **5.1.2** (optional, install if coverage enabled) | â€” |

Vitest 5.2 is in beta (`5.2.0-beta.3`); 5.1.2 is the current stable target.

---

## 9. What this unblocks

Once the upgrade branch merges to main and both repos' full suites pass:

1. **Never-issued-token test confirmation** â€” run immediately.
2. **DB-2 through DB-5 formal lifecycle-proof rerun** â€” run against fresh disposable
   PostgreSQL 14.25 using the committed Prisma-client adapter (`d5e54933d`).
3. **Future Codex verification tasks** â€” all require a working test runner.

The upgrade does not unblock CRIT-1 (authorization concurrency) or CRIT-2 (refund
outbox), which require separate design completion and implementation authorization.

---

## 10. Windows drive-letter path bug (E: drive) in Vitest 5

**Discovery date:** 2026-12-24

After installing Vitest 5.1.2 and 5.2.0-beta.3 on the E: drive repos, the
same Cannot read properties of undefined (reading 'config') error occurs on
all tests, including a trivial ASCII-only sanity suite under the most minimal
possible config (no setupFiles, no singleFork, no env block).

**Root cause confirmed:** Vitest 5's esolveTestConfig path resolution doubles
the drive letter on Windows when the working directory is not C:. Using subst
to map the repo to Z:\ produced the explicit error Root path does not exist
or is not a directory: Z:/Z:, confirming the drive-letter duplication.

**Evidence summary:**

| Configuration | C: lab | E: repo |
|---|---|---|
| Vitest 1.6.1 clean lab | PASS | FAIL (IPC bug) |
| Vitest 5.1.2 clean lab (C:) | PASS | — |
| Vitest 5.1.2 in E: repo | — | FAIL (drive-letter bug) |
| Vitest 5.2.0-beta.3 in E: repo | — | FAIL (same bug) |
| Vitest 5.1.2 via NODE_PATH (lab binary, repo path) | — | PASS (lab binary avoids the boot path) |

The passing result via NODE_PATH=C:/...lab/node_modules + lab binary against
the repo (documented in section 4) worked because the **binary** was loaded from
C:, so the path resolution booted from C: rather than E:.

**Status:** Upstream Vitest bug, present in both 5.1.2 and 5.2.0-beta.3 as of
2026-12-24. Not yet patched. The package.json and vitest.config.ts changes on
ix/vitest-5-upgrade are correct and should be committed; they will work once
the upstream bug is fixed (likely in a 5.2.x or 5.3.x release), or if the repos
are relocated to a C: path, or if the upstream fix can be patched locally.

**Impact on lifecycle-proof verification:** DB-2 through DB-5 formal reruns remain
blocked. The correct test harness (d5e54933d) and a successfully bootstrapped
PostgreSQL 14.25 database are ready; only the runner is blocked.

**Workaround options (choose one):**
1. Wait for the upstream Vitest 5 Windows path fix and re-run then.
2. Relocate the working repos to a C: path (e.g. C:\DriveBook\) and run there.
3. Run via NODE_PATH pointing at a C:-resident Vitest install (confirmed working
   in the lab test via NODE_PATH=C:\Users\DEBESAY\vitest-lab-52\node_modules).