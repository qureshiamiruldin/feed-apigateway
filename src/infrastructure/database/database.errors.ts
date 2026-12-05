export type DatabaseErrorKind =
  | 'unique_violation'
  | 'foreign_key_violation'
  | 'not_null_violation'
  | 'check_violation'
  | 'invalid_input'
  | 'serialization_failure'
  | 'deadlock_detected'
  | 'query_canceled'
  | 'read_only_violation'
  | 'connection'
  | 'unknown';

/** SQLSTATE -> kind. https://www.postgresql.org/docs/current/errcodes-appendix.html */
const SQLSTATE_KINDS: Readonly<Record<string, DatabaseErrorKind>> = {
  '23505': 'unique_violation',
  '23503': 'foreign_key_violation',
  '23502': 'not_null_violation',
  '23514': 'check_violation',
  '22P02': 'invalid_input', // invalid_text_representation
  '22001': 'invalid_input', // string_data_right_truncation
  '22003': 'invalid_input', // numeric_value_out_of_range
  '40001': 'serialization_failure',
  '40P01': 'deadlock_detected',
  '57014': 'query_canceled', // includes statement_timeout
  '25006': 'read_only_violation',
  '53300': 'connection', // too_many_connections
  '57P01': 'connection', // admin_shutdown
  '57P03': 'connection', // cannot_connect_now
};

const RETRYABLE: ReadonlySet<DatabaseErrorKind> = new Set([
  'serialization_failure',
  'deadlock_detected',
  'connection',
]);

/** Node/pg-level failures that mean "could not talk to the database". */
const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EPIPE',
]);
const CONNECTION_MESSAGES = [/timeout exceeded when trying to connect/i, /connection terminated/i];

/**
 * Application-level database error. Deliberately carries NO original message
 * or `detail`: PostgreSQL embeds row values there (e.g. "Key (email)=(x)").
 * Only schema metadata is kept, for logs — never for API clients.
 */
export class DatabaseError extends Error {
  readonly retryable: boolean;

  constructor(
    readonly kind: DatabaseErrorKind,
    readonly meta: {
      readonly sqlState?: string;
      readonly constraint?: string;
      readonly table?: string;
      readonly column?: string;
    } = {},
  ) {
    super(`Database error: ${kind}`);
    this.name = 'DatabaseError';
    this.retryable = RETRYABLE.has(kind);
  }
}

export class NestedTransactionError extends Error {
  constructor() {
    super('Nested transactions are not supported; pass the existing transaction executor instead');
    this.name = 'NestedTransactionError';
  }
}

interface PgErrorLike {
  code?: unknown;
  constraint?: unknown;
  table?: unknown;
  column?: unknown;
  message?: unknown;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Converts pg / socket errors to DatabaseError. Other errors pass through unchanged. */
export function toDatabaseError(error: unknown): unknown {
  if (error instanceof DatabaseError || typeof error !== 'object' || error === null) return error;
  const e = error as PgErrorLike;
  const code = str(e.code);

  if (code && /^[0-9A-Z]{5}$/.test(code)) {
    const kind = SQLSTATE_KINDS[code] ?? (code.startsWith('08') ? 'connection' : 'unknown');
    return new DatabaseError(kind, {
      sqlState: code,
      constraint: str(e.constraint),
      table: str(e.table),
      column: str(e.column),
    });
  }
  if (code && CONNECTION_ERROR_CODES.has(code)) return new DatabaseError('connection');
  const message = str(e.message);
  if (message && CONNECTION_MESSAGES.some((re) => re.test(message))) {
    return new DatabaseError('connection');
  }
  return error;
}
