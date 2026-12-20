import { readFileSync } from 'node:fs'
import type { Config } from 'jest'
import { isPeerFloorRun, PEER_FLOOR_EXCLUDED_SPECS } from './jest.peer-floor.ts'

/** The version the build writes into the bundle, so the specs see the same value. */
const { version } = JSON.parse(readFileSync('./package.json', 'utf8')) as { version: string }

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
  testPathIgnorePatterns: [
    '/node_modules/',
    ...(isPeerFloorRun()
      ? PEER_FLOOR_EXCLUDED_SPECS.map((name) => `/${name.replaceAll('.', '\\.')}$`)
      : [])
  ],
  moduleNameMapper: {
    '^@bymax-one/nest-queue/shared$': '<rootDir>/src/shared/index.ts',
    '^@bymax-one/nest-queue/observability$': '<rootDir>/src/observability/index.ts',
    '^@bymax-one/nest-queue/admin$': '<rootDir>/src/admin/index.ts',
    '^@bymax-one/nest-queue$': '<rootDir>/src/server/index.ts'
  },
  globals: { __BYMAX_QUEUE_VERSION__: version },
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
