import { randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bindBookingLifecycleProof, consumeBookingLifecycleProof } from '../lifecycle-proofs'

const databaseUrl = process.env.LIFECYCLE_PROOF_DATABASE_URL
const postgresDescribe = databaseUrl ? describe : describe.skip

let client: PrismaClient
let fixtureUserId: string | null = null
let fixtureBookingId: string | null = null

function requireDisposableUrl(value: string | undefined) {
  if (!value) throw new Error('LIFECYCLE_PROOF_DATABASE_URL is required for PostgreSQL tests')
  const url = new URL(value)
  if (
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.port !== '55432' ||
    url.pathname !== '/drivebook_lifecycle_proofs'
  ) {
    throw new Error('Lifecycle proof integration tests require the dedicated disposable 127.0.0.1:55432 database')
  }
}

function proofDatabase(rawClient: any) {
  return {
    bookingLifecycleProof: {
      deleteMany: async ({ where }: any) => ({
        count: await rawClient.$executeRaw`
          DELETE FROM "BookingLifecycleProof" WHERE "expiresAt" <= ${where.expiresAt.lte}
        `,
      }),
      create: async ({ data }: any) => {
        try {
          const [record] = await rawClient.$queryRaw`
            INSERT INTO "BookingLifecycleProof"
              ("id", "tokenHash", "customerUserId", "bookingId", "action", "expiresAt")
            VALUES
              (${`proof-${randomUUID()}`}, ${data.tokenHash}, ${data.customerUserId}, ${data.bookingId}, ${data.action}, ${data.expiresAt})
            RETURNING "id", "tokenHash", "customerUserId", "bookingId", "action", "expiresAt"
          `
          return record
        } catch (error) {
          const dbError = error as { code?: string; meta?: { code?: string } }
          if (dbError.code === 'P2002' || dbError.meta?.code === '23505') {
            throw { code: 'P2002' }
          }
          throw error
        }
      },
      findUnique: async ({ where }: any) => {
        const [record] = await rawClient.$queryRaw`
          SELECT "id", "tokenHash", "customerUserId", "bookingId", "action", "expiresAt", "consumedAt"
          FROM "BookingLifecycleProof" WHERE "tokenHash" = ${where.tokenHash}
          LIMIT 1
        `
        return record ?? null
      },
      updateMany: async ({ where, data }: any) => {
        const records = await rawClient.$queryRaw`
          UPDATE "BookingLifecycleProof"
          SET "consumedAt" = ${data.consumedAt}
          WHERE "id" = ${where.id}
            AND "tokenHash" = ${where.tokenHash}
            AND "customerUserId" = ${where.customerUserId}
            AND "bookingId" = ${where.bookingId}
            AND "action" = ${where.action}
            AND "expiresAt" > ${where.expiresAt.gt}
            AND "consumedAt" IS NULL
          RETURNING "id"
        `
        return { count: records.length }
      },
    },
  }
}

async function createFixture() {
  fixtureUserId = `proof-user-${randomUUID()}`
  fixtureBookingId = `proof-booking-${randomUUID()}`
  await client.$executeRaw`INSERT INTO "User" ("id") VALUES (${fixtureUserId})`
  await client.$executeRaw`INSERT INTO "Booking" ("id") VALUES (${fixtureBookingId})`
  return { customerUserId: fixtureUserId, bookingId: fixtureBookingId }
}

function newToken() {
  return `cancel.${randomBytes(32).toString('hex')}`
}

