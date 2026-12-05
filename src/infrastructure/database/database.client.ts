import { Inject, Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import type { Pool, QueryResult, QueryResultRow } from 'pg';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/configuration.js';
import { PG_POOL } from './database.tokens.js';
import { executeQuery, type QueryOptions, type SqlExecutor } from './sql-executor.js';

/**
 * Pool-backed executor for single statements. Each call may use a different
 * connection; use TransactionManager when statements must share one.
 */
@Injectable()
export class DatabaseClient implements SqlExecutor {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectPinoLogger('Database') private readonly logger: PinoLogger,
  ) {}

  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
    options?: QueryOptions,
  ): Promise<QueryResult<R>> {
    return executeQuery<R>(
      this.pool,
      this.logger,
      this.config.database.slowQueryMs,
      text,
      values,
      options,
    );
  }

  /** Lightweight connectivity probe for readiness. */
  async ping(): Promise<void> {
    await this.query('SELECT 1', [], { label: 'health.ping' });
  }
}
