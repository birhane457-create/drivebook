import { defineConfig } from 'vitest/config'
import path from 'node:path'

const databaseEnvironmentNames = ['TEST_DATABASE_URL', 'DATABASE_URL', 'DIRECT_URL'] as const
const inheritedDatabaseVariables = databaseEnvironmentNames.filter(name => Boolean(process.env[name]?.trim()))

if (inheritedDatabaseVariables.length > 0) {
  throw new Error(
    `[AI no-database tests] Refusing inherited database environment variables: ${inheritedDatabaseVariables.join(', ')}. ` +
    'Run this configuration without database URLs; it never needs a database.',
  )
}

export default defineConfig({
  // Vite 5 requires envDir to be a string. Point it at a dedicated path that
  // contains no .env files so Vite cannot fall back to the project root.
  envDir: path.resolve(__dirname, '__tests__/setup/_no_env_files'),
  test: {
    globals: true,
    environment: 'node',
    pool: 'forks',
    hookTimeout: 30000,
    testTimeout: 60000,
    setupFiles: ['./__tests__/setup/ai-nodb-network-guard.cjs'],
    include: [
      '__tests__/ai-nodb-harness.test.ts',
      '__tests__/browser-workflows.test.ts',
      '__tests__/voice-browser-route.test.ts',
      '__tests__/voice-receptionist-provider-context.test.ts',
      '__tests__/voice-phone-booking-lookup.test.ts',
      '__tests__/voice-vapi-identity.test.ts',
      '__tests__/voice-vapi-dispatch-integration.test.ts',
      '__tests__/otp-challenges.test.ts',
      '__tests__/otp-routes-security.test.ts',
      '__tests__/phone-confirmation-orchestrator.test.ts',
      '__tests__/phone-callback-orchestrator.test.ts',
      '__tests__/vapi-runtime-contract.test.ts',
      '__tests__/voice-callbacks.test.ts',
      '__tests__/callback-inbox.test.ts',
      '__tests__/final-receptionist-authorization.test.ts',
      '__tests__/bulk-receptionist-final-auth.test.ts',
      '__tests__/receptionist-final-boundary.test.ts',
    ],
    exclude: ['node_modules', 'dist', '.next', '__tests__/integration/**', '__tests__/browser/**'],
    testTransformMode: { web: [] },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
      'next/server': path.resolve(__dirname, './__tests__/stubs/next-server.ts'),
    },
  },
})
