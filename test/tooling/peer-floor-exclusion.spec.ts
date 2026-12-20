/**
 * @fileoverview Pins how a peer-floor run is recognised and which specs it leaves out: the list
 * names real files, and only a manifest whose development dependency sits exactly at the floor of
 * the peer range counts, so a wrong core under a newer declared version still runs every spec.
 * @layer repository tooling, tests
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  isPeerFloorManifest,
  isPeerFloorRun,
  PEER_FLOOR_EXCLUDED_SPECS
} from '../../jest.peer-floor'

const CORE = '@bymax-one/nest-core'
const manifest = (dev?: string, peer?: string): Parameters<typeof isPeerFloorManifest>[0] => ({
  ...(dev === undefined ? {} : { devDependencies: { [CORE]: dev } }),
  ...(peer === undefined ? {} : { peerDependencies: { [CORE]: peer } })
})

describe('peer-floor exclusion', () => {
  it('lists only specs that exist, each by its own name', () => {
    for (const name of PEER_FLOOR_EXCLUDED_SPECS) {
      expect(existsSync(resolve(__dirname, '../../src/server/capabilities', name))).toBe(true)
      expect(name).toMatch(/^[a-z-]+\.spec\.ts$/)
    }
  })

  it.each([
    ['the dev dependency is the floor of the peer range', '1.8.0', '^1.8.0', true],
    ['the dev dependency is newer than the floor', '1.9.0', '^1.8.0', false],
    ['the dev dependency is a range', '^1.8.0', '^1.8.0', false],
    ['the peer range is not a caret range', '1.8.0', '>=1.8.0', false],
    ['the peer range is missing', '1.8.0', undefined, false],
    ['the dev dependency is missing', undefined, '^1.8.0', false]
  ])('when %s: %s', (_title, dev, peer, expected) => {
    expect(isPeerFloorManifest(manifest(dev, peer))).toBe(expected)
  })

  it('reads the manifest of the checkout it runs in, whichever install that is', () => {
    const own = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8')
    ) as Parameters<typeof isPeerFloorManifest>[0]

    expect(isPeerFloorRun()).toBe(isPeerFloorManifest(own))
  })
})
