/** Unit tests: src/**\/*.spec.ts. No network or database access. */
/** @type {import('jest').Config} */
export default {
  testEnvironment: 'node',
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  transform: { '^.+\\.ts$': ['ts-jest', { useESM: true }] },
  coverageDirectory: '../coverage',
  collectCoverageFrom: ['**/*.ts', '!main.ts'],
};
