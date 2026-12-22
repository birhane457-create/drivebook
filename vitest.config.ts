import { defineConfig } from 'vitest/config'
import path from 'path'
import { getValidatedTestDatabaseUrl } from './lib/test-database-url'

const testDatabaseUrl = getValidatedTestDatabaseUrl(process.env.TEST_DATABASE_URL)

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Use forks pool: spawns real child processes with full stdio.
    // Worker threads in Node 20 have incomplete stdio which crashes modules
    // that touch process.stdout at load time.
    pool: 'forks',
    hookTimeout: 30000,
    testTimeout: 60000,
    setupFiles: [
      './lib/services/receipt/__tests__/setup.ts',
      './__tests__/setup/email-mock.ts',
    ],
    include: [
      'lib/**/__tests__/**/*.test.ts',
      '__tests__/**/*.test.ts',
    ],
    exclude: ['node_modules', 'dist', '.next'],
    env: {
      // Require an explicitly supplied local disposable database; do not
      // inherit DATABASE_URL or fall back to a shared database.
      DATABASE_URL: testDatabaseUrl,
      DIRECT_URL: testDatabaseUrl,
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
    },
  },
})
