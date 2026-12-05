import { AsyncLocalStorage } from 'node:async_hooks';
import { Inject, Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/configuration.js';
import { NestedTransactionError, toDatabaseError } from './database.errors.js';
import { PG_POOL } from './database.tokens.js';
import {
  type DbLogger,
  executeQuery,
  type QueryOptions,
  type SqlExecutor,
} from './sql-executor.js';

/** The only isolation levels accepted, mapped to constant SQL (never interpolated input). */
const ISOLATION_SQL = {
  'read committed': 'ISOLATION LEVEL READ COMMITTED',
  'repeatable read': 'ISOLATION LEVEL REPEATABLE READ',
  serializable: 'ISOLATION LEVEL SERIALIZABLE',
} as const;

export type IsolationLevel = keyof typeof ISOLATION_SQL;

export interface TransactionOptions {
  /** Default: server default (READ COMMITTED). */
  readonly isolationLevel?: IsolationLevel;
  readonly readOnly?: boolean;
}

export function buildBeginStatement(options: TransactionOptions = {}): string {
  const parts = ['BEGIN'];
  if (options.isolationLevel !== undefined) {
    if (!Object.hasOwn(ISOLATION_SQL, options.isolationLevel)) {
      throw new Error('Unsupported transaction isolation level');
    }
    parts.push(ISOLATION_SQL[options.isolationLevel]);
  }
  if (options.readOnly) parts.push('READ ONLY');
  return parts.join(' ');
}

/** Executor bound to one checked-out client; unusable once the transaction ends. */
class TransactionExecutor implements SqlExecutor {
  private open = true;

  constructor(
    private readonly client: PoolClient,
    private readonly logger: DbLogger,
    private readonly slowQueryMs: number,
  ) {}

  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
    options?: QueryOptions,
  ): Promise<QueryResult<R>> {
    if (!this.open) {
      return Promise.reject(new Error('Transaction executor used after the transaction ended'));
    }
    return executeQuery<R>(this.client, this.logger, this.slowQueryMs, text, values, options);
  }

  close(): void {
    this.open = false;
  }
}

/**
 * Runs work on ONE pooled client: BEGIN -> work(tx) -> COMMIT, or ROLLBACK on
 * any error. The client is always released; if ROLLBACK itself fails the
 * connection is destroyed (not returned to the pool) and the ORIGINAL error is
 * rethrown. Nesting is rejected rather than silently joined; savepoint
 * semantics must be designed explicitly if ever needed.
 */
@Injectable()
export class TransactionManager {
  private readonly context = new AsyncLocalStorage<true>();

  constructor(
    @Inject(PG_POOL) private readonly pool: Pick<Pool, 'connect'>,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectPinoLogger('Database') private readonly logger: PinoLogger,
  ) {}

  async run<T>(
    work: (tx: SqlExecutor) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    if (this.context.getStore()) throw new NestedTransactionError();
    const begin = buildBeginStatement(options); // validate before taking a connection

    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error) {
      throw toDatabaseError(error);
    }

    const tx = new TransactionExecutor(client, this.logger, this.config.database.slowQueryMs);
    let destroyClient: Error | undefined;
    try {
      await tx.query(begin, [], { label: 'tx.begin' });
      const result = await this.context.run(true, () => work(tx));
      await tx.query('COMMIT', [], { label: 'tx.commit' });
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        destroyClient =
          rollbackError instanceof Error ? rollbackError : new Error('rollback failed');
        this.logger.error({ err: toDatabaseError(rollbackError) }, 'Transaction rollback failed');
      }
      throw error;
    } finally {
      tx.close();
      // release(err) destroys the connection instead of returning it to the pool.
      client.release(destroyClient);
    }
  }
}
