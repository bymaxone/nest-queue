import type { Config } from 'jest'

/**
 * Base Jest configuration. Specs are transformed by ts-jest against the
 * CommonJS-flavored `tsconfig.jest.json`. Worker count is capped at 50% to keep
 * memory bounded in CI and local runs.
 */
const config: Config = {
  rootDir: '.',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['<rootDir>/src/**/*.spec.ts'],
  moduleNameMapper: {
    '^@bymax-one/nest-queue/shared$': '<rootDir>/src/shared/index.ts',
    '^@bymax-one/nest-queue/observability$': '<rootDir>/src/observability/index.ts',
    '^@bymax-one/nest-queue/admin$': '<rootDir>/src/admin/index.ts',
    '^@bymax-one/nest-queue$': '<rootDir>/src/server/index.ts'
  },
  moduleFileExtensions: ['ts', 'js', 'json'],
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: 'tsconfig.jest.json'
      }
    ]
  },
  clearMocks: true,
  restoreMocks: true,
  // A `roots` or `testMatch` that stops matching must not pass having run no test. A filtered
  // run that is allowed to match nothing says so with `--passWithNoTests`.
  passWithNoTests: false,
  maxWorkers: '50%',
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.spec.ts']
}

export default config
