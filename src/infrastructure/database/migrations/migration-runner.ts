import type { Pool, PoolClient } from 'pg';
import type { MigrationFile } from './migration-files.js';

/** Arbitrary constant; serialises concurrent runners (e.g. several pods starting). */
const MIGRATION_LOCK_KEY = 7_340_215_903;

const LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version      varchar(4)   PRIMARY KEY,
  name         varchar(200) NOT NULL,
  checksum     char(64)     NOT NULL,
  applied_at   timestamptz  NOT NULL DEFAULT now(),
  execution_ms integer      NOT NULL,
  baseline     boolean      NOT NULL DEFAULT false
)`;

export interface MigrationStatus {
  readonly version: string;
  readonly name: string;
  readonly state: 'applied' | 'baselined' | 'pending';
}

interface LedgerRow {
  version: string;
  checksum: string;
  baseline: boolean;
}

export type MigrationLog = (message: string) => void;

/**
 * Forward-only SQL migrations. Each file runs in its own transaction together
 * with its ledger insert. Applied files are checksum-verified: editing an
 * applied migration is an error — write a new migration instead.
 */
export class MigrationRunner {
  constructor(
    private readonly pool: Pick<Pool, 'connect'>,
    private readonly migrations: readonly MigrationFile[],
    private readonly log: MigrationLog = () => undefined,
  ) {}

  /** Read-only: does not create the ledger table if it is missing. */
  async status(): Promise<MigrationStatus[]> {
    return this.withLock(async (client) => {
      const ledger = await this.verifiedLedger(client, { create: false });
      return this.migrations.map((m) => {
        const row = ledger.get(m.version);
        const state = !row ? 'pending' : row.baseline ? 'baselined' : 'applied';
        return { version: m.version, name: m.name, state };
      });
    });
  }

  /** Applies pending migrations in order. Returns the versions applied. */
  async up(): Promise<string[]> {
    return this.withLock(async (client) => {
      const ledger = await this.verifiedLedger(client);
      const applied: string[] = [];
      for (const m of this.migrations) {
        if (ledger.has(m.version)) continue;
        const started = performance.now();
        await client.query('BEGIN');
        try {
          await client.query(m.sql);
          await client.query(
            'INSERT INTO schema_migrations (version, name, checksum, execution_ms) VALUES ($1, $2, $3, $4)',
            [m.version, m.name, m.checksum, Math.round(performance.now() - started)],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw new Error(`Migration ${m.version}_${m.name} failed; rolled back`, { cause: error });
        }
        applied.push(m.version);
        this.log(`applied ${m.version}_${m.name}`);
      }
      return applied;
    });
  }

  /**
   * Records migrations up to `version` as already applied WITHOUT executing
   * them — for databases whose schema pre-dates the migration system.
   * Only allowed on a database with an empty ledger.
   */
  async baseline(version: string): Promise<string[]> {
    return this.withLock(async (client) => {
      const ledger = await this.verifiedLedger(client);
      if (ledger.size > 0) throw new Error('Baseline is only allowed on an empty migration ledger');
      const target = this.migrations.filter((m) => m.version <= version);
      if (!target.some((m) => m.version === version)) {
        throw new Error(`Unknown migration version ${version}`);
      }
      await client.query('BEGIN');
      try {
        for (const m of target) {
          await client.query(
            'INSERT INTO schema_migrations (version, name, checksum, execution_ms, baseline) VALUES ($1, $2, $3, 0, true)',
            [m.version, m.name, m.checksum],
          );
          this.log(`baselined ${m.version}_${m.name}`);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      return target.map((m) => m.version);
    });
  }

  private async verifiedLedger(
    client: PoolClient,
    { create }: { create: boolean } = { create: true },
  ): Promise<Map<string, LedgerRow>> {
    if (create) {
      await client.query(LEDGER_DDL);
    } else {
      const { rows } = await client.query<{ exists: boolean }>(
        "SELECT to_regclass('schema_migrations') IS NOT NULL AS exists",
      );
      if (!rows[0]?.exists) return new Map();
    }
    const { rows } = await client.query<LedgerRow>(
      'SELECT version, checksum, baseline FROM schema_migrations ORDER BY version',
    );
    const known = new Map(this.migrations.map((m) => [m.version, m]));
    for (const row of rows) {
      const file = known.get(row.version);
      if (!file) throw new Error(`Applied migration ${row.version} has no matching file`);
      if (file.checksum !== row.checksum) {
        throw new Error(`Checksum mismatch for applied migration ${row.version}_${file.name}`);
      }
    }
    return new Map(rows.map((r) => [r.version, r]));
  }

  private async withLock<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
      try {
        return await fn(client);
      } finally {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      }
    } finally {
      client.release();
    }
  }
}
