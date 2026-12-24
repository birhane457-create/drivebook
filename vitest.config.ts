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
    // Note: poolOptions.forks.singleFork was removed in Vitest 4; singleFork
    // is now a top-level option under test.
    singleFork: true,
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
    // DATABASE_URL guard moved to lib/services/receipt/__tests__/setup.ts
    // (Vitest 5 evaluates vitest.config.ts env: at main-process startup before
    // worker context exists; the IIFE caused a 'Cannot read config' crash).
    // The setupFile sets DATABASE_URL and enforces the isolated-database guard.
    // testTransformMode was removed in Vitest 4; test files are always transformed.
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
  // Note: esbuild.jsx at root level was removed in Vite 6; moved to optimizeDeps.
  optimizeDeps: {
    esbuildOptions: {
      jsx: 'automatic',
    },
  },
})
