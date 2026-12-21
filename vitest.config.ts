import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Use forks pool: spawns real child processes with full stdio.
    // Worker threads in Node 20 have incomplete stdio which crashes modules
    // that touch process.stdout at load time.
    pool: 'forks',
    // Serialize test files within a single fork. Suites share one PostgreSQL
    // test database with unique-prefix fixtures; parallel forks have repeatedly
    // produced transient unique-constraint/serialization flakes under combined
    // runs. singleFork removes that contention without weakening per-file
    // prefix isolation or safety guards.
    poolOptions: { forks: { singleFork: true } },
    hookTimeout: 30000,
    testTimeout: 60000,
    setupFiles: [
      path.resolve(__dirname, './lib/services/receipt/__tests__/setup.ts'),
      path.resolve(__dirname, './__tests__/setup/email-mock.ts'),
    ],
    include: [
      'lib/**/__tests__/**/*.test.ts',
      '__tests__/**/*.test.ts',
      '__tests__/**/*.test.tsx',
    ],
    exclude: ['node_modules', 'dist', '.next'],
    env: {
      // Guard: POSITIVELY require an isolated test database.
      // TEST_DATABASE_URL must be localhost/127.0.0.1 (any port) or the
      // designated Japan test project. Anything else — including any Supabase
      // pooler host, any *.neon.tech host, or any other remote — is rejected.
      // This is allow-list, not deny-list: an unknown production hostname
      // cannot slip through.
      DATABASE_URL: (() => {
        const url = process.env.TEST_DATABASE_URL || 'postgresql://postgres:testpass@localhost:5433/drivebook_test'
        const isLocal = /@(localhost|127\.0\.0\.1)[/:]/.test(url)
        const isJapanTest = url.includes('zzntmozvppyzeaqautpi')  // designated test project
        if (!isLocal && !isJapanTest) {
          throw new Error(
            `TEST_DATABASE_URL must point at an isolated test database.\n` +
            `Allowed: localhost/127.0.0.1 (any port) or the Japan test project (zzntmozvppyzeaqautpi).\n` +
            `Refusing to run against: ${url.replace(/:[^:@/]+@/, ':***@')}`
          )
        }
        return url
      })(),
    },
    // Explicitly transform test files so Next.js instrumentation hooks
    // cannot intercept them and strip the Vitest test context.
    testTransformMode: {
      web: [],
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: ['node_modules/', '**/__tests__/**', '**/*.config.ts'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
      // Lightweight next/server stub — the real module needs the Next.js runtime.
      'next/server': path.resolve(__dirname, './__tests__/stubs/next-server.ts'),
      // next/link and next/image are only stubs here — tests that render TSX components
      // need them to resolve without the full Next.js runtime.
      'next/link': path.resolve(__dirname, './__tests__/stubs/next-link.ts'),
      'next/image': path.resolve(__dirname, './__tests__/stubs/next-image.ts'),
      // next/navigation is used by some components (not FeatureNav but guard against import errors)
      'next/navigation': path.resolve(__dirname, './__tests__/stubs/next-navigation.ts'),
      // next/headers is a server runtime — stub it so server components can be
      // imported and their inner functions rendered in tests via renderToStaticMarkup.
      'next/headers': path.resolve(__dirname, './__tests__/stubs/next-headers.ts'),
    },
  },
  // Enable automatic JSX runtime so TSX components can be imported in tests
  // without explicit `import React from 'react'` statements. This matches the
  // Next.js build config and does not affect existing .ts test files.
  esbuild: {
    jsx: 'automatic',
  },
})
