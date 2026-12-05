import type { PinoLogger } from 'nestjs-pino';
import type { PoolClient } from 'pg';
import type { AppConfig } from '../../config/configuration.js';
import { loadConfig } from '../../config/configuration.js';

/** Test-only helpers (excluded from the production build). */

export interface LogCall {
  level: 'debug' | 'warn' | 'error' | 'info';
  obj: object;
  msg: string;
}

export function recordingLogger(): { logger: PinoLogger; calls: LogCall[] } {
  const calls: LogCall[] = [];
  const make =
    (level: LogCall['level']) =>
    (obj: object, msg: string): void => {
      calls.push({ level, obj, msg });
    };
  const logger = {
    debug: make('debug'),
    warn: make('warn'),
    error: make('error'),
    info: make('info'),
  } as unknown as PinoLogger;
  return { logger, calls };
}

export function testConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DB_NAME: 'unit_test',
    DB_USER: 'unit',
    DB_PASSWORD: 'unit-password',
    ...overrides,
  });
}

export interface FakeClient {
  client: PoolClient;
  queries: string[];
  released: unknown[];
}

/** Fake PoolClient: records statements; `failOn` makes matching statements reject. */
export function fakeClient(
  failOn: (sql: string) => Error | undefined = () => undefined,
): FakeClient {
  const queries: string[] = [];
  const released: unknown[] = [];
  const client = {
    query: (config: string | { text: string }) => {
      const sql = typeof config === 'string' ? config : config.text;
      queries.push(sql);
      const failure = failOn(sql);
      return failure
        ? Promise.reject(failure)
        : Promise.resolve({ rows: [], rowCount: 0, command: sql.split(' ')[0], fields: [] });
    },
    release: (arg?: unknown) => {
      released.push(arg);
    },
  } as unknown as PoolClient;
  return { client, queries, released };
}