postgresDescribe('BookingLifecycleProof on disposable PostgreSQL 14', () => {
  beforeAll(async () => {
    requireDisposableUrl(databaseUrl)
    client = new PrismaClient({ datasources: { db: { url: databaseUrl! } } })
    await client.$connect()
    const [identity] = await client.$queryRaw<Array<{ database: string; address: string; port: number; version: string }>>`
      SELECT current_database() AS database,
        inet_server_addr()::text AS address,
        inet_server_port() AS port,
        current_setting('server_version') AS version
    `
    expect(identity).toMatchObject({ database: 'drivebook_lifecycle_proofs', address: '127.0.0.1', port: 55432 })
    expect(identity.version).toMatch(/^14\./)
  })

  afterEach(async () => {
    if (fixtureBookingId) {
      await client.$executeRaw`DELETE FROM "BookingLifecycleProof" WHERE "bookingId" = ${fixtureBookingId}`
      await client.$executeRaw`DELETE FROM "Booking" WHERE "id" = ${fixtureBookingId}`
    }
    if (fixtureUserId) await client.$executeRaw`DELETE FROM "User" WHERE "id" = ${fixtureUserId}`
    fixtureBookingId = null
    fixtureUserId = null
  })

  afterAll(async () => {
    if (client) await client.$disconnect()
  })

  it('DB-1: has the migration-created columns, constraints, and indexes', async () => {
    const columns = await client.$queryRaw<Array<{ column_name: string; data_type: string }>>`
      SELECT column_name, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'BookingLifecycleProof'
    `
    expect(columns.map(column => column.column_name).sort()).toEqual([
      'action', 'bookingId', 'consumedAt', 'createdAt', 'customerUserId', 'expiresAt', 'id', 'tokenHash',
    ])

    const constraints = await client.$queryRaw<Array<{ name: string; definition: string }>>`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conrelid = 'public."BookingLifecycleProof"'::regclass
    `
    const definitions = new Map(constraints.map(constraint => [constraint.name, constraint.definition]))
    expect(definitions.get('BookingLifecycleProof_action_check')).toContain("'cancel'")
    expect(definitions.get('BookingLifecycleProof_action_check')).toContain("'reschedule'")
    expect(definitions.get('BookingLifecycleProof_customerUserId_fkey')).toContain('"User"')
    expect(definitions.get('BookingLifecycleProof_bookingId_fkey')).toContain('"Booking"')

    const indexes = await client.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'BookingLifecycleProof'
    `
    const indexDefinitions = new Map(indexes.map(index => [index.indexname, index.indexdef]))
    expect(indexDefinitions.get('BookingLifecycleProof_tokenHash_key')).toContain('UNIQUE')
    expect(indexDefinitions.get('BookingLifecycleProof_bookingId_customerUserId_action_idx')).toContain('"bookingId", "customerUserId", action')
    expect(indexDefinitions.get('BookingLifecycleProof_expiresAt_idx')).toContain('"expiresAt"')
  })

  it('DB-2: rolls proof consumption back with the booking transaction', async () => {
    const { customerUserId, bookingId } = await createFixture()
    const expiresAt = new Date(Date.now() + 60_000)
    const proof = await bindBookingLifecycleProof({
      verificationToken: newToken(), customerUserId, bookingId, action: 'cancel', expiresAt,
    }, proofDatabase(client))
    expect(proof).not.toBeNull()

    await expect(client.$transaction(async tx => {
      expect(await consumeBookingLifecycleProof(proof!, proofDatabase(tx))).toBe(true)
      throw new Error('force PostgreSQL rollback')
    })).rejects.toThrow('force PostgreSQL rollback')

    const [record] = await client.$queryRaw<Array<{ consumedAt: Date | null }>>`
      SELECT "consumedAt" FROM "BookingLifecycleProof" WHERE "id" = ${proof!.proofId}
    `
    expect(record.consumedAt).toBeNull()
  })

  it('DB-3: allows exactly one concurrent consumption of the same proof', async () => {
    const { customerUserId, bookingId } = await createFixture()
    const proof = await bindBookingLifecycleProof({
      verificationToken: newToken(), customerUserId, bookingId, action: 'cancel',
      expiresAt: new Date(Date.now() + 60_000),
    }, proofDatabase(client))
    expect(proof).not.toBeNull()

    const results = await Promise.all([
      client.$transaction(tx => consumeBookingLifecycleProof(proof!, proofDatabase(tx))),
      client.$transaction(tx => consumeBookingLifecycleProof(proof!, proofDatabase(tx))),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(results.filter(result => !result)).toHaveLength(1)
  })

  it('DB-4: rejects an expired database proof and uses the expiresAt index for cleanup', async () => {
    const { customerUserId, bookingId } = await createFixture()
    const expiredProof = {
      proofId: `expired-${randomUUID()}`,
      tokenHash: randomBytes(32).toString('hex'),
      customerUserId,
      bookingId,
      action: 'cancel' as const,
      expiresAt: new Date(Date.now() - 60_000),
    }
    await client.$executeRaw`
      INSERT INTO "BookingLifecycleProof"
        ("id", "tokenHash", "customerUserId", "bookingId", "action", "expiresAt")
      VALUES
        (${expiredProof.proofId}, ${expiredProof.tokenHash}, ${customerUserId}, ${bookingId}, 'cancel', ${expiredProof.expiresAt})
    `
    expect(await consumeBookingLifecycleProof(expiredProof, proofDatabase(client))).toBe(false)
    const [record] = await client.$queryRaw<Array<{ consumedAt: Date | null }>>`
      SELECT "consumedAt" FROM "BookingLifecycleProof" WHERE "id" = ${expiredProof.proofId}
    `
    expect(record.consumedAt).toBeNull()

    await client.$executeRaw`
      INSERT INTO "BookingLifecycleProof"
        ("id", "tokenHash", "customerUserId", "bookingId", "action", "expiresAt")
      SELECT 'plan-proof-' || g::text, md5('plan-proof-hash-' || g::text), ${customerUserId}, ${bookingId}, 'cancel',
        CASE WHEN g = 1 THEN now() - interval '1 day' ELSE now() + interval '1 day' END
      FROM generate_series(1, 50000) AS series(g)
    `
    await client.$executeRaw`ANALYZE "BookingLifecycleProof"`
    let plan: Array<{ 'QUERY PLAN': string }> = []
    await client.$transaction(async tx => {
      try {
        plan = await tx.$queryRaw<Array<{ 'QUERY PLAN': string }>>`
          EXPLAIN (ANALYZE, BUFFERS)
          DELETE FROM "BookingLifecycleProof" WHERE "expiresAt" <= now()
        `
      } finally {
        throw new Error('rollback plan probe')
      }
    }).catch(() => undefined)
    expect(plan.map(row => row['QUERY PLAN']).join('\n')).toContain('BookingLifecycleProof_expiresAt_idx')
  })

  it('DB-5: returns the same proof for an exact binding retry after a lost response', async () => {
    const { customerUserId, bookingId } = await createFixture()
    const db = proofDatabase(client)
    const binding = {
      verificationToken: newToken(), customerUserId, bookingId, action: 'reschedule' as const,
      expiresAt: new Date(Date.now() + 60_000),
    }

    const first = await bindBookingLifecycleProof(binding, db)
    const retry = await bindBookingLifecycleProof(binding, db)
    expect(first).not.toBeNull()
    expect(retry).toEqual(first)
  })
})
