import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface MigrationFile {
  /** Zero-padded, e.g. "0001". Ordering key and ledger primary key. */
  readonly version: string;
  readonly name: string;
  readonly sql: string;
  /** sha256 of the SQL with normalised line endings. */
  readonly checksum: string;
}

/** Convention: NNNN_lower_snake_description.sql */
const FILE_PATTERN = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;

export function checksumOf(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

/** Loads and validates every .sql file in `dir`, sorted by version. */
export function loadMigrationFiles(dir: string): MigrationFile[] {
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
  const seen = new Set<string>();
  const migrations = files.map((file) => {
    const match = FILE_PATTERN.exec(file);
    if (!match?.[1] || !match[2]) {
      throw new Error(`Invalid migration filename "${file}" (expected NNNN_description.sql)`);
    }
    const version = match[1];
    if (seen.has(version)) throw new Error(`Duplicate migration version ${version}`);
    seen.add(version);
    const sql = readFileSync(join(dir, file), 'utf8');
    if (sql.trim() === '') throw new Error(`Migration ${file} is empty`);
    return { version, name: match[2], sql, checksum: checksumOf(sql) };
  });
  return migrations.sort((a, b) => a.version.localeCompare(b.version));
}
