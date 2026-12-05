import Type, { type Static } from 'typebox';

/**
 * Environment contract. Values arrive as strings and are converted/defaulted
 * before validation. Database variables are added in Phase 3.
 */
export const EnvSchema = Type.Object({
  NODE_ENV: Type.Union([
    Type.Literal('development'),
    Type.Literal('test'),
    Type.Literal('production'),
  ]),
  HOST: Type.String({ minLength: 1, default: '127.0.0.1' }),
  PORT: Type.Integer({ minimum: 1, maximum: 65_535, default: 3000 }),
  LOG_LEVEL: Type.Union(
    ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'].map((l) => Type.Literal(l)),
    { default: 'info' },
  ),
  /** Max request body in bytes (1 KiB – 10 MiB). */
  BODY_LIMIT_BYTES: Type.Integer({ minimum: 1024, maximum: 10_485_760, default: 1_048_576 }),
  /** Hard deadline for graceful shutdown before the process force-exits. */
  SHUTDOWN_TIMEOUT_MS: Type.Integer({ minimum: 1000, maximum: 120_000, default: 10_000 }),
  /** Serve OpenAPI UI at /docs. Rejected when NODE_ENV=production. */
  SWAGGER_ENABLED: Type.Boolean({ default: false }),

  /**
   * TEMPORARY (until Phase 6 auth): SHA-256 hex digest of the admin API key.
   * Unset => admin endpoints are not registered at all.
   */
  ADMIN_API_KEY_SHA256: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),

  // --- PostgreSQL ---
  DB_HOST: Type.String({ minLength: 1, default: 'localhost' }),
  DB_PORT: Type.Integer({ minimum: 1, maximum: 65_535, default: 5432 }),
  DB_NAME: Type.String({ minLength: 1, maxLength: 63 }),
  DB_USER: Type.String({ minLength: 1 }),
  DB_PASSWORD: Type.String({ minLength: 1 }),
  /** TLS with certificate verification. Required for any non-local database. */
  DB_SSL: Type.Boolean({ default: false }),
  /** Connections per process. Size from DB max_connections / process count; see README. */
  DB_POOL_MAX: Type.Integer({ minimum: 1, maximum: 100, default: 10 }),
  DB_POOL_IDLE_TIMEOUT_MS: Type.Integer({ minimum: 1000, maximum: 600_000, default: 30_000 }),
  DB_CONNECTION_TIMEOUT_MS: Type.Integer({ minimum: 500, maximum: 60_000, default: 5000 }),
  /** Server-side per-statement limit (statement_timeout). */
  DB_STATEMENT_TIMEOUT_MS: Type.Integer({ minimum: 100, maximum: 600_000, default: 15_000 }),
  /** Queries slower than this are logged at warn. */
  DB_SLOW_QUERY_MS: Type.Integer({ minimum: 1, maximum: 60_000, default: 500 }),
});

export type Env = Static<typeof EnvSchema>;
