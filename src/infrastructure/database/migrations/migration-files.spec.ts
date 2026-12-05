import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checksumOf, loadMigrationFiles } from './migration-files.js';

describe('loadMigrationFiles', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mig-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const write = (name: string, sql = 'SELECT 1;'): void => writeFileSync(join(dir, name), sql);

  it('loads, sorts by version and ignores non-sql files', () => {
    write('0002_second.sql');
    write('0001_first_step.sql');
    write('README.md', 'notes');
    expect(loadMigrationFiles(dir).map((m) => `${m.version}:${m.name}`)).toEqual([
      '0001:first_step',
      '0002:second',
    ]);
  });

  it.each(['1_short.sql', '0001-dash.sql', '0001_Upper.sql', '0001_.sql'])(
    'rejects invalid filename %s',
    (name) => {
      write(name);
      expect(() => loadMigrationFiles(dir)).toThrow('Invalid migration filename');
    },
  );

  it('rejects duplicate versions and empty files', () => {
    write('0001_a.sql');
    write('0001_b.sql');
    expect(() => loadMigrationFiles(dir)).toThrow('Duplicate');
  });

  it('rejects empty files', () => {
    write('0001_a.sql', '  \n');
    expect(() => loadMigrationFiles(dir)).toThrow('empty');
  });

  it('checksums are stable across CRLF/LF checkouts', () => {
    expect(checksumOf('A;\r\nB;\r\n')).toBe(checksumOf('A;\nB;\n'));
    expect(checksumOf('A;')).not.toBe(checksumOf('B;'));
  });

  it('loads the repository migrations', () => {
    const repo = loadMigrationFiles(join(process.cwd(), 'migrations'));
    expect(repo[0]).toMatchObject({ version: '0001', name: 'baseline_route_tables' });
  });
});
