import { DatabaseError, toDatabaseError } from './database.errors.js';

const pgError = (code: string, extra: Record<string, unknown> = {}): Error =>
  Object.assign(new Error('duplicate key value violates unique constraint "x"'), {
    code,
    detail: 'Key (email)=(alice@example.com) already exists.',
    ...extra,
  });

describe('toDatabaseError', () => {
  it.each([
    ['23505', 'unique_violation', false],
    ['23503', 'foreign_key_violation', false],
    ['23502', 'not_null_violation', false],
    ['23514', 'check_violation', false],
    ['22P02', 'invalid_input', false],
    ['40001', 'serialization_failure', true],
    ['40P01', 'deadlock_detected', true],
    ['57014', 'query_canceled', false],
    ['25006', 'read_only_violation', false],
    ['08006', 'connection', true],
    ['XX000', 'unknown', false],
  ])('maps SQLSTATE %s to %s (retryable=%s)', (code, kind, retryable) => {
    const mapped = toDatabaseError(pgError(code)) as DatabaseError;
    expect(mapped).toBeInstanceOf(DatabaseError);
    expect(mapped.kind).toBe(kind);
    expect(mapped.retryable).toBe(retryable);
    expect(mapped.meta.sqlState).toBe(code);
  });

  it('keeps schema metadata but drops messages/details that carry row values', () => {
    const mapped = toDatabaseError(
      pgError('23505', { constraint: 'users_email_key', table: 'users' }),
    ) as DatabaseError;
    expect(mapped.meta).toMatchObject({ constraint: 'users_email_key', table: 'users' });
    const serialised = JSON.stringify({ ...mapped, message: mapped.message });
    expect(serialised).not.toContain('alice@example.com');
    expect(mapped.message).toBe('Database error: unique_violation');
  });

  it.each([
    [Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })],
    [new Error('timeout exceeded when trying to connect')],
    [new Error('Connection terminated unexpectedly')],
  ])('maps connection failures', (error) => {
    expect((toDatabaseError(error) as DatabaseError).kind).toBe('connection');
  });

  it('passes through unrelated errors unchanged', () => {
    const plain = new TypeError('bug');
    expect(toDatabaseError(plain)).toBe(plain);
    expect(toDatabaseError('string')).toBe('string');
  });
});
