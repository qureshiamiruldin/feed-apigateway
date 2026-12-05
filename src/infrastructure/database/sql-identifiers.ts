/**
 * Dynamic identifiers (table/column/sort names) can NOT be bound as $n
 * parameters. Use these helpers instead of string interpolation.
 */

/** Unquoted-safe PostgreSQL identifier: letters, digits, underscore; max 63 bytes. */
const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** Quotes an identifier after strict validation. Throws on anything unusual. */
export function quoteIdentifier(name: string): string {
  if (!SAFE_IDENTIFIER.test(name)) throw new Error('Invalid SQL identifier');
  return `"${name}"`;
}

/**
 * Maps an untrusted value onto a fixed allowlist (e.g. a sort column chosen by
 * the client). Returns the allowlisted constant, never the input string.
 */
export function pickAllowed<T extends string>(value: string, allowed: readonly T[]): T {
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) throw new Error('Value not in allowlist');
  return match;
}
