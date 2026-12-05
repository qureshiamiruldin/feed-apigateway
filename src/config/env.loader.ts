import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

/**
 * Returns process.env merged over an optional local .env file.
 * Real environment variables always win; the file is a local-dev convenience.
 */
export function readEnvironment(
  envFilePath = '.env',
): Readonly<Record<string, string | undefined>> {
  if (!existsSync(envFilePath)) return process.env;
  const fromFile = parseEnv(readFileSync(envFilePath, 'utf8'));
  return { ...fromFile, ...process.env };
}
