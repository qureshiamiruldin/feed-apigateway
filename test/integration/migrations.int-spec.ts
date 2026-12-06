import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadMigrationFiles } from '../../src/infrastructure/database/migrations/migration-files.js';
import { MigrationRunner } from '../../src/infrastructure/database/migrations/migration-runner.js';
import { setUpTestDatabase, type TestDatabase } from './test-database.js';

describe('MigrationRunner (integration)', () => {
  let tdb: TestDatabase;
  let dir: string;

  beforeEach(async () => {
    tdb = await setUpTestDatabase();
    dir = mkdtempSync(join(tmpdir(), 'mig-'));
  });

  afterEach(async () => {
    await tdb.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, sql: string): void => writeFileSync(join(dir, name), sql);
  const runner = (): MigrationRunner => new MigrationRunner(tdb.pool, loadMigrationFiles(dir));
  const tables = async (): Promise<string[]> =>
    (
      await tdb.pool.query<{ t: string }>(
        'SELECT table_name AS t FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1',
        [tdb.schema],
      )
    ).rows.map((r) => r.t);

  const repoMigrations = (upTo: string) =>
    loadMigrationFiles(join(process.cwd(), 'migrations')).filter((m) => m.version <= upTo);

  it('applies the full repository chain to an empty schema', async () => {
    const repo = new MigrationRunner(tdb.pool, repoMigrations('9999'));
    expect(await repo.up()).toEqual(['0001', '0002', '0003', '0004']);
    expect(await tables()).toEqual(['route_params', 'routes', 'schema_migrations', 'services']);
  });

  it('0002 refuses to drop baseline tables that contain data', async () => {
    await new MigrationRunner(tdb.pool, repoMigrations('0001')).up();
    await tdb.pool.query(
      `INSERT INTO routes (name, url, http_methods, service_name) VALUES ('r', '/x', '{GET}', 's')`,
    );
    await expect(new MigrationRunner(tdb.pool, repoMigrations('0002')).up()).rejects.toThrow(
      'Migration 0002_route_registry_redesign failed; rolled back',
    );
    const { rows } = await tdb.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM routes');
    expect(rows[0]?.n).toBe(1); // data intact
  });

  it('applies the repository baseline to an empty schema, matching the existing tables', async () => {
    const repo = new MigrationRunner(tdb.pool, repoMigrations('0001'));
    expect(await repo.up()).toEqual(['0001']);
    expect(await tables()).toEqual(['route_params', 'routes', 'schema_migrations']);
    const cols = await tdb.pool.query<{ c: string }>(
      `SELECT column_name || ':' || data_type AS c FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = 'routes' ORDER BY ordinal_position`,
      [tdb.schema],
    );
    expect(cols.rows.map((r) => r.c)).toEqual([
      'id:bigint',
      'name:character varying',
      'url:text',
      'http_methods:ARRAY',
      'status:character varying',
      'added_on:timestamp with time zone',
      'added_by:character varying',
      'service_name:character varying',
    ]);
  });

  it('status is read-only: it does not create the ledger table', async () => {
    write('0001_a.sql', 'CREATE TABLE a (id int);');
    expect((await runner().status()).map((s) => s.state)).toEqual(['pending']);
    expect(await tables()).toEqual([]);
  });

  it('applies pending migrations in order and is idempotent', async () => {
    write('0001_a.sql', 'CREATE TABLE a (id int);');
    write('0002_b.sql', 'CREATE TABLE b (id int);');
    expect(await runner().up()).toEqual(['0001', '0002']);
    expect(await runner().up()).toEqual([]);
    expect((await runner().status()).map((s) => s.state)).toEqual(['applied', 'applied']);
  });

  it('rolls back a failing migration entirely (DDL + ledger)', async () => {
    write('0001_ok.sql', 'CREATE TABLE ok (id int);');
    write('0002_bad.sql', 'CREATE TABLE half (id int); SELECT * FROM does_not_exist;');
    await expect(runner().up()).rejects.toThrow('Migration 0002_bad failed; rolled back');
    expect(await tables()).toEqual(['ok', 'schema_migrations']);
    expect((await runner().status()).map((s) => s.state)).toEqual(['applied', 'pending']);
  });

  it('refuses to run when an applied migration was edited', async () => {
    write('0001_a.sql', 'CREATE TABLE a (id int);');
    await runner().up();
    write('0001_a.sql', 'CREATE TABLE a (id bigint);');
    await expect(runner().up()).rejects.toThrow('Checksum mismatch');
  });

  it('baseline records without executing, only on an empty ledger', async () => {
    write('0001_existing.sql', 'CREATE TABLE existing (id int);');
    write('0002_next.sql', 'CREATE TABLE next_one (id int);');
    await tdb.pool.query('CREATE TABLE existing (id int)'); // pre-existing schema
    expect(await runner().baseline('0001')).toEqual(['0001']);
    expect((await runner().status()).map((s) => s.state)).toEqual(['baselined', 'pending']);
    expect(await runner().up()).toEqual(['0002']);
    await expect(runner().baseline('0001')).rejects.toThrow('empty migration ledger');
  });

  it('serialises concurrent runners via advisory lock', async () => {
    write('0001_a.sql', 'CREATE TABLE a (id int); SELECT pg_sleep(0.2);');
    const results = await Promise.all([runner().up(), runner().up()]);
    expect(results.flat()).toEqual(['0001']);
  });
});
