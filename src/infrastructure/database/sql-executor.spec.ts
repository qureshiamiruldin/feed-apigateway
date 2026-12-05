import { DatabaseError } from './database.errors.js';
import { executeQuery } from './sql-executor.js';
import { recordingLogger } from './test-doubles.js';

describe('executeQuery', () => {
  const SECRET = "o'brien@example.com";

  function target(result: object | Error) {
    const received: { text: string; values: unknown[] }[] = [];
    return {
      received,
      t: {
        query: (config: { text: string; values: unknown[] }) => {
          received.push(config);
          return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
        },
      },
    };
  }

  it('sends SQL text and values separately (no interpolation)', async () => {
    const { t, received } = target({
      rows: [{ id: 1 }],
      rowCount: 1,
      command: 'SELECT',
      fields: [],
    });
    const { logger } = recordingLogger();
    const result = await executeQuery(
      t as never,
      logger,
      500,
      'SELECT id FROM u WHERE email = $1',
      [SECRET],
    );
    expect(received).toEqual([{ text: 'SELECT id FROM u WHERE email = $1', values: [SECRET] }]);
    expect(result.rows).toEqual([{ id: 1 }]);
  });

  it('logs label, duration and rowCount but never bound values', async () => {
    const { t } = target({ rows: [], rowCount: 0, command: 'SELECT', fields: [] });
    const { logger, calls } = recordingLogger();
    await executeQuery(t as never, logger, 500, 'SELECT 1 WHERE $1 = $1', [SECRET], {
      label: 'users.byEmail',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.obj).toMatchObject({ label: 'users.byEmail', rowCount: 0 });
    expect(JSON.stringify(calls)).not.toContain(SECRET);
  });

  it('warns on slow queries', async () => {
    const { t } = target({ rows: [], rowCount: 0, command: 'SELECT', fields: [] });
    const { logger, calls } = recordingLogger();
    await executeQuery(t as never, logger, 0, 'SELECT 1');
    expect(calls[0]).toMatchObject({ level: 'warn', msg: 'Slow query' });
  });

  it('maps driver errors to DatabaseError without leaking values', async () => {
    const pgErr = Object.assign(new Error(`duplicate key (email)=(${SECRET})`), { code: '23505' });
    const { t } = target(pgErr);
    const { logger, calls } = recordingLogger();
    const error = await executeQuery(t as never, logger, 500, 'INSERT ...', [SECRET]).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DatabaseError);
    expect(JSON.stringify(calls)).not.toContain(SECRET);
  });
});
