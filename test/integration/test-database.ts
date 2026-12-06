import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { type AppConfig, loadConfig } from '../../src/config/configuration.js';
import { readEnvironment } from '../../src/config/env.loader.js';
import { buildPoolConfig } from '../../src/infrastructure/database/database.config.js';
import { quoteIdentifier } from '../../src/infrastructure/database/sql-identifiers.js';

export interface TestDatabase {
  readonly config: AppConfig;
  /** Fresh schema for this test file; first on the pool's search_path. */
  readonly schema: string;
  /** Pool whose connections use `schema`. */
  readonly pool: pg.Pool;
  cleanup(): Promise<void>;
}

/**
 * Safety rails:
 *  - Target database is TEST_DB_NAME or `<DB_NAME>_test`, and MUST end in `_test`.
 *  - It is created if missing (CREATE DATABASE is additive; nothing is dropped).
 *  - Each test file works in its own random schema, dropped afterwards.
 */
export async function setUpTestDatabase(): Promise<TestDatabase> {
  const env = readEnvironment();
  const testDbName = env['TEST_DB_NAME'] ?? `${env['DB_NAME'] ?? 'api_gateway'}_test`;
  if (!testDbName.endsWith('_test')) {
    throw new Error('Refusing to run integration tests: test database name must end in "_test"');
  }

  const config = loadConfig({
    ...env,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    // Independent of a developer's local proxy settings; the proxy has its own e2e suite.
    PROXY_ENABLED: 'false',
    REDIS_URL: '',
    DB_NAME: testDbName,
  });

  await ensureDatabaseExists(config, testDbName);

  const schema = `it_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new pg.Client(buildPoolConfig(config.database));
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);

  const pool = new pg.Pool(
    buildPoolConfig(config.database, { max: 4, options: `-c search_path=${schema}` }),
  );

  return {
    config,
    schema,
    pool,
    async cleanup() {
      if (!pool.ended) await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`);
      await admin.end();
    },
  };
}

async function ensureDatabaseExists(config: AppConfig, name: string): Promise<void> {
  const client = new pg.Client(buildPoolConfig({ ...config.database, name: 'postgres' }));
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (!rowCount) await client.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
  } finally {
    await client.end();
  }
}
