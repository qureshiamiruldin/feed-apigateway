import { ConfigValidationError, loadConfig } from './configuration.js';

const DB = { DB_NAME: 'gw', DB_USER: 'gw_app', DB_PASSWORD: 'pw-not-real' };

describe('loadConfig', () => {
  it('applies defaults and converts types', () => {
    const config = loadConfig({
      NODE_ENV: 'development',
      PORT: '8080',
      SWAGGER_ENABLED: 'true',
      DB_POOL_MAX: '4',
      ...DB,
    });
    expect(config).toEqual({
      nodeEnv: 'development',
      http: { host: '127.0.0.1', port: 8080, bodyLimitBytes: 1_048_576 },
      logLevel: 'info',
      shutdownTimeoutMs: 10_000,
      swaggerEnabled: true,
      admin: { apiKeySha256: undefined },
      proxy: {
        enabled: false,
        connectTimeoutMs: 2000,
        headersTimeoutMs: 10_000,
        bodyTimeoutMs: 30_000,
        maxConnectionsPerOrigin: 64,
        routeRefreshMs: 30_000,
        allowLoopback: false,
        rateLimit: { max: 300, windowMs: 60_000 },
      },
      jwt: undefined,
      redis: undefined,
      database: {
        host: 'localhost',
        port: 5432,
        name: 'gw',
        user: 'gw_app',
        password: 'pw-not-real',
        ssl: false,
        poolMax: 4,
        idleTimeoutMs: 30_000,
        connectionTimeoutMs: 5000,
        statementTimeoutMs: 15_000,
        slowQueryMs: 500,
      },
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.database)).toBe(true);
  });

  it('fails fast when NODE_ENV is missing', () => {
    expect(() => loadConfig({ ...DB })).toThrow(ConfigValidationError);
    expect(() => loadConfig({ ...DB })).toThrow(/NODE_ENV/);
  });

  it.each(['DB_NAME', 'DB_USER', 'DB_PASSWORD'])('fails fast when %s is missing', (key) => {
    const env: Record<string, string> = { NODE_ENV: 'test', ...DB };
    delete env[key];
    expect(() => loadConfig(env)).toThrow(new RegExp(key));
  });

  it.each([
    ['PORT', '0'],
    ['PORT', '70000'],
    ['PORT', 'abc'],
    ['LOG_LEVEL', 'verbose'],
    ['BODY_LIMIT_BYTES', '10'],
    ['NODE_ENV', 'staging'],
    ['DB_PORT', '0'],
    ['DB_POOL_MAX', '0'],
    ['DB_POOL_MAX', '1000'],
    ['DB_SSL', 'maybe'],
  ])('rejects invalid %s=%s', (key, value) => {
    expect(() => loadConfig({ NODE_ENV: 'test', ...DB, [key]: value })).toThrow(new RegExp(key));
  });

  it('never includes rejected or secret values in the error message', () => {
    try {
      loadConfig({ NODE_ENV: 'test', ...DB, PORT: 'secret-looking-value', DB_SSL: 'x' });
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigValidationError);
      expect((error as Error).message).not.toMatch(/secret-looking-value|pw-not-real/);
    }
  });

  it('refuses Swagger in production', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', SWAGGER_ENABLED: 'true', ...DB })).toThrow(
      /SWAGGER_ENABLED/,
    );
  });

  it('treats empty strings as unset', () => {
    expect(loadConfig({ NODE_ENV: 'test', PORT: '', ...DB }).http.port).toBe(3000);
  });
});
