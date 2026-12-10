/**
 * GP-REC-02 Runtime Verification — CronLock database lease
 *
 * Tests the lease SQL semantics directly against PostgreSQL, covering the
 * reviewer's six scenarios:
 *
 * T1. Atomic claim: two simultaneous INSERT ... ON CONFLICT — only one proceeds.
 * T2. Unexpired lease blocks a second claim.
 * T3. Expired lease: new owner reclaims and proceeds.
 * T4. Old owner's cleanup cannot delete the new owner's lease
 *     (ownership-conditional DELETE with lockedBy).
 * T5. Lease heartbeat renewal (fencing UPDATE) — owner refreshes expiry;
 *     a stale non-owner UPDATE affects 0 rows.
 * T6. Subsequent run acquires after the owner's cleanup delete.
 *
 * Run against local test DB:
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5433/drivebook_test \
 *   npx vitest run __tests__/integration/gp-rec02-cron-lease.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import crypto from 'crypto';

const _url = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL || '';
if (['jflrqxigfiiqednfacuf'].some(h => _url.includes(h))) {
  throw new Error('DATABASE_URL points at Sydney production — refusing to run');
}

const prisma = new PrismaClient();
const LOCK_KEY = 'reconciliation-test';
const LOCK_EXPIRY_MS = 2 * 60 * 60 * 1000;

// The production claim SQL, verbatim from the route
async function claimLease(lockedBy: string, expiresAt: Date) {
  return prisma.$queryRaw<Array<{ key: string }>>`
    INSERT INTO "CronLock" ("key", "lockedAt", "expiresAt", "lockedBy")
    VALUES (${LOCK_KEY}, NOW(), ${expiresAt}, ${lockedBy})
    ON CONFLICT ("key") DO UPDATE
      SET "lockedAt" = NOW(),
          "expiresAt" = ${expiresAt},
          "lockedBy"  = ${lockedBy}
      WHERE "CronLock"."expiresAt" < NOW()
    RETURNING "key"
  `;
}

// The production fencing SQL, verbatim
async function verifyLeaseOwnership(lockedBy: string) {
  const rows = await prisma.$queryRaw<Array<{ key: string }>>`
    UPDATE "CronLock"
    SET "expiresAt" = ${new Date(Date.now() + LOCK_EXPIRY_MS)}
    WHERE "key" = ${LOCK_KEY}
      AND "lockedBy" = ${lockedBy}
    RETURNING "key"
  `;
  return rows.length > 0;
}

// The production cleanup SQL, verbatim
async function releaseLease(lockedBy: string) {
  const rows = await prisma.$queryRaw<Array<{ key: string }>>`
    DELETE FROM "CronLock"
    WHERE "key" = ${LOCK_KEY}
      AND "lockedBy" = ${lockedBy}
    RETURNING "key"
  `;
  return rows.length > 0;
}

async function readLease() {
  return (prisma as any).cronLock.findUnique({ where: { key: LOCK_KEY } });
}

beforeAll(async () => {
  // Clean slate
  await (prisma as any).cronLock.deleteMany({ where: { key: LOCK_KEY } });
});

afterAll(async () => {
  await (prisma as any).cronLock.deleteMany({ where: { key: LOCK_KEY } });
  await prisma.$disconnect();
});

describe('GP-REC-02: CronLock database lease', () => {

  it('T1. atomic claim — two simultaneous claims, only one proceeds', async () => {
    const [r1, r2] = await Promise.all([
      claimLease(`cron-${crypto.randomUUID()}`, new Date(Date.now() + LOCK_EXPIRY_MS)),
      claimLease(`cron-${crypto.randomUUID()}`, new Date(Date.now() + LOCK_EXPIRY_MS)),
    ]);
    // Exactly ONE of the two claims succeeds
    expect(r1.length + r2.length).toBe(1);
    console.log(`   Run A: ${r1.length} row, Run B: ${r2.length} rows — exactly one acquired`);
  });

  it('T2. unexpired lease blocks a second claim', async () => {
    // T1 left one owner; attempt a new claim with fresh expiry
    const later = await claimLease(`cron-${crypto.randomUUID()}`, new Date(Date.now() + LOCK_EXPIRY_MS));
    expect(later.length).toBe(0); // blocked — lease unexpired
  });

  it('T3. expired lease — new owner reclaims and proceeds', async () => {
    // Force-expire the current lease
    await prisma.$queryRaw`
      UPDATE "CronLock" SET "expiresAt" = NOW() - INTERVAL '1 second' WHERE "key" = ${LOCK_KEY}
    `;
    const newOwner = `cron-${crypto.randomUUID()}`;
    const claim = await claimLease(newOwner, new Date(Date.now() + LOCK_EXPIRY_MS));
    expect(claim.length).toBe(1); // reclaimed

    const lease = await readLease();
    expect(lease.lockedBy).toBe(newOwner);
  });

  it('T4. old owner cleanup cannot delete the new owner\'s lease', async () => {
    // T3's reclaimer is the CURRENT owner. Simulate the OLD (stale) owner
    // running its finally block with its own token — it must affect 0 rows.
    const staleToken = `cron-${crypto.randomUUID()}`; // token of a dead run
    const released = await releaseLease(staleToken);
    expect(released).toBe(false); // 0 rows — lease survives

    const lease = await readLease();
    expect(lease).not.toBeNull(); // new owner's lease still present
  });

  it('T5. fencing — owner renews heartbeat; non-owner cannot', async () => {
    const lease = await readLease();
    const owner = lease.lockedBy;

    // Owner renews: 1 row affected, expiry refreshed
    const renewed = await verifyLeaseOwnership(owner);
    expect(renewed).toBe(true);

    // Stale run (different token): renewal affects 0 rows → abortIfStale fires
    const stale = await verifyLeaseOwnership(`cron-${crypto.randomUUID()}`);
    expect(stale).toBe(false);
  });

  it('T6. subsequent run acquires after owner\'s cleanup delete', async () => {
    const lease = await readLease();
    const owner = lease.lockedBy;

    // Owner's finally: release its OWN lease
    const released = await releaseLease(owner);
    expect(released).toBe(true);

    // Subsequent run can acquire
    const next = await claimLease(`cron-${crypto.randomUUID()}`, new Date(Date.now() + LOCK_EXPIRY_MS));
    expect(next.length).toBe(1);

    // Cleanup for the next test
    await (prisma as any).cronLock.deleteMany({ where: { key: LOCK_KEY } });
  });

});
