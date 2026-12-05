/**
 * Usage (after `npm run build`):
 *   npm run migrate -- status
 *   npm run migrate -- up
 *   npm run migrate -- baseline <NNNN>
 * Reads the same validated DB_* configuration as the application.
 */
import { resolve } from 'node:path';
import pg from 'pg';
import { loadConfig } from '../../../config/configuration.js';
import { readEnvironment } from '../../../config/env.loader.js';
import { buildPoolConfig } from '../database.config.js';
import { loadMigrationFiles } from './migration-files.js';
import { MigrationRunner } from './migration-runner.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'migrations');

async function main(): Promise<void> {
  const [command, arg] = process.argv.slice(2);
  const config = loadConfig(readEnvironment());
  // Migrations may run longer than API statements: no statement_timeout.
  const pool = new pg.Pool(
    buildPoolConfig(config.database, {
      max: 1,
      statement_timeout: 0,
      application_name: 'feed-apigateway-migrate',
    }),
  );
  const runner = new MigrationRunner(pool, loadMigrationFiles(MIGRATIONS_DIR), (m) =>
    console.log(m),
  );
  console.log(`database: ${config.database.name}@${config.database.host}:${config.database.port}`);
  try {
    switch (command) {
      case 'status':
        for (const s of await runner.status())
          console.log(`${s.state.padEnd(9)} ${s.version}_${s.name}`);
        break;
      case 'up': {
        const applied = await runner.up();
        console.log(applied.length ? `done (${applied.length} applied)` : 'up to date');
        break;
      }
      case 'baseline':
        if (!arg) throw new Error('Usage: migrate baseline <NNNN>');
        await runner.baseline(arg);
        break;
      default:
        throw new Error('Usage: migrate <status|up|baseline NNNN>');
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Migration failed');
  process.exit(1);
});
