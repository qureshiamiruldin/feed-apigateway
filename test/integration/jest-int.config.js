/**
 * Integration tests: require a reachable PostgreSQL. They use a DEDICATED
 * database (TEST_DB_NAME, default `<DB_NAME>_test`, must end in `_test`) and a
 * fresh schema per test file; the developer database is never touched.
 */
/** @type {import('jest').Config} */
export default {
  testEnvironment: 'node',
  rootDir: '.',
  testRegex: '.*\\.int-spec\\.ts$',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  transform: { '^.+\\.ts$': ['ts-jest', { useESM: true }] },
  testTimeout: 30_000,
};
