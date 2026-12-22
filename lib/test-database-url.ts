const LOCAL_DATABASE_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

/**
 * Validate the explicit disposable database URL used by Vitest.
 * The allowlist is checked while loading the test config, before test modules
 * can initialize Prisma or attempt a database connection.
 */
export function getValidatedTestDatabaseUrl(value: string | undefined): string {
  if (!value?.trim()) {
    throw new Error('TEST_DATABASE_URL is required and must target a disposable local drivebook_test database.')
  }

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid local PostgreSQL URL for drivebook_test.')
  }

  const protocol = parsed.protocol.toLowerCase()
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const databaseName = parsed.pathname.slice(1)
  if (
    (protocol !== 'postgres:' && protocol !== 'postgresql:') ||
    !LOCAL_DATABASE_HOSTS.has(hostname) ||
    !/^drivebook_test(?:$|[_-])/i.test(databaseName)
  ) {
    throw new Error('TEST_DATABASE_URL must target a disposable local PostgreSQL database named drivebook_test or drivebook_test_*.')
  }

  return value
}
