import { describe, expect, it } from 'vitest'
import { getValidatedTestDatabaseUrl } from '@/lib/test-database-url'

describe('Vitest database URL safety', () => {
  it.each([
    'postgresql://tester:local-only@localhost:5433/drivebook_test',
    'postgres://tester:local-only@127.0.0.1:5432/drivebook_test_stage1_scratch?schema=public',
    'postgresql://tester:local-only@[::1]:5433/drivebook_test-temp',
  ])('accepts an approved local disposable database URL', url => {
    expect(getValidatedTestDatabaseUrl(url)).toBe(url)
  })

  it.each([
    undefined,
    '',
    'postgresql://tester:placeholder@db.example.test:5432/drivebook_test',
    'postgresql://tester:placeholder@project.supabase.co:5432/drivebook_test',
    'postgresql://tester:placeholder@localhost:5433/production',
    'https://localhost/drivebook_test',
  ])('rejects missing, remote, or non-test database URLs', url => {
    expect(() => getValidatedTestDatabaseUrl(url)).toThrow(/TEST_DATABASE_URL/)
  })
})
