import type { Config } from 'jest'
import unit from './jest.config.ts'
import tooling from './jest.tooling.config.ts'

// Jest takes these from the top level only and warns when a project carries them.
const unitProject: Config = { ...unit }
delete unitProject.maxWorkers
delete unitProject.passWithNoTests
const toolingProject: Config = { ...tooling }
delete toolingProject.maxWorkers
delete toolingProject.passWithNoTests

/**
 * The unit specs and the tooling specs in one Jest run, so that command line arguments reach all
 * of them.
 */
const config: Config = {
  rootDir: '.',
  maxWorkers: '50%',
  passWithNoTests: false,
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.spec.ts'],
  projects: [unitProject, toolingProject]
}

export default config
