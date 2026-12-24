/**
 * Vitest Test Setup
 * Sets test environment variables at module scope
 * MUST run before any Prisma client imports
 */

// CRITICAL: Set test database URL BEFORE any imports
// This prevents accidental production database access during tests.
// Guard: require an isolated test database (localhost/127.0.0.1 or the Japan test project).
// This moved here from vitest.config.ts env: IIFE which is incompatible with Vitest 5.
const _dbUrl = process.env.TEST_DATABASE_URL || 'postgresql://postgres:testpass@localhost:5433/drivebook_test';
const _isLocal    = /@(localhost|127\.0\.0\.1)[/:]/.test(_dbUrl);
const _isJapan    = _dbUrl.includes('zzntmozvppyzeaqautpi');
if (!_isLocal && !_isJapan) {
  throw new Error(
    `TEST_DATABASE_URL must point at an isolated test database.\n` +
    `Allowed: localhost/127.0.0.1 (any port) or the Japan test project (zzntmozvppyzeaqautpi).\n` +
    `Refusing to run against: ${_dbUrl.replace(/:[^:@/]+@/, ':***@')}`
  );
}
process.env.DATABASE_URL = _dbUrl;

// Set default env vars for tests
process.env.SMTP_HOST    = process.env.SMTP_HOST    ?? 'localhost';
process.env.SMTP_PORT    = process.env.SMTP_PORT    ?? '1025';
process.env.SMTP_USER    = process.env.SMTP_USER    ?? 'test';
process.env.SMTP_PASS    = process.env.SMTP_PASS    ?? 'test';
process.env.ADMIN_EMAIL  = process.env.ADMIN_EMAIL  ?? 'admin@test.com';
process.env.NEXTAUTH_URL = process.env.NEXTAUTH_URL ?? 'http://localhost:3000';