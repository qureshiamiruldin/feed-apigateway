import { Compile } from 'typebox/compile';
import { EnvSchema } from './env.schema.js';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export interface DatabaseConfig {
  readonly host: string;
  readonly port: number;
  readonly name: string;
  readonly user: string;
  /** Secret. Never log, serialise or return this object as a whole. */
  readonly password: string;
  readonly ssl: boolean;
  readonly poolMax: number;
  readonly idleTimeoutMs: number;
  readonly connectionTimeoutMs: number;
  readonly statementTimeoutMs: number;
  readonly slowQueryMs: number;
}

export interface AppConfig {
  readonly database: DatabaseConfig;
  /** Temporary admin access (Phase 4). `apiKeySha256` undefined => admin API disabled. */
  readonly admin: { readonly apiKeySha256: string | undefined };
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly http: {
    readonly host: string;
    readonly port: number;
    readonly bodyLimitBytes: number;
  };
  readonly logLevel: LogLevel;
  readonly shutdownTimeoutMs: number;
  readonly swaggerEnabled: boolean;
}

export class ConfigValidationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigValidationError';
  }
}

const validator = Compile(EnvSchema);
const KEYS = Object.keys(EnvSchema.properties);

/**
 * Builds typed config from an environment map. Throws ConfigValidationError
 * listing variable names and rule violations only — never the values.
 */
export function loadConfig(source: Readonly<Record<string, string | undefined>>): AppConfig {
  // Copy only known keys; treat empty strings as unset so defaults apply.
  const raw: Record<string, unknown> = {};
  for (const key of KEYS) {
    const value = source[key];
    if (value !== undefined && value !== '') raw[key] = value;
  }

  const prepared = validator.Convert(validator.Default(raw));
  if (!validator.Check(prepared)) {
    const issues = [...validator.Errors(prepared)].map((e) => {
      const required = (e.params as Record<string, unknown>)['requiredProperties'];
      const key =
        e.instancePath.replace(/^\//, '') ||
        (Array.isArray(required) ? required.join(', ') : '(root)');
      return `${key}: ${e.message}`;
    });
    throw new ConfigValidationError([...new Set(issues)]);
  }
  const env = prepared;

  if (env.SWAGGER_ENABLED && env.NODE_ENV === 'production') {
    throw new ConfigValidationError(['SWAGGER_ENABLED: must be false when NODE_ENV=production']);
  }

  return Object.freeze({
    nodeEnv: env.NODE_ENV,
    http: Object.freeze({
      host: env.HOST,
      port: env.PORT,
      bodyLimitBytes: env.BODY_LIMIT_BYTES,
    }),
    logLevel: env.LOG_LEVEL,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    swaggerEnabled: env.SWAGGER_ENABLED,
    admin: Object.freeze({ apiKeySha256: env.ADMIN_API_KEY_SHA256 }),
    database: Object.freeze({
      host: env.DB_HOST,
      port: env.DB_PORT,
      name: env.DB_NAME,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      ssl: env.DB_SSL,
      poolMax: env.DB_POOL_MAX,
      idleTimeoutMs: env.DB_POOL_IDLE_TIMEOUT_MS,
      connectionTimeoutMs: env.DB_CONNECTION_TIMEOUT_MS,
      statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
      slowQueryMs: env.DB_SLOW_QUERY_MS,
    }),
  });
}
