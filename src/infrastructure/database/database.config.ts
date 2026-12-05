import type { PoolConfig } from 'pg';
import type { DatabaseConfig } from '../../config/configuration.js';

/** Kills sessions that hold a transaction open while idle (e.g. a leaked client). */
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 60_000;

/**
 * Pool settings. Sizing guidance (do not guess in production):
 *   DB_POOL_MAX x (number of gateway processes) + other clients
 *   must stay below the server's max_connections minus a reserve.
 * Tune from measured concurrency and query latency.
 */
export function buildPoolConfig(
  db: DatabaseConfig,
  overrides: Partial<PoolConfig> = {},
): PoolConfig {
  return {
    host: db.host,
    port: db.port,
    database: db.name,
    user: db.user,
    password: db.password,
    ssl: db.ssl ? { rejectUnauthorized: true } : false,
    max: db.poolMax,
    idleTimeoutMillis: db.idleTimeoutMs,
    connectionTimeoutMillis: db.connectionTimeoutMs,
    statement_timeout: db.statementTimeoutMs,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
    application_name: 'feed-apigateway',
    ...overrides,
  };
}
