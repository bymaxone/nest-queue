/**
 * @fileoverview Holds each Jest project to the spec files on disk. The combined run refuses to pass
 * with no test at all, but Jest accepts that option at the top level only, so a project whose
 * `roots` or `testMatch` stopped matching would leave the other project's specs to keep the run
 * green. Jest itself is asked which files each project runs, so the patterns are read the way Jest
 * reads them.
 * @layer repository tooling, tests
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { isPeerFloorRun, PEER_FLOOR_EXCLUDED_SPECS } from '../../jest.peer-floor'

const ROOT = resolve(__dirname, '..', '..')
const JEST = join(ROOT, 'node_modules', '.bin', 'jest')

/** Every `*.spec.ts` under `dir`, relative to the repository root. */
function specsUnder(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.spec.ts'))
    .map((path) => join(dir, path))
    .sort()
}

/** The files Jest runs for `config`, relative to the repository root. */
function listedBy(config: string): string[] {
  const listed = spawnSync(JEST, ['--listTests', '--no-watchman', '-c', config], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  expect(listed.status).toBe(0)
  return listed.stdout
    .split('\n')
    .filter((line) => line !== '')
    .map((path) => relative(ROOT, path))
    .sort()
}

describe('each Jest project of the combined run', () => {
  it.each([
    ['the unit project', 'jest.config.ts', 'src'],
    ['the tooling project', 'jest.tooling.config.ts', join('test', 'tooling')]
  ])('%s runs every spec under its root, and at least one', (_, config, dir) => {
    // A peer-floor run leaves out the specs `jest.peer-floor.ts` names, and nothing else.
    const left = isPeerFloorRun() ? PEER_FLOOR_EXCLUDED_SPECS : []
    const onDisk = specsUnder(dir).filter((path) => !left.includes(basename(path)))

    expect(onDisk.length).toBeGreaterThan(0)
    expect(listedBy(config)).toEqual(onDisk)
  })
})
