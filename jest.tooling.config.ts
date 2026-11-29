import type { Config } from 'jest'
import base from './jest.config.ts'

/**
 * Jest configuration for the specs that check the repository itself: its scripts, its README and
 * its source text. They execute no code under `src`, so they live outside the roots that coverage
 * and the mutation run use.
 */
const config: Config = {
  ...base,
  roots: ['<rootDir>/test/tooling'],
  testMatch: ['<rootDir>/test/tooling/**/*.spec.ts']
}

export default config
