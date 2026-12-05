import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { createApp } from '../../src/app.factory.js';
import { AppModule } from '../../src/app.module.js';
import { DatabaseClient } from '../../src/infrastructure/database/database.client.js';
import {
  DatabaseError,
  NestedTransactionError,
} from '../../src/infrastructure/database/database.errors.js';
import { PG_POOL } from '../../src/infrastructure/database/database.tokens.js';
import { TransactionManager } from '../../src/infrastructure/database/transaction.manager.js';
import { setUpTestDatabase, type TestDatabase } from './test-database.js';

describe('Database infrastructure (integration)', () => {
  let tdb: TestDatabase;
  let db: DatabaseClient;
  let tx: TransactionManager;
  let close: () => Promise<void>;

  beforeAll(async () => {
    tdb = await setUpTestDatabase();
    // Real module wiring, with the pool swapped for the schema-scoped test pool.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(tdb.config)] })
      .overrideProvider(PG_POOL)
      .useValue(tdb.pool)
      .compile();
    // No HTTP needed here: init() runs the same lifecycle hooks (pool error handler, readiness).
    await moduleRef.init();
    close = () => moduleRef.close();
    db = moduleRef.get(DatabaseClient);
    tx = moduleRef.get(TransactionManager);
    await db.query('CREATE TABLE probe (id int PRIMARY KEY, label text NOT NULL)');
  });

  afterAll(async () => {
    await close();
    await tdb.cleanup();
  });

  beforeEach(async () => {
    await db.query('TRUNCATE probe');
  });

  const count = async (): Promise<number> =>
    (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM probe')).rows[0]?.n ?? -1;

  it('binds parameters as values, never as SQL', async () => {
    const hostile = "x'); DROP TABLE probe; --";
    const { rows } = await db.query<{ v: string }>('SELECT $1::text AS v', [hostile]);
    expect(rows[0]?.v).toBe(hostile);
    await db.query('INSERT INTO probe (id, label) VALUES ($1, $2)', [1, hostile]);
    const stored = await db.query<{ label: string }>('SELECT label FROM probe WHERE id = $1', [1]);
    expect(stored.rows[0]?.label).toBe(hostile);
    expect(await count()).toBe(1); // table still exists
  });

  it('exposes native result metadata', async () => {
    const result = await db.query('INSERT INTO probe VALUES ($1, $2), ($3, $4)', [1, 'a', 2, 'b']);
    expect(result.command).toBe('INSERT');
    expect(result.rowCount).toBe(2);
  });

  it('commits on success', async () => {
    await tx.run(async (t) => {
      await t.query('INSERT INTO probe VALUES ($1, $2)', [1, 'a']);
      await t.query('INSERT INTO probe VALUES ($1, $2)', [2, 'b']);
    });
    expect(await count()).toBe(2);
  });

  it('rolls back every statement on failure and rethrows the original error', async () => {
    const original = new Error('abort');
    await expect(
      tx.run(async (t) => {
        await t.query('INSERT INTO probe VALUES ($1, $2)', [1, 'a']);
        throw original;
      }),
    ).rejects.toBe(original);
    expect(await count()).toBe(0);
  });

  it('runs all statements of a transaction on one connection', async () => {
    const pids = await tx.run(async (t) => {
      const a = await t.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const b = await t.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      return [a.rows[0]?.pid, b.rows[0]?.pid];
    });
    expect(pids[0]).toBe(pids[1]);
  });

  it('maps constraint violations to DatabaseError without row values', async () => {
    await db.query('INSERT INTO probe VALUES ($1, $2)', [1, 'secret-label']);
    const error = await tx
      .run((t) => t.query('INSERT INTO probe VALUES ($1, $2)', [1, 'secret-label']))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseError);
    expect(error).toMatchObject({ kind: 'unique_violation', meta: { table: 'probe' } });
    expect(JSON.stringify(error) + String(error)).not.toContain('secret-label');
  });

  it('applies allowlisted isolation level and read-only mode', async () => {
    const level = await tx.run(
      async (t) =>
        (await t.query<{ transaction_isolation: string }>('SHOW transaction_isolation')).rows[0]
          ?.transaction_isolation,
      { isolationLevel: 'serializable' },
    );
    expect(level).toBe('serializable');
    await expect(
      tx.run((t) => t.query('INSERT INTO probe VALUES (9, $1)', ['x']), { readOnly: true }),
    ).rejects.toMatchObject({ kind: 'read_only_violation' });
  });

  it('rejects nested transactions', async () => {
    await expect(tx.run(() => tx.run(() => Promise.resolve()))).rejects.toBeInstanceOf(
      NestedTransactionError,
    );
  });

  it('releases clients after success and failure (no leaks)', async () => {
    const runs = Array.from({ length: 20 }, (_, i) =>
      tx
        .run(async (t) => {
          await t.query('SELECT 1');
          if (i % 2) throw new Error('fail');
        })
        .catch(() => undefined),
    );
    await Promise.all(runs);
    expect(tdb.pool.totalCount).toBeLessThanOrEqual(4);
    expect(tdb.pool.idleCount).toBe(tdb.pool.totalCount);
    expect(tdb.pool.waitingCount).toBe(0);
  });

  it('enforces statement_timeout as a mapped query_canceled error', async () => {
    const error = await tx
      .run(async (t) => {
        await t.query("SET LOCAL statement_timeout = '50ms'");
        await t.query('SELECT pg_sleep(1)');
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'query_canceled' });
  });
});

describe('Readiness with a real database (integration)', () => {
  let tdb: TestDatabase;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    tdb = await setUpTestDatabase();
    app = await createApp(tdb.config);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close(); // also closes the app's pool (lifecycle hook)
    await tdb.cleanup();
  });

  it('GET /health/ready -> 200 with database up', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready', checks: { database: 'up' } });
  });
});
