import type { QueryResult, QueryResultRow } from 'pg';
import { toDatabaseError } from './database.errors.js';

export interface QueryOptions {
  /** Short stable name for logs/metrics, e.g. 'routes.findById'. */
  readonly label?: string;
}

/**
 * The single query surface repositories depend on. Implemented by the pool
 * (DatabaseClient) and by a transaction-bound client (TransactionManager), so
 * repository functions work unchanged inside or outside a transaction.
 *
 * SQL text and values are always separate: use $1, $2 placeholders.
 * The full pg QueryResult is returned (rows, rowCount, command, fields).
 */
export interface SqlExecutor {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
    options?: QueryOptions,
  ): Promise<QueryResult<R>>;
}

/** Minimal logger contract (satisfied by PinoLogger); eases unit testing. */
export interface DbLogger {
  debug(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/** Anything with pg's query(config) signature: Pool or PoolClient. */
interface PgQueryTarget {
  query<R extends QueryResultRow>(config: {
    text: string;
    values: unknown[];
  }): Promise<QueryResult<R>>;
}

/**
 * Executes a parameterised query with timing and error mapping.
 * Logs label, duration and row count — never bound values.
 */
export async function executeQuery<R extends QueryResultRow>(
  target: PgQueryTarget,
  logger: DbLogger,
  slowQueryMs: number,
  text: string,
  values: readonly unknown[] = [],
  options: QueryOptions = {},
): Promise<QueryResult<R>> {
  const started = performance.now();
  const label = options.label ?? 'unlabelled';
  try {
    const result = await target.query<R>({ text, values: [...values] });
    const durationMs = Math.round(performance.now() - started);
    const meta = { label, durationMs, rowCount: result.rowCount, command: result.command };
    if (durationMs >= slowQueryMs) logger.warn(meta, 'Slow query');
    else logger.debug(meta, 'Query executed');
    return result;
  } catch (error) {
    const mapped = toDatabaseError(error);
    const durationMs = Math.round(performance.now() - started);
    logger.warn({ label, durationMs, err: mapped }, 'Query failed');
    throw mapped;
  }
}
