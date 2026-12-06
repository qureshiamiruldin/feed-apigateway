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

export const ASYMMETRIC_JWT_ALGORITHMS = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'EdDSA',
] as const;

export interface ProxyConfig {
  readonly enabled: boolean;
  readonly connectTimeoutMs: number;
  readonly headersTimeoutMs: number;
  readonly bodyTimeoutMs: number;
  readonly maxConnectionsPerOrigin: number;
  readonly routeRefreshMs: number;
  readonly allowLoopback: boolean;
  readonly rateLimit: { readonly max: number; readonly windowMs: number };
}

export interface JwtConfig {
  /** Current key first, then the optional rotation key. */
  readonly publicKeyPaths: readonly string[];
  readonly issuer: string;
  readonly audience: string;
  readonly algorithms: readonly string[];
  readonly clockToleranceS: number;
}

export interface RedisConfig {
  readonly url: string;
  readonly keyPrefix: string;
  readonly commandTimeoutMs: number;
}

export interface AppConfig {
  readonly proxy: ProxyConfig;
  /** Present when JWT settings are configured (required if the proxy is enabled). */
  readonly jwt: JwtConfig | undefined;
  /** Present when REDIS_URL is set; Redis is optional and failures fall back to memory. */
  readonly redis: RedisConfig | undefined;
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

  const algorithms = env.JWT_ALGORITHMS.split(',')
    .map((a) => a.trim())
    .filter(Boolean);
  const policy: string[] = [];
  const badAlg = algorithms.filter(
    (a) => !(ASYMMETRIC_JWT_ALGORITHMS as readonly string[]).includes(a),
  );
  if (algorithms.length === 0 || badAlg.length) {
    policy.push('JWT_ALGORITHMS: must list asymmetric algorithms only (e.g. RS256,ES256)');
  }
  const jwtKeys = ['JWT_PUBLIC_KEY_PATH', 'JWT_ISSUER', 'JWT_AUDIENCE'] as const;
  const jwtSet = jwtKeys.filter((k) => env[k] !== undefined);
  if (jwtSet.length > 0 && jwtSet.length < jwtKeys.length) {
    policy.push(`${jwtKeys.join(', ')}: must be set together`);
  }
  if (env.PROXY_ENABLED && jwtSet.length < jwtKeys.length) {
    policy.push(`PROXY_ENABLED: requires ${jwtKeys.join(', ')}`);
  }
  if (env.UPSTREAM_ALLOW_LOOPBACK && env.NODE_ENV === 'production') {
    policy.push('UPSTREAM_ALLOW_LOOPBACK: must be false when NODE_ENV=production');
  }
  if (policy.length) throw new ConfigValidationError(policy);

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
    proxy: Object.freeze({
      enabled: env.PROXY_ENABLED,
      connectTimeoutMs: env.PROXY_CONNECT_TIMEOUT_MS,
      headersTimeoutMs: env.PROXY_HEADERS_TIMEOUT_MS,
      bodyTimeoutMs: env.PROXY_BODY_TIMEOUT_MS,
      maxConnectionsPerOrigin: env.PROXY_MAX_CONNECTIONS_PER_ORIGIN,
      routeRefreshMs: env.ROUTE_CACHE_REFRESH_MS,
      allowLoopback: env.UPSTREAM_ALLOW_LOOPBACK,
      rateLimit: Object.freeze({ max: env.RATE_LIMIT_MAX, windowMs: env.RATE_LIMIT_WINDOW_MS }),
    }),
    jwt:
      env.JWT_PUBLIC_KEY_PATH && env.JWT_ISSUER && env.JWT_AUDIENCE
        ? Object.freeze({
            publicKeyPaths: Object.freeze(
              [env.JWT_PUBLIC_KEY_PATH, env.JWT_PUBLIC_KEY_NEXT_PATH].filter(
                (p): p is string => p !== undefined,
              ),
            ),
            issuer: env.JWT_ISSUER,
            audience: env.JWT_AUDIENCE,
            algorithms: Object.freeze(algorithms),
            clockToleranceS: env.JWT_CLOCK_TOLERANCE_S,
          })
        : undefined,
    redis: env.REDIS_URL
      ? Object.freeze({
          url: env.REDIS_URL,
          keyPrefix: env.REDIS_KEY_PREFIX,
          commandTimeoutMs: env.REDIS_COMMAND_TIMEOUT_MS,
        })
      : undefined,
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
