import type { Config } from 'jest'
import unit from './jest.config.ts'
import tooling from './jest.tooling.config.ts'

// Jest takes these from the top level only and warns when a project carries them.
const { maxWorkers: _unitWorkers, passWithNoTests: _unitEmpty, ...unitProject } = unit
const { maxWorkers: _toolingWorkers, passWithNoTests: _toolingEmpty, ...toolingProject } = tooling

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
