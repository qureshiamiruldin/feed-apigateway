import type { Pool, PoolClient } from 'pg';
import { DatabaseError, NestedTransactionError } from './database.errors.js';
import { fakeClient, recordingLogger, testConfig } from './test-doubles.js';
import {
  buildBeginStatement,
  type IsolationLevel,
  TransactionManager,
} from './transaction.manager.js';

function manager(client: PoolClient, connectCalls = { count: 0 }) {
  const pool = {
    connect: () => {
      connectCalls.count += 1;
      return Promise.resolve(client);
    },
  } as unknown as Pick<Pool, 'connect'>;
  const { logger, calls } = recordingLogger();
  return { tm: new TransactionManager(pool, testConfig(), logger), logs: calls, connectCalls };
}

describe('buildBeginStatement', () => {
  it.each([
    [{}, 'BEGIN'],
    [{ isolationLevel: 'serializable' as const }, 'BEGIN ISOLATION LEVEL SERIALIZABLE'],
    [
      { isolationLevel: 'repeatable read' as const, readOnly: true },
      'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    ],
  ])('%j -> %s', (options, sql) => {
    expect(buildBeginStatement(options)).toBe(sql);
  });

  it('rejects isolation levels outside the allowlist', () => {
    const evil = 'serializable; DROP TABLE routes' as IsolationLevel;
    expect(() => buildBeginStatement({ isolationLevel: evil })).toThrow('Unsupported');
    expect(() => buildBeginStatement({ isolationLevel: 'toString' as IsolationLevel })).toThrow();
  });
});

describe('TransactionManager', () => {
  it('BEGIN -> work -> COMMIT on one client, then releases it', async () => {
    const f = fakeClient();
    const { tm } = manager(f.client);
    const result = await tm.run(async (tx) => {
      await tx.query('INSERT INTO t VALUES ($1)', [1]);
      return 'done';
    });
    expect(result).toBe('done');
    expect(f.queries).toEqual(['BEGIN', 'INSERT INTO t VALUES ($1)', 'COMMIT']);
    expect(f.released).toEqual([undefined]);
  });

  it('rolls back and rethrows the original error', async () => {
    const f = fakeClient();
    const { tm } = manager(f.client);
    const original = new Error('business rule failed');
    await expect(
      tm.run(async (tx) => {
        await tx.query('UPDATE t SET x = $1', [1]);
        throw original;
      }),
    ).rejects.toBe(original);
    expect(f.queries).toEqual(['BEGIN', 'UPDATE t SET x = $1', 'ROLLBACK']);
    expect(f.released).toEqual([undefined]);
  });

  it('maps pg errors raised inside the transaction and still rolls back', async () => {
    const f = fakeClient((sql) =>
      sql.startsWith('INSERT') ? Object.assign(new Error('dup'), { code: '23505' }) : undefined,
    );
    const { tm } = manager(f.client);
    await expect(tm.run((tx) => tx.query('INSERT INTO t VALUES ($1)', [1]))).rejects.toBeInstanceOf(
      DatabaseError,
    );
    expect(f.queries.at(-1)).toBe('ROLLBACK');
  });

  it('rolls back when COMMIT fails (e.g. serialization failure)', async () => {
    const f = fakeClient((sql) =>
      sql === 'COMMIT' ? Object.assign(new Error('ser'), { code: '40001' }) : undefined,
    );
    const { tm } = manager(f.client);
    const error = await tm.run(() => Promise.resolve(1)).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'serialization_failure', retryable: true });
    expect(f.queries).toEqual(['BEGIN', 'COMMIT', 'ROLLBACK']);
  });

  it('preserves the original error and destroys the client when ROLLBACK fails', async () => {
    const f = fakeClient((sql) => (sql === 'ROLLBACK' ? new Error('socket closed') : undefined));
    const { tm, logs } = manager(f.client);
    const original = new Error('original');
    await expect(tm.run(() => Promise.reject(original))).rejects.toBe(original);
    expect(f.released).toHaveLength(1);
    expect(f.released[0]).toBeInstanceOf(Error); // release(err) => connection destroyed
    expect(logs.some((l) => l.level === 'error' && l.msg === 'Transaction rollback failed')).toBe(
      true,
    );
  });

  it('rejects nested transactions without taking a second connection', async () => {
    const f = fakeClient();
    const counter = { count: 0 };
    const { tm } = manager(f.client, counter);
    await expect(tm.run(() => tm.run(() => Promise.resolve(1)))).rejects.toBeInstanceOf(
      NestedTransactionError,
    );
    expect(counter.count).toBe(1);
    expect(f.released).toHaveLength(1);
  });

  it('allows sequential (non-nested) transactions', async () => {
    const f = fakeClient();
    const { tm } = manager(f.client);
    await tm.run(() => Promise.resolve(1));
    await expect(tm.run(() => Promise.resolve(2))).resolves.toBe(2);
  });

  it('makes the executor unusable after the transaction ends', async () => {
    const f = fakeClient();
    const { tm } = manager(f.client);
    let leaked: { query: (sql: string) => Promise<unknown> } | undefined;
    await tm.run((tx) => {
      leaked = tx;
      return Promise.resolve();
    });
    await expect(leaked?.query('SELECT 1')).rejects.toThrow('after the transaction ended');
  });

  it('validates isolation level before acquiring a connection', async () => {
    const f = fakeClient();
    const counter = { count: 0 };
    const { tm } = manager(f.client, counter);
    await expect(
      tm.run(() => Promise.resolve(), { isolationLevel: 'bogus' as IsolationLevel }),
    ).rejects.toThrow('Unsupported');
    expect(counter.count).toBe(0);
  });

  it('maps pool connection failures', async () => {
    const pool = {
      connect: () => Promise.reject(new Error('timeout exceeded when trying to connect')),
    } as unknown as Pick<Pool, 'connect'>;
    const tm = new TransactionManager(pool, testConfig(), recordingLogger().logger);
    await expect(tm.run(() => Promise.resolve())).rejects.toMatchObject({ kind: 'connection' });
  });
});
